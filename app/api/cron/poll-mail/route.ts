import { NextResponse } from "next/server";
import { fetchNewEmails } from "@/lib/mail";
import { salesAccount, stateKeyFor } from "@/lib/mailAccount";
import { processEmail, type ParsedSale } from "@/lib/parsers";
import { isViagogoPayment, parseViagogoPayment } from "@/lib/parsers/viagogoPayment";
import { supabaseAdmin, saleTotals, saleFill, shareOf, SHARED, type SaleFill, type Ticket } from "@/lib/supabase";
import { eurRate, BASE_CURRENCY, type FxRate } from "@/lib/fx";
import { soloIds } from "@/lib/solo";
import { notifyDiscord, notifyPayment, notifySeatiksPayout, notifyUnparsedSale } from "@/lib/discord";
import { isSeatiksPayout, parseSeatiksPayout } from "@/lib/parsers/seatiksPayout";
import { planSeatiksPayout, type PayoutRow } from "@/lib/payouts";
import { claimAlert } from "@/lib/alertLog";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Db = ReturnType<typeof supabaseAdmin>;

const norm = (s: string | null | undefined) =>
  (s ?? "").toLowerCase().replace(/\s+/g, "").replace(/[–—]/g, "-");

const seatKey = (r: { section: string | null; seat_row: string | null; seats: string | null }) =>
  `${norm(r.section)}|${norm(r.seat_row)}|${norm(r.seats)}`;

type MatchResult =
  | { kind: "duplicate" }
  | { kind: "match"; row: Ticket }
  | { kind: "none" };

/**
 * Link a sale to the purchase it belongs to by SEAT + event date — the event
 * name is ignored (the owner names events in slang, and platforms name them
 * differently). Matches only when the seat identity is exact and unambiguous;
 * anything else falls through to the review queue for manual linking.
 */
async function findMatch(db: Db, sale: ParsedSale): Promise<MatchResult> {
  // Already processed (inserted or matched before)? external_id is unique.
  const { data: dup } = await db
    .from("tickets").select("id").eq("external_id", sale.externalId).maybeSingle();
  if (dup) return { kind: "duplicate" };

  const key = `${norm(sale.section)}|${norm(sale.seatRow)}|${norm(sale.seats)}`;
  const hasSeat = norm(sale.section) !== "" || norm(sale.seats) !== "";
  if (!hasSeat || !sale.eventDate) return { kind: "none" }; // GA / no date → review

  const { data: cands } = await db
    .from("tickets").select("*").eq("event_date", sale.eventDate).neq("status", "sold");
  const matches = ((cands ?? []) as Ticket[]).filter(
    (r) => r.qty_sold < r.qty_total && seatKey(r) === key && (norm(r.section) !== "" || norm(r.seats) !== "")
  );
  return matches.length === 1 ? { kind: "match", row: matches[0] } : { kind: "none" };
}

/**
 * Build the fill for a parsed sale: in EUR, and split to our share.
 *
 * The sale's own code is kept on the fill too: on a purchase that sells in
 * several fills the row's order_ref can hold only one of them.
 */
function fillFrom(sale: ParsedSale, at: string, share: number, fx: FxRate): SaleFill {
  return saleFill(
    { qty: sale.qty, amount: sale.sellPrice, currency: sale.currency, at, ext: sale.externalId, source: sale.source, ref: sale.orderRef },
    share,
    fx,
  );
}

/**
 * Ping the SALE channel — at most once per order, ever.
 *
 * The row in `tickets` used to be the only memory of "already announced", and
 * the owner deletes auto-created rows once a sale is handled. After that, any
 * later mail that carries the same sale block — viagogo's "Deliver the tickets
 * to your sale" reminder did exactly this on 3 Dec 2026 — found no row, was
 * inserted again and pinged again. alert_log is the poller's own memory, the
 * same one the Seatix and sneaker alerters use.
 *
 * Only the PING is gated, never the row: claiming before the insert would let a
 * run that dies in between lose the sale for good. Worst case now is a row the
 * owner deletes again — never a missing one.
 */
async function announceSale(sale: ParsedSale): Promise<boolean> {
  const claim = await claimAlert("sale", sale.externalId);
  if (!claim.ok && claim.reason === "duplicate") return false;
  // Table missing / DB hiccup: ping anyway — a repeat beats a silent sale.
  await notifyDiscord(sale);
  return true;
}

export async function GET(req: Request) {
  const auth = req.headers.get("authorization");
  if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  // Sale mail lives in the sales mailbox (SALES_IMAP_*), or the catch-all until
  // that is configured. The response names which one was read, so a wrong or
  // missing variable is visible instead of looking like "nothing sold".
  let sales;
  try {
    sales = salesAccount();
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 503 });
  }
  let fetched;
  try {
    fetched = await fetchNewEmails({
      account: sales.account, stateKey: stateKeyFor("INBOX", sales),
      listOnly: sales.source === "SALES_IMAP",
    });
  } catch (e) {
    // e.g. a revoked app password — say so, and which mailbox, not a bare 500.
    const err = e as { responseText?: string; message?: string };
    return NextResponse.json(
      { mailbox: sales.account.user, error: err.responseText || err.message || String(e) },
      { status: 502 }
    );
  }
  const { emails, commit, info } = fetched;
  const db = supabaseAdmin();
  const stats = {
    mailbox: sales.account.user, processed: emails.length, matched: 0, review: 0, duplicate: 0, paid: 0, skipped: 0,
    alreadyAnnounced: 0, info,
  };
  let failed = false;

  for (const email of emails) {
    // Seatiks "Your wallet has been credited" → no ticket row; tick "Paid" on
    // the sales it lists (by sale code, else by event + qty + amount) and post
    // it to the payments channel. See lib/payouts.ts.
    if (isSeatiksPayout(email)) {
      const payout = parseSeatiksPayout(email);
      if (!payout) { stats.skipped++; continue; }
      const { data: open, error: readErr } = await db
        .from("tickets")
        .select("id,event_name,source,order_ref,qty_sold,sell_price,currency,paid_out,sold_at,sales")
        .gt("qty_sold", 0);
      if (readErr) { console.error("Payout read failed:", readErr); failed = true; continue; }
      const plan = planSeatiksPayout(payout.items, (open ?? []) as PayoutRow[]);
      for (const u of plan.updates) {
        const { error } = await db.from("tickets").update({ paid_out: u.paid_out, sales: u.sales }).eq("id", u.id);
        if (error) { console.error("Payout update failed:", error); failed = true; }
      }
      await notifySeatiksPayout(payout, plan);
      stats.paid++;
      continue;
    }

    // Viagogo payout email → no ticket row, but tick "Paid" on the sales it
    // covers (match by viagogo Order ID = the row's order_ref) and notify.
    if (isViagogoPayment(email)) {
      const payment = parseViagogoPayment(email);
      if (payment) {
        const orderIds = payment.items.map((i) => i.orderId).filter(Boolean);
        let markedPaid = 0;
        if (orderIds.length) {
          const { data } = await db
            .from("tickets")
            .update({ paid_out: true })
            .in("order_ref", orderIds)
            .eq("paid_out", false) // only flip the ones still unpaid, for an honest count
            .select("id");
          markedPaid = data?.length ?? 0;
        }
        await notifyPayment(payment, markedPaid);
        stats.paid++;
      } else {
        stats.skipped++;
      }
      continue;
    }

    const result = processEmail(email);
    if (result.action === "skip") { stats.skipped++; continue; }
    const sale = result.sale;

    if (!sale) {
      // Looked like a sale but unreadable — store a stub for manual fixup.
      await db.from("tickets").insert({
        event_name: email.subject || "(unparsed sale email)",
        status: "not_listed", source: "unknown", needs_review: true,
        external_id: `review:${hashSubject(email)}`,
      });
      stats.review++;
      // Say so out loud. A stub row with no price is exactly what a missed sale
      // looks like, and nobody goes looking at Review unprompted.
      await notifyUnparsedSale(email.subject, email.from);
      continue;
    }

    const m = await findMatch(db, sale);
    if (m.kind === "duplicate") { stats.duplicate++; continue; }

    const at = email.date.toISOString().slice(0, 10);

    // Everything is added up in EUR, so a GBP or USD sale is converted at the
    // ECB rate of its day. No rate, no guess: hold the mail and retry next run.
    let fx: FxRate;
    try {
      fx = await eurRate(sale.currency || BASE_CURRENCY, at);
    } catch (e) {
      console.error("Exchange rate failed:", e);
      failed = true;
      continue;
    }

    if (m.kind === "match") {
      // Split like the purchase it lands on: half, unless that purchase is solo.
      let share: number;
      try {
        share = shareOf({ solo: (await soloIds([m.row.id])).has(m.row.id) });
      } catch (e) {
        console.error(e);
        failed = true;
        continue;
      }
      // APPEND this sale as a fill onto the purchase — so a batch selling in
      // parts accumulates instead of overwriting. Per-fill ext dedups reprocesses.
      const existing: SaleFill[] = Array.isArray(m.row.sales) ? m.row.sales : [];
      if (existing.some((f) => f.ext === sale.externalId)) { stats.duplicate++; continue; }
      const fills = [...existing, fillFrom(sale, at, share, fx)];
      const t = saleTotals(fills);
      const { error } = await db.from("tickets").update({
        sales: fills,
        qty_sold: Math.min(m.row.qty_total, t.qty),
        sell_price: t.amount,
        status: "sold",
        sold_at: email.date.toISOString(),
        order_ref: sale.orderRef ?? m.row.order_ref,
        external_id: m.row.external_id ?? sale.externalId, // stamp once for dedup
      }).eq("id", m.row.id);
      if (error) { console.error("Match update failed:", error); failed = true; continue; }
      stats.matched++;
      if (!(await announceSale(sale))) stats.alreadyAnnounced++;
      continue;
    }

    // No confident match → record the sale but flag it so it lands in the
    // review queue, where it can be linked to a purchase by hand. Split as
    // shared, the default; linking it to a solo purchase makes it whole again.
    const fill = fillFrom(sale, at, SHARED, fx);
    const { error } = await db.from("tickets").insert({
      event_name: sale.eventName,
      event_date: sale.eventDate,
      location: sale.location,
      section: sale.section,
      seat_row: sale.seatRow,
      seats: sale.seats,
      qty_total: sale.qty,
      qty_sold: sale.qty,
      status: "sold",
      sell_price: fill.amount,
      currency: BASE_CURRENCY,
      order_ref: sale.orderRef,
      source: sale.source,
      external_id: sale.externalId,
      needs_review: true,
      sold_at: email.date.toISOString(),
      sales: [fill],
    });
    if (error && error.code === "23505") { stats.duplicate++; continue; }
    if (error) { console.error("Insert failed:", error); failed = true; continue; }
    stats.review++;
    if (!(await announceSale(sale))) stats.alreadyAnnounced++;
  }

  // Advance the watermark only on a clean run; otherwise re-read next time and
  // let external_id / the sold-status guard swallow the repeats.
  if (!failed) await commit();
  else console.warn("Failures this run — watermark held; the batch will be retried.");

  // Which notifiers are actually wired up in THIS environment. Booleans only,
  // never the URLs. notifyDiscord() returns silently when its env var is
  // missing, which is indistinguishable from "no sale happened" — and that is
  // the first thing worth ruling out when an alert doesn't arrive.
  const notifiers = {
    sales: !!process.env.DISCORD_WEBHOOK_URL,
    payments: !!process.env.DISCORD_PAYMENT_WEBHOOK_URL,
    seatixAlert: !!process.env.SEATIX_WEBHOOK_URL,
  };

  return NextResponse.json({ ...stats, committed: !failed, notifiers });
}

function hashSubject(email: { subject: string; date: Date }): string {
  const s = `${email.subject}|${email.date.toISOString().slice(0, 10)}`;
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h << 5) - h + s.charCodeAt(i);
    h |= 0;
  }
  return Math.abs(h).toString(36);
}
