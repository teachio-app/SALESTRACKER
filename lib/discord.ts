import { ParsedSale } from "./parsers";
import type { ViagogoPayment } from "./parsers/viagogoPayment";
import type { SeatiksPayout } from "./parsers/seatiksPayout";
import type { PayoutPlan } from "./payouts";
import { venueWithCountry } from "./venueCountry";
import type { SneakerSale } from "./parsers/sneakers";

// A ping only fires if the message CONTENT holds `<@id>` (embeds never ping),
// and Discord needs the numeric user ID — a username can't be mentioned. Set
// DISCORD_MENTION_USER_ID to your ID and every alert tags you.
function mention(): { content?: string; allowed_mentions?: object } {
  const id = process.env.DISCORD_MENTION_USER_ID;
  return id ? { content: `<@${id}>`, allowed_mentions: { parse: [], users: [id] } } : {};
}

async function post(url: string, body: unknown): Promise<void> {
  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (err) {
    // A Discord hiccup must never break the poll.
    console.error("Discord notify failed:", err);
  }
}

// Which platform the sale came from. The parsers already set `source`, so this
// is presentation only: the raw slug read like a database value in the alert.
// viagogo brands itself lower-case; Seatix doesn't.
const PLATFORM_LABEL: Record<string, string> = { viagogo: "viagogo", seatix: "Seatix" };
function platformName(source: string | null | undefined): string {
  if (!source) return "unknown";
  return PLATFORM_LABEL[source.toLowerCase()] ?? source;
}

// ── The sale embed ────────────────────────────────────────────────────
// ONE builder, used by both webhooks — the main one and the standalone Seatix
// alerter. They are meant to look identical, so they are literally the same
// embed; the only difference between the two messages is which webhook it goes
// to and whether a role gets pinged. Built as a shared function rather than two
// copies kept in step by hand, because "kept in step by hand" is how they drift.
//
// Every field that depends on data appears only when that data exists: Viagogo
// mails state no face value, GA tickets have no seat.
export function saleEmbed(sale: ParsedSale): Record<string, unknown> {
  // Seat identity lives in three fields; joined for display only.
  const seat = [
    sale.section && `Section ${sale.section}`,
    sale.seatRow && `Row ${sale.seatRow}`,
    sale.seats && `Seats ${sale.seats}`,
  ]
    .filter(Boolean)
    .join(" · ");

  const venue = venueWithCountry(sale.location);

  return {
    title: clamp(oneLine(`💰 Sold — ${sale.eventName}`), 256),
    color: 0x0ca30c,
    fields: [
      { name: "Payout", value: `${sale.sellPrice.toFixed(2)} ${sale.currency}`, inline: true },
      { name: "Qty", value: String(sale.qty), inline: true },
      { name: "Platform", value: platformName(sale.source), inline: true },
      ...(seat ? [{ name: "Seat", value: clamp(seat, 1024), inline: false }] : []),
      // Venue with the country appended when it can be worked out from the text
      // — the mails have no country field, so see venueCountry.ts for how far
      // that goes and where it stops rather than guess.
      ...(venue ? [{ name: "Location", value: clamp(oneLine(venue), 1024), inline: false }] : []),
      ...(sale.orderRef ? [{ name: "Order", value: sale.orderRef, inline: true }] : []),
      ...(sale.eventDate ? [{ name: "Event date", value: sale.eventDate, inline: true }] : []),
      ...(sale.faceValue != null
        ? [{ name: "Face value", value: `${sale.faceValue.toFixed(2)} ${sale.currency}`, inline: true }]
        : []),
    ],
    timestamp: new Date().toISOString(),
  };
}

// Fire-and-forget Discord notification. Discord is notification-only here —
// it never feeds data back into the app.
export async function notifyDiscord(sale: ParsedSale): Promise<void> {
  const url = process.env.DISCORD_WEBHOOK_URL;
  if (!url) return;
  await post(url, { ...mention(), embeds: [saleEmbed(sale)] });
}

// ── Scanner finish notification ───────────────────────────────────────
// Unlike the sale/payout pings, the webhook URL here is USER-SUPPLIED (typed
// into the Scanner UI), not an env var — so a live webhook token never has to
// live in the repo. Optionally attaches the results CSV as a real file, exactly
// like the old standalone scraper did. Returns a result so the UI can show it.
const MAX_CSV_BYTES = 7 * 1024 * 1024; // Discord's limit is 8 MB — keep a margin

export async function notifyScan(opts: {
  url: string;
  mentionId?: string;
  matches: number;
  scanned: number;
  account: string;
  scope?: string;
  stopped?: boolean;
  csv?: { name: string; content: string };
}): Promise<{ ok: boolean; detail: string }> {
  if (!opts.url || !/^https?:\/\//i.test(opts.url)) return { ok: false, detail: "no/invalid webhook URL" };

  const embed = {
    title: opts.stopped ? "🟠 Scan stopped" : "✅ Scan finished",
    color: opts.stopped ? 0xf0a93b : 0x3ecf8e,
    fields: [
      { name: "Matches", value: `**${opts.matches}**`, inline: true },
      { name: "Scanned", value: String(opts.scanned), inline: true },
      { name: "Account", value: opts.account || "—", inline: true },
      ...(opts.scope ? [{ name: "Filter", value: opts.scope.slice(0, 1000), inline: false }] : []),
    ],
    footer: { text: "DeskTracker · Scanner" },
    timestamp: new Date().toISOString(),
  };

  const payloadObj: Record<string, unknown> = { embeds: [embed] };
  if (opts.mentionId) {
    payloadObj.content = `<@${opts.mentionId}>`;
    payloadObj.allowed_mentions = { parse: [], users: [opts.mentionId] };
  }
  const payload = JSON.stringify(payloadObj);

  try {
    const attach = opts.csv && opts.csv.content && opts.csv.content.length <= MAX_CSV_BYTES;
    if (attach && opts.csv) {
      // multipart/form-data: payload_json + the CSV as files[0], same shape Discord
      // expects and the old scraper used. Blob carries the boundary content-type.
      const boundary = "----desktracker" + Math.random().toString(16).slice(2);
      const body = new Blob(
        [
          `--${boundary}\r\nContent-Disposition: form-data; name="payload_json"\r\nContent-Type: application/json\r\n\r\n`,
          payload,
          `\r\n--${boundary}\r\nContent-Disposition: form-data; name="files[0]"; filename="${opts.csv.name}"\r\nContent-Type: text/csv; charset=utf-8\r\n\r\n`,
          opts.csv.content,
          `\r\n--${boundary}--\r\n`,
        ],
        { type: `multipart/form-data; boundary=${boundary}` }
      );
      const res = await fetch(opts.url, { method: "POST", body });
      return { ok: res.ok, detail: `HTTP ${res.status}` + (res.ok ? " + CSV" : "") };
    }
    const res = await fetch(opts.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
    });
    return { ok: res.ok, detail: `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e) };
  }
}

// ── Seatix sale alert (standalone module) ─────────────────────────────
// Its own webhook, its own channel, its own role ping — see
// app/api/cron/seatix-alert/route.ts. Nothing here touches the dashboard or the
// tickets table; it is a mail→Discord relay and nothing else.
//
// A ROLE is mentioned as `<@&id>`. The user syntax `<@id>` renders as a dead
// grey "@unknown-user" and pings nobody — the single easiest thing to get wrong
// here, hence the test in lib/discord.test.ts.
//
// allowed_mentions is the second half: `parse: []` blocks @everyone and every
// stray mention the embed text might contain, and `roles: [id]` re-permits
// exactly the one role we mean. Without it a webhook can be turned into an
// @everyone megaphone by anything that lands in an event name.
// Two separate jobs, deliberately not one function: flattening belongs to text
// that came out of an email (an event name can carry newlines and runs of
// spaces), while clamping applies to strings this file composed and whose
// layout — the line break between "where" and "seat" — must survive.
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

// Discord rejects the whole request when a limit is exceeded: an over-long
// title is a 400 and no alert at all, not a shortened title. Cut on a word
// boundary so what's left reads as a name rather than a severed string.
function clamp(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return (space > max * 0.6 ? cut.slice(0, space) : cut) + "…";
}

export function seatixAlertPayload(
  sale: ParsedSale,
  roleId?: string
): Record<string, unknown> {
  return {
    ...(roleId ? { content: `<@&${roleId}>`, allowed_mentions: { parse: [], roles: [roleId] } } : {}),
    // Same embed as the main webhook, on purpose — the Platform field is what
    // says this one came from Seatix.
    embeds: [saleEmbed(sale)],
  };
}

/** Post one Seatix sale to the standalone alert webhook. */
export async function notifySeatixSale(sale: ParsedSale): Promise<boolean> {
  const url = process.env.SEATIX_WEBHOOK_URL;
  if (!url) return false;
  const payload = seatixAlertPayload(sale, process.env.SEATIX_ROLE_ID);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) console.error("Seatix alert webhook returned", res.status);
    return res.ok;
  } catch (err) {
    // A Discord hiccup must never break the run — the watermark decides what
    // gets retried, not this.
    console.error("Seatix alert failed:", err);
    return false;
  }
}

// Payout notification — a separate webhook (DISCORD_PAYMENT_WEBHOOK_URL) so
// "money landed" pings can go to their own channel, apart from sale alerts.
export async function notifyPayment(payment: ViagogoPayment, markedPaid = 0): Promise<void> {
  const url = process.env.DISCORD_PAYMENT_WEBHOOK_URL;
  if (!url) return;

  const lines = payment.items.map(
    (it) => `• ${it.eventName ?? "—"} — €${it.amount.toFixed(2)}${it.qty ? ` (${it.qty})` : ""}`
  );

  const embed = {
    title: `💸 Paid out — €${payment.total.toFixed(2)}`,
    color: 0x3987e5,
    description: lines.join("\n") || undefined,
    fields: [
      { name: "Reference", value: payment.reference, inline: true },
      ...(payment.paidOn ? [{ name: "Processed", value: payment.paidOn, inline: true }] : []),
      { name: "Orders", value: String(payment.items.length), inline: true },
      ...(markedPaid > 0
        ? [{ name: "Auto-marked paid", value: `${markedPaid} sale${markedPaid === 1 ? "" : "s"} ✓`, inline: true }]
        : []),
    ],
    footer: { text: "viagogo · may take up to 8 business days to hit the bank" },
    timestamp: new Date().toISOString(),
  };

  await post(url, { ...mention(), embeds: [embed] });
}

// ── Seatiks payout ────────────────────────────────────────────────────
// Same channel as viagogo payouts. Seatiks credits a wallet, in each sale's own
// currency, so the headline carries every currency rather than one total.
const CURRENCY_SIGN: Record<string, string> = { EUR: "€", USD: "$", GBP: "£" };
function cash(amount: number, currency: string): string {
  const v = amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return CURRENCY_SIGN[currency] ? `${CURRENCY_SIGN[currency]}${v}` : `${v} ${currency}`;
}

export function seatiksPayoutPayload(payout: SeatiksPayout, plan: PayoutPlan) {
  const matched = new Map(plan.matches.map((m) => [m.item.code, m]));
  const lines = payout.items.map((it) => {
    const m = matched.get(it.code);
    const mark = !m ? " — not found in the tracker" : m.alreadyPaid ? " · was already paid" : " ✓";
    return `• ${oneLine(it.eventName ?? "—")} — ${cash(it.amount, it.currency)}${it.qty ? ` (${it.qty})` : ""} · \`${it.code}\`${mark}`;
  });
  const marked = plan.matches.filter((m) => !m.alreadyPaid).length;
  const embed = {
    title: clamp(`💸 Seatiks wallet credited — ${payout.totals.map((t) => `+${cash(t.amount, t.currency)}`).join(" · ")}`, 256),
    color: 0x3987e5,
    description: clamp(lines.join("\n"), 4096) || undefined,
    fields: [
      ...(payout.creditedOn ? [{ name: "Credited", value: payout.creditedOn, inline: true }] : []),
      { name: "Sales", value: String(payout.items.length), inline: true },
      ...(marked > 0 ? [{ name: "Auto-marked paid", value: `${marked} sale${marked === 1 ? "" : "s"} ✓`, inline: true }] : []),
      ...(plan.unmatched.length > 0
        ? [{ name: "Not matched", value: clamp(`${plan.unmatched.length} — mark ${plan.unmatched.length === 1 ? "it" : "them"} paid by hand`, 1024), inline: false }]
        : []),
    ],
    footer: { text: "Seatiks · in your wallet now — withdraw to a payout account in the same currency" },
    timestamp: new Date().toISOString(),
  };
  return { ...mention(), embeds: [embed] };
}

export async function notifySeatiksPayout(payout: SeatiksPayout, plan: PayoutPlan): Promise<void> {
  const url = process.env.DISCORD_PAYMENT_WEBHOOK_URL;
  if (!url) return;
  await post(url, seatiksPayoutPayload(payout, plan));
}

// ── Sneaker sale alert (standalone module) ────────────────────────────
// Its own webhook and its own channel — see app/api/cron/sneaker-alert.
// Deliberately NOT saleEmbed(): a shoe has no seat, no venue and no event date,
// and reusing the ticket embed would leave half its fields empty and put a
// shipping deadline where an event date belongs.
//
// The headline is the PAYOUT, because that is the number that lands. StockX
// states the gross and every fee; Hypeboost states neither, so the fee line
// appears only when the mail actually said it rather than being derived from a
// guess at the platform's cut.
const PLATFORM_NAME: Record<string, string> = { hypeboost: "Hypeboost", stockx: "StockX" };

/**
 * Who to ping. A ROLE is `<@&id>`, a USER is `<@id>` — the same number written
 * either way pings nobody, and renders as a dead grey mention that looks like
 * it worked. Both are supported because the id you have to hand is usually your
 * own user, not a role.
 */
function ping(roleId?: string, userId?: string): Record<string, unknown> {
  if (roleId) return { content: `<@&${roleId}>`, allowed_mentions: { parse: [], roles: [roleId] } };
  if (userId) return { content: `<@${userId}>`, allowed_mentions: { parse: [], users: [userId] } };
  return {};
}

export function sneakerAlertPayload(
  sale: SneakerSale,
  roleId?: string,
  userId?: string
): Record<string, unknown> {
  const spec = [sale.size && `Size ${sale.size}`, sale.condition, sale.sku]
    .filter(Boolean)
    .join("  ·  ");

  const embed: Record<string, unknown> = {
    title: clamp(oneLine(`👟 Sold — ${sale.product}`), 256),
    color: 0x0ca30c,
    description: clamp(spec, 4096) || undefined,
    fields: [
      { name: "Payout", value: `**${sale.payout.toFixed(2)} ${sale.currency}**`, inline: true },
      ...(sale.salePrice != null
        ? [{ name: "Sale price", value: `${sale.salePrice.toFixed(2)} ${sale.currency}`, inline: true }]
        : []),
      ...(sale.fees != null
        ? [{ name: "Fees", value: `−${sale.fees.toFixed(2)} ${sale.currency}`, inline: true }]
        : []),
      { name: "Platform", value: PLATFORM_NAME[sale.platform] ?? sale.platform, inline: true },
      // The deadline is the actionable part of these mails: miss it and the
      // platform penalises the sale.
      ...(sale.shipBy ? [{ name: "Ship by", value: sale.shipBy, inline: true }] : []),
    ],
    footer: { text: `${PLATFORM_NAME[sale.platform] ?? sale.platform} · order ${sale.orderRef}` },
    timestamp: new Date().toISOString(),
  };

  return { ...ping(roleId, userId), embeds: [embed] };
}

/** Post one sneaker sale to its own webhook. Returns whether it landed. */
export async function notifySneakerSale(sale: SneakerSale): Promise<boolean> {
  const url = process.env.SNEAKER_WEBHOOK_URL;
  if (!url) return false;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sneakerAlertPayload(sale, process.env.SNEAKER_ROLE_ID, process.env.SNEAKER_USER_ID)),
    });
    if (!res.ok) console.error("Sneaker alert webhook returned", res.status);
    return res.ok;
  } catch (e) {
    console.error("Sneaker alert failed:", e);
    return false;
  }
}

/**
 * A mail that looked like a sale but no parser could read.
 *
 * This exists because the failure is otherwise INVISIBLE. When a Seatix sale
 * settled in dollars, the poller did everything right — opened it, classified
 * it as a sale — and then filed a stub row named after its own subject, with no
 * event and no price. Nothing was alerted, and it was only noticed because the
 * owner went looking for a sale that never arrived.
 *
 * Amber, not green: money moved and the tracker could not say how much.
 */
export async function notifyUnparsedSale(subject: string, from: string): Promise<void> {
  const url = process.env.DISCORD_WEBHOOK_URL;
  if (!url) return;
  await post(url, {
    ...mention(),
    embeds: [{
      title: clamp(oneLine(`⚠ Sale mail I couldn't read — ${subject || "(no subject)"}`), 256),
      color: 0xd9a441,
      description:
        "It looked like a sale, but no parser could get the amount out of it, so it's " +
        "sitting in **Review** with no price. Usually this means the platform changed " +
        "its layout, or settled in a currency the parser didn't know.",
      fields: [{ name: "From", value: clamp(from || "—", 1024), inline: false }],
      footer: { text: "Send the mail on and the parser can be taught it" },
      timestamp: new Date().toISOString(),
    }],
  });
}
