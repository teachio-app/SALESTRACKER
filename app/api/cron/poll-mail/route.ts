import { NextResponse } from "next/server";
import { fetchNewEmails } from "@/lib/mail";
import { salesAccount, stateKeyFor } from "@/lib/mailAccount";
import { processEmail, type ParsedSale } from "@/lib/parsers";
import { isViagogoPayment, parseViagogoPayment } from "@/lib/parsers/viagogoPayment";
import { supabaseAdmin, saleFill, SHARED, type SaleFill } from "@/lib/supabase";
import { eurRate, BASE_CURRENCY, type FxRate } from "@/lib/fx";
import { notifyDiscord, notifyPayment, notifySeatiksPayout, notifyUnparsedSale } from "@/lib/discord";
import { isSeatiksPayout, parseSeatiksPayout } from "@/lib/parsers/seatiksPayout";
import { planSeatiksPayout, type PayoutRow, type PayoutPlan } from "@/lib/payouts";
import { claimAlert, releaseAlert } from "@/lib/alertLog";
import {
  seatiksPayoutRows, viagogoPayoutRows, seatiksPayoutKey, viagogoPayoutKey, type PayoutEntryRow,
} from "@/lib/payoutLog";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Db = ReturnType<typeof supabaseAdmin>;

/**
 * Has this sale been recorded already — as a REVIEW row (external_id), or as a
 * fill on a purchase it was linked to (the fill keeps the sale's ext)?
 *
 * Every sale now goes to Review and is linked by hand, and linking deletes the
 * REVIEW row. Checking external_id alone would then let a second mail about
 * the same sale (viagogo's "Deliver the tickets" reminder carries the whole
 * sale block) put it in Review again.
 */
async function alreadyRecorded(db: Db, ext: string): Promise<boolean> {
  // No key, nothing to compare: [{}] would match every sale ever recorded.
  if (!ext) return false;
  const { data: row, error } = await db.from("tickets").select("id").eq("external_id", ext).limit(1);
  if (error) throw new Error(`duplicate check failed: ${error.message}`);
  if (row?.length) return true;
  const { data: fill, error: e2 } = await db.from("tickets").select("id").contains("sales", JSON.stringify([{ ext }])).limit(1);
  if (e2) throw new Error(`duplicate check failed: ${e2.message}`);
  return !!fill?.length;
}

/** Sold rows, for matching a payout to the sales it pays — REVIEW rows included. */
async function soldRows(db: Db): Promise<PayoutRow[]> {
  const { data, error } = await db
    .from("tickets")
    .select("id,event_name,source,order_ref,qty_sold,sell_price,currency,paid_out,sold_at,sales")
    .gt("qty_sold", 0);
  if (error) throw new Error(`payout read failed: ${error.message}`);
  return (data ?? []) as PayoutRow[];
}

/** Tick "Paid" on what the plan matched. */
async function applyPayout(db: Db, plan: PayoutPlan): Promise<boolean> {
  let ok = true;
  for (const u of plan.updates) {
    const { error } = await db.from("tickets").update({ paid_out: u.paid_out, sales: u.sales }).eq("id", u.id);
    if (error) { console.error("Payout update failed:", error); ok = false; }
  }
  return ok;
}

/**
 * Put a payout on Review's Payouts tab, once. The claim is what makes a payout
 * mail read twice show up — and ping — once; a failed insert hands it back.
 */
async function recordPayout(db: Db, key: string, rows: PayoutEntryRow[]): Promise<"new" | "duplicate" | "failed"> {
  const claim = await claimAlert("payout", key);
  if (!claim.ok && claim.reason === "duplicate") return "duplicate";
  const { error } = await db.from("entries").insert(rows);
  if (error) {
    console.error("Payout record failed:", error);
    if (claim.ok) await releaseAlert("payout", key);
    return "failed";
  }
  return "new";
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
    mailbox: sales.account.user, processed: emails.length, review: 0, duplicate: 0, paid: 0, skipped: 0,
    alreadyAnnounced: 0, info,
  };
  let failed = false;

  for (const email of emails) {
    // A payout mail — a Seatiks wallet credit or a viagogo payment — makes no
    // ticket row. It ticks "Paid" on the sales it lists (by sale code, else by
    // event + qty + amount; see lib/payouts.ts), goes on Review's Payouts tab
    // to be ticked off, and is posted to the payments channel.
    const seatiks = isSeatiksPayout(email) ? parseSeatiksPayout(email) : null;
    const viagogo = !seatiks && isViagogoPayment(email) ? parseViagogoPayment(email) : null;
    if (isSeatiksPayout(email) && !seatiks) { stats.skipped++; continue; }
    if (!seatiks && isViagogoPayment(email) && !viagogo) { stats.skipped++; continue; }

    if (seatiks || viagogo) {
      const today = new Date().toISOString().slice(0, 10);
      try {
        const open = await soldRows(db);
        // viagogo's lines are matched the same way as Seatiks': by the order
        // number on a sale (a fill's ref, or the row's order_ref), so a
        // purchase with several linked sales is paid sale by sale.
        const vItems = viagogo
          ? viagogo.items.map((i) => ({
              code: i.orderId, eventName: i.eventName, eventDate: null, qty: i.qty, amount: i.amount, currency: viagogo.currency,
            }))
          : [];
        const plan = planSeatiksPayout(seatiks ? seatiks.items : vItems, open);
        if (!(await applyPayout(db, plan))) failed = true;
        const rec = seatiks
          ? await recordPayout(db, seatiksPayoutKey(seatiks), seatiksPayoutRows(seatiks, plan, today))
          : await recordPayout(db, viagogoPayoutKey(viagogo!), viagogoPayoutRows(viagogo!, plan, vItems, today));
        if (rec === "failed") { failed = true; continue; } // retried next run, ping included
        if (rec === "new") {
          if (seatiks) await notifySeatiksPayout(seatiks, plan);
          else await notifyPayment(viagogo!, plan.matches.filter((m) => !m.alreadyPaid).length);
        }
        stats.paid++;
      } catch (e) {
        console.error(e);
        failed = true;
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

    // Every sale goes to Review; none is linked to a purchase automatically.
    // Seat matching guessed wrong often enough that the owner links each one
    // by hand (drag it onto its purchase, or Link).
    try {
      if (await alreadyRecorded(db, sale.externalId)) { stats.duplicate++; continue; }
    } catch (e) {
      console.error(e);
      failed = true;
      continue;
    }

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

    // Recorded as shared, the default; linking it to a solo purchase makes it
    // whole again.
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
