import { RawEmail } from "./types";

// Every incoming email is one of these. Only "sale" (and "unknown") proceed
// to a parser; the rest are recognised noise and dropped.
export type MailKind =
  | "sale"             // a real sale confirmation → parse it
  | "transfer_pending" // "please transfer your tickets" reminder → ignore
  | "payout"           // "we've paid you" / payment sent → ignore
  | "delivered"        // "your tickets were delivered" → ignore, the sale is already recorded
  | "marketing"        // newsletters, promos → ignore
  | "listing"          // listing live / price changed → ignore
  | "security"         // login alerts, password, 2FA → ignore
  | "unknown";         // matched nothing → treat cautiously (needs_review)

// Each rule: if `test` matches, the mail is `kind`. Order matters — the first
// match wins, so more specific / higher-risk kinds come first.
type Rule = { kind: MailKind; test: (e: RawEmail, body: string) => boolean };

const has = (body: string, re: RegExp) => re.test(body);

const RULES: Rule[] = [
  // ── Security first: never let a login alert look like anything else ──
  {
    kind: "security",
    test: (_e, b) =>
      has(b, /\b(log ?in|sign ?in|password|verification code|2fa|two-factor|new device|suspicious)\b/i) &&
      !has(b, /you sold|sale confirmation/i),
  },

  // ── Marketing / newsletters ──
  {
    kind: "marketing",
    test: (e, b) =>
      has(b, /unsubscribe|newsletter|% off|don'?t miss|trending events|recommended for you/i) &&
      !has(b, /you sold|sale confirmation|payout details/i),
  },

  // ── Payout / payment sent (money moving OUT to you, not a new sale) ──
  {
    kind: "payout",
    test: (_e, b) =>
      has(b, /payment sent|we'?ve paid you|payout (?:sent|completed|processed)|has been transferred to your/i) &&
      !has(b, /you sold|sale confirmation/i),
  },

  // ── Transfer-pending reminders (action needed on YOUR side) ──
  {
    kind: "transfer_pending",
    test: (_e, b) =>
      has(b, /transfer is pending|please (?:make sure|complete).{0,40}transfer|re-transfer|action (?:is )?needed/i) &&
      // A sale confirmation ALSO mentions transfer, so require the reminder to
      // NOT carry the sale-confirmation fingerprints.
      !has(b, /sale confirmation|financial summary|payout details|sale\s*#\s*\d{6,}/i),
  },

  // ── Listing events (went live, price changed) ──
  {
    kind: "listing",
    test: (_e, b) =>
      has(b, /your listing (?:is|went) live|price (?:updated|changed|drop)|listing (?:created|updated)/i) &&
      !has(b, /you sold|sale confirmation/i),
  },

  // ── Delivery confirmations ──
  // "Your tickets were delivered for order# 652748632". These arrive AFTER the
  // sale and carry the same fingerprints the 2026 sale format is recognised by
  // — Sale Info, Payment Total, OrderID # — so without this rule they classify
  // as a sale and try to insert the order a second time.
  //
  // Nothing broke visibly, because external_id dedupes a repeat of an order
  // already in the book. It only shows when the sale email itself was missed:
  // then the delivery mail creates the row instead, dated the day of DELIVERY
  // rather than the sale, and with no seat detail to match a purchase by.
  //
  // Placed above the sale rule because first match wins, and guarded on the
  // sale-side wording so a genuine confirmation that happens to mention
  // delivery is still a sale.
  {
    kind: "delivered",
    test: (_e, b) =>
      has(b, /tickets\s+were\s+delivered|thank you for delivering/i) &&
      !has(b, /confirming your sale|you sold\b|sale confirmation/i),
  },

  // ── "Deliver the tickets to your sale" reminders ──
  // "ACTION REQUIRED - Deliver the tickets to your sale 660870669". Sent while a
  // sale is still waiting for its tickets, days after the sale itself, and it
  // repeats the whole Sale Info / Payment Total / OrderID # block — the exact
  // fingerprint the 2026 sale format is recognised by. Classified as a sale it
  // inserted order 660870669 dated the day of the REMINDER and pinged Discord
  // as a brand-new sale (3 Dec 2026).
  //
  // Guarded on sale wording so a real confirmation that tells you to deliver is
  // still a sale. The reminder never says "sold"; every confirmation does.
  {
    kind: "transfer_pending",
    test: (_e, b) =>
      has(b, /deliver\s+(?:the|your)\s+tickets\s+to\s+your\s+sale/i) &&
      !has(b, /you sold\b|you'?ve sold|have\s+(?:been\s+)?sold|confirming your sale|sale confirmation/i),
  },

  // ── Sale confirmations — the ones we actually want ──
  {
    kind: "sale",
    test: (e, b) =>
      // Viagogo — old format
      (has(b, /you sold\b/i) && has(b, /payout details|payout option|sale\s*#\s*\d{6,}/i)) ||
      // Viagogo — new format (2026): "Sale Info" block + "Payment Total" + OrderID
      (has(b, /sale info/i) && has(b, /payment\s+total/i) && has(b, /orderid\s*#?\s*\d{6,}/i)) ||
      // Viagogo — "Please send your tickets" confirmation: Total Proceeds + Order ID.
      // \s+ (not a literal space) so the hard-wrapped "Total\nProceeds" still matches.
      (has(b, /total\s+proceeds/i) && has(b, /order\s+id\s*:\s*\d{6,}/i) &&
        (has(b, /confirming your sale/i) || has(b, /send your tickets/i))) ||
      // Viagogo — "Congratulations! Your <event> tickets have been sold." (2026-12,
      // subject "Congratulations your tickets have sold 661038227"): the same
      // Total Proceeds + Order ID block, without the confirming/send wording.
      // It used to fall through to "unknown" and land in Review.
      (has(b, /tickets\s+have\s+(?:been\s+)?sold/i) && has(b, /total\s+proceeds/i) &&
        has(b, /order\s+id\s*:\s*\d{6,}/i)) ||
      // Seatix/Gigsberg fingerprint
      (has(b, /sale confirmation/i) && has(b, /financial summary|total face value/i)),
  },
];

export function classify(email: RawEmail): MailKind {
  const body = `${email.subject}\n${email.text || email.html || ""}`;
  for (const rule of RULES) {
    if (rule.test(email, body)) return rule.kind;
  }
  return "unknown";
}
