import { NextResponse } from "next/server";
import { fetchNewEmails } from "@/lib/mail";
import { sneakerMailboxes, type SneakerMailbox } from "@/lib/mailAccount";
import { parseSneakerSale, type SneakerSale } from "@/lib/parsers/sneakers";
import { notifySneakerSale, sneakerAlertPayload } from "@/lib/discord";
import { sneakerSaleMail, sneakerSaleMailFromPlatform } from "@/lib/mailFilter";
import { claimAlert, releaseAlert, isMissingTable } from "@/lib/alertLog";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// ─────────────────────────────────────────────────────────────
// SNEAKER SALE ALERTER — Hypeboost and StockX, mail in, Discord out.
//
// Standalone like the Seatix alerter: no page, no client bundle, and nothing
// written to `tickets`. A shoe is not a ticket — no event, no seat, no date to
// play — and filing one in the ticket table would quietly start counting
// trainers in the ticket reports.
//
// It reads its own Gmail (SNEAKER_IMAP_*) AND the sales inbox (SALES_IMAP_*):
// Hypeboost's sale mail started arriving in the sales inbox, where nothing was
// looking for it. Every inbox has its own watermark — a watermark records where
// ONE reader got to in ONE mailbox. See sneakerMailboxes() in lib/mailAccount.
//
//   (none)     poll and relay — what the pinger calls
//   ?test=1    post a sample alert, to check the webhook and the role ping
// ─────────────────────────────────────────────────────────────

// Parsing is cheap here (no DB round-trips, no seat matching); the mail fetch is
// the slow part, and the run is bounded inside fetchNewEmails either way.
const MAX_PER_RUN = 40;

export async function GET(req: Request) {
  try {
    return await handle(req);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}

async function handle(req: Request) {
  if (req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const webhook = process.env.SNEAKER_WEBHOOK_URL;
  const roleId = process.env.SNEAKER_ROLE_ID;
  const userId = process.env.SNEAKER_USER_ID;
  // Fail loudly rather than read mail into a webhook that isn't there: a missing
  // variable would otherwise advance the watermark past sales nobody was told
  // about, which looks exactly like "nothing sold".
  if (!webhook) {
    return NextResponse.json(
      { error: "SNEAKER_WEBHOOK_URL is not set — nothing was read or notified." },
      { status: 503 }
    );
  }

  if (new URL(req.url).searchParams.get("test")) {
    const sample: SneakerSale = {
      platform: "stockx", externalId: "stockx:test", orderRef: "04-TESTORDER",
      product: "Test alert — no real sale", size: "US M 8.5", sku: "CT8012-047",
      condition: "New", salePrice: 221, payout: 188.69, currency: "EUR",
      fees: 32.31, shipBy: new Date().toISOString().slice(0, 10),
    };
    const res = await fetch(webhook, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sneakerAlertPayload(sample, roleId, userId)),
    });
    return NextResponse.json({
      test: true, webhook: `HTTP ${res.status}`,
      ping: roleId ? `<@&${roleId}>` : userId ? `<@${userId}>` : "no role or user set — sent without a ping",
    });
  }

  const { boxes, problems } = sneakerMailboxes();
  if (!boxes.length) {
    return NextResponse.json({ error: problems.join(" ") || "No sneaker mailbox is set." }, { status: 503 });
  }

  // Shared across inboxes: the same sale forwarded into both pings once.
  const seenThisRun = new Set<string>();
  const results = [];
  for (const box of boxes) results.push(await readBox(box, seenThisRun));

  const bad = problems.length > 0 || results.some((r) => r.error);
  return NextResponse.json(
    {
      read: results.reduce((n, r) => n + r.read, 0),
      notified: results.reduce((n, r) => n + r.notified, 0),
      mailboxes: results,
      ...(problems.length ? { problems } : {}),
    },
    { status: bad ? 502 : 200 }
  );
}

/** One inbox: read, alert, and move ITS watermark only if every alert went out. */
async function readBox(box: SneakerMailbox, seenThisRun: Set<string>) {
  const stats = {
    mailbox: box.label, read: 0, sales: 0, notified: 0, duplicate: 0,
    dedupe: "alert_log", platforms: [] as string[], info: "", committed: false,
    error: undefined as string | undefined,
  };

  let fetched;
  try {
    fetched = await fetchNewEmails({
      stateKey: box.stateKey, maxPerRun: MAX_PER_RUN, account: box.account,
      // The sales inbox also gets every ticket sale; only the shoe platforms' own mail is ours.
      filter: box.label === "sales" ? sneakerSaleMailFromPlatform : sneakerSaleMail,
      listOnly: box.listOnly, firstRunBackfill: box.firstRunBackfill,
    });
  } catch (e) {
    // e.g. a revoked app password. Reported per inbox, so the other one still runs.
    const err = e as { responseText?: string; message?: string };
    stats.error = err.responseText || err.message || String(e);
    return stats;
  }
  const { emails, commit, info } = fetched;
  stats.read = emails.length;
  stats.info = info;
  let failed = false;

  // This module writes no rows, so without alert_log a mail read twice pings
  // twice. StockX in particular follows every sale with "Time to Ship your
  // item" — filtered out by subject today, but a wording change would put the
  // sale back in range.
  for (const email of emails) {
    const sale = parseSneakerSale(email);
    if (!sale) continue; // both platforms send plenty that isn't a sale
    stats.sales++;

    if (seenThisRun.has(sale.externalId)) { stats.duplicate++; continue; }
    seenThisRun.add(sale.externalId);

    const claim = await claimAlert("sneaker", sale.externalId);
    if (!claim.ok && claim.reason === "duplicate") { stats.duplicate++; continue; }
    if (!claim.ok) {
      stats.dedupe = isMissingTable(claim)
        ? "in-run only — alert_log is missing; run supabase/schema.sql"
        : `in-run only — ${claim.detail}`;
    }

    if (await notifySneakerSale(sale)) {
      stats.notified++;
      if (!stats.platforms.includes(sale.platform)) stats.platforms.push(sale.platform);
    } else {
      if (claim.ok) await releaseAlert("sneaker", sale.externalId);
      seenThisRun.delete(sale.externalId);
      failed = true; // hold the watermark so the alert is retried next run
    }
  }

  // Same contract as everywhere else: the watermark advances only on a clean
  // run, so a Discord outage delays alerts instead of losing them.
  if (!failed) await commit();
  stats.committed = !failed;
  return stats;
}
