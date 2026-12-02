import { NextResponse } from "next/server";
import { fetchNewEmails } from "@/lib/mail";
import { salesAccount, stateKeyFor } from "@/lib/mailAccount";
import { parseSeatix } from "@/lib/parsers/seatix";
import { notifySeatixSale, seatixAlertPayload } from "@/lib/discord";
import { claimAlert, releaseAlert, isMissingTable } from "@/lib/alertLog";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// ─────────────────────────────────────────────────────────────
// SEATIX SALE ALERTER — a standalone module. Mail in, Discord out.
//
// Deliberately NOT part of the dashboard:
//
//   * it has no page, no component and no context — a route handler never
//     reaches the client bundle, so the dashboard doesn't grow by a byte and
//     doesn't wait on anything here;
//   * it writes NOTHING to `tickets`. It doesn't create rows, doesn't match
//     seats, doesn't touch the review queue. The sale poller owns all of that
//     and is untouched by this file;
//   * its only state is one row in `poll_state` — its own watermark, under its
//     own key, so it and the sale poller can read the same INBOX without
//     eating each other's mail. No schema change: `poll_state` is keyed by
//     name, so the row appears on first run.
//
// Auth is the same Bearer CRON_SECRET the sale poller uses; `/api/cron/*` is
// outside the login middleware's matcher, so no session is involved.
//
// Scheduling: point a second external pinger job (cron-job.org) at this URL,
// exactly like /api/cron/poll-mail. It is deliberately NOT added to
// vercel.json — Hobby cron fires once a day, which is useless for a sale alert,
// and a second entry there would only risk the plan's cron limit on every
// deploy.
//
// Setup check: GET ?test=1 posts a sample alert so the webhook and the role
// ping can be verified without waiting for a real sale. It touches no mail and
// moves no watermark.
// ─────────────────────────────────────────────────────────────

const STATE_KEY = "INBOX@seatix-alert";
// Parsing costs a fraction of what the sale poller does per message (no DB
// round-trips, no seat matching), but the mail fetch itself is the slow part —
// keep it inside the 60s function budget with room to spare.
const MAX_PER_RUN = 25;

export async function GET(req: Request) {
  const auth = req.headers.get("authorization");
  if (auth !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const webhook = process.env.SEATIX_WEBHOOK_URL;
  const roleId = process.env.SEATIX_ROLE_ID;
  // Fail loudly rather than quietly consuming mail into a webhook that isn't
  // there: without this, a missing env var would advance the watermark past
  // real sales and nobody would ever be told about them.
  if (!webhook) {
    return NextResponse.json(
      { error: "SEATIX_WEBHOOK_URL is not set — nothing was read or notified." },
      { status: 503 }
    );
  }

  // ── setup check ──
  if (new URL(req.url).searchParams.get("test")) {
    const sample = {
      source: "seatix" as const,
      externalId: "seatix:test",
      orderRef: null,
      eventName: "Test alert — no real sale",
      eventDate: new Date().toISOString().slice(0, 10),
      location: "Hard Rock Stadium",
      section: "122",
      seatRow: "30",
      seats: "10",
      qty: 1,
      sellPrice: 675,
      currency: "EUR",
      faceValue: 1500,
    };
    const res = await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(seatixAlertPayload(sample, roleId)),
    });
    return NextResponse.json({
      test: true,
      webhook: `HTTP ${res.status}`,
      role: roleId ? `<@&${roleId}>` : "no SEATIX_ROLE_ID set — sent without a ping",
    });
  }

  // Same mailbox as the sale poller (SALES_IMAP_*, else the catch-all), but its
  // own watermark row — see lib/mailAccount.ts.
  let sales;
  try {
    sales = salesAccount();
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 503 });
  }
  let fetched;
  try {
    fetched = await fetchNewEmails({
      account: sales.account, stateKey: stateKeyFor(STATE_KEY, sales), maxPerRun: MAX_PER_RUN,
      listOnly: sales.source === "SALES_IMAP",
    });
  } catch (e) {
    const err = e as { responseText?: string; message?: string };
    return NextResponse.json(
      { mailbox: sales.account.user, error: err.responseText || err.message || String(e) },
      { status: 502 }
    );
  }
  const { emails, commit, info } = fetched;

  const stats = {
    mailbox: sales.account.user, read: emails.length, seatix: 0, notified: 0, duplicate: 0, dedupe: "alert_log", info,
  };
  let failed = false;

  // A duplicate delivery lands in the SAME batch (same second, consecutive
  // UIDs), so this set catches the common case without a round-trip; alert_log
  // catches the rest — copies split across two runs, and two runs racing each
  // other. See lib/alertLog.ts for what exposed this.
  const seenThisRun = new Set<string>();

  for (const email of emails) {
    const sale = parseSeatix(email);
    if (!sale) continue; // anything that isn't a Seatix sale is not this module's business
    stats.seatix++;

    if (seenThisRun.has(sale.externalId)) { stats.duplicate++; continue; }
    seenThisRun.add(sale.externalId);

    const claim = await claimAlert("seatix", sale.externalId);
    if (!claim.ok && claim.reason === "duplicate") { stats.duplicate++; continue; }
    // Persistence unavailable (table not created yet, or the DB is unreachable).
    // Post anyway — a duplicate alert is an annoyance, a missed sale is the bug
    // this module exists to prevent — but say so in the response rather than
    // degrading in silence.
    if (!claim.ok) {
      stats.dedupe = isMissingTable(claim)
        ? "in-run only — alert_log is missing; run supabase/schema.sql"
        : `in-run only — ${claim.detail}`;
    }

    if (await notifySeatixSale(sale)) stats.notified++;
    else {
      // Hand the claim back or the retry would be swallowed as a duplicate.
      if (claim.ok) await releaseAlert("seatix", sale.externalId);
      failed = true; // hold the watermark so the alert is retried next run
    }
  }

  // Same rule as the sale poller: the watermark only advances on a clean run,
  // so a Discord outage delays alerts instead of losing them.
  if (!failed) await commit();

  return NextResponse.json({ ...stats, committed: !failed });
}
