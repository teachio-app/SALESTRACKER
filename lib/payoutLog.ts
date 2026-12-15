// ─────────────────────────────────────────────────────────────
// Payouts the owner ticks off — the "Payouts" tab in Review.
//
// Every payout mail (a Seatiks wallet credit, a viagogo payment) already marks
// the sales it covers as paid and posts to Discord. It is also kept here, as a
// list of money that came in, so each one can be checked against the bank and
// ticked off.
//
// They are stored in `entries` with a reserved category, because a new table
// would mean running SQL in Supabase by hand. They are NOT cash entries: the
// sales they pay for are already counted, so /api/entries leaves them out and
// nothing in Cashflow, the Overview or the exports ever adds them up.
//
// Pure: no database, safe to import in the browser.
// ─────────────────────────────────────────────────────────────

import type { SeatiksPayout } from "./parsers/seatiksPayout";
import type { ViagogoPayment } from "./parsers/viagogoPayment";
import type { PayoutPlan } from "./payouts";

export const PAYOUT_OPEN = "__payout";
export const PAYOUT_DONE = "__payout_done";
export const PAYOUT_CATEGORIES = [PAYOUT_OPEN, PAYOUT_DONE] as const;

export const isPayoutCategory = (c: string | null | undefined) =>
  c === PAYOUT_OPEN || c === PAYOUT_DONE;

/** One sale the payout covers, and what the tracker did with it. */
export type PayoutLine = {
  event: string | null;
  qty: number | null;
  amount: number;
  currency: string;
  code: string | null;
  /** marked: set to Paid now · already: was Paid before · none: no such sale in the tracker */
  paid: "marked" | "already" | "none";
};

export type PayoutDetail = { platform: "seatiks" | "viagogo"; ref: string | null; lines: PayoutLine[] };

/** What goes into `entries`. One per currency: a payout in two currencies is two transfers. */
export type PayoutEntryRow = {
  kind: "income";
  description: string;
  amount: number;
  currency: string;
  category: typeof PAYOUT_OPEN;
  occurred_at: string;
  note: string;
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

function lineStatus(plan: PayoutPlan, item: unknown): PayoutLine["paid"] {
  const m = plan.matches.find((x) => x.item === item);
  return !m ? "none" : m.alreadyPaid ? "already" : "marked";
}

function rows(
  platform: PayoutDetail["platform"], ref: string | null, title: string,
  lines: PayoutLine[], totals: { currency: string; amount: number }[], day: string,
): PayoutEntryRow[] {
  return totals.map((t) => {
    const mine = lines.filter((l) => l.currency === t.currency);
    const detail: PayoutDetail = { platform, ref, lines: mine.length ? mine : lines };
    return {
      kind: "income",
      description: `${title} · ${plural(detail.lines.length, "sale")}`,
      amount: round2(t.amount),
      currency: t.currency,
      category: PAYOUT_OPEN,
      occurred_at: day,
      note: JSON.stringify(detail),
    };
  });
}

/** Totals per currency, from the lines when the mail gave none. */
function totalsOf(lines: PayoutLine[], given: { currency: string; amount: number }[]) {
  if (given.length) return given;
  const by = new Map<string, number>();
  for (const l of lines) by.set(l.currency, (by.get(l.currency) ?? 0) + l.amount);
  return [...by].map(([currency, amount]) => ({ currency, amount }));
}

export function seatiksPayoutRows(p: SeatiksPayout, plan: PayoutPlan, today: string): PayoutEntryRow[] {
  const lines: PayoutLine[] = p.items.map((it) => ({
    event: it.eventName, qty: it.qty, amount: it.amount, currency: it.currency, code: it.code,
    paid: lineStatus(plan, it),
  }));
  return rows("seatiks", null, "Seatiks wallet credited", lines, totalsOf(lines, p.totals), p.creditedOn ?? today);
}

/** `items` are the payment's lines as handed to the planner, in the same order. */
export function viagogoPayoutRows(
  p: ViagogoPayment, plan: PayoutPlan, items: PayoutPlan["matches"][number]["item"][], today: string,
): PayoutEntryRow[] {
  const lines: PayoutLine[] = p.items.map((it, i) => ({
    event: it.eventName, qty: it.qty, amount: it.amount, currency: p.currency, code: it.orderId || null,
    paid: lineStatus(plan, items[i]),
  }));
  return rows("viagogo", p.reference, `viagogo payment #${p.reference}`, lines,
    [{ currency: p.currency, amount: p.total }], p.paidOn ?? today);
}

/** The payout's identity, so a mail read twice is kept once. */
export function seatiksPayoutKey(p: SeatiksPayout): string {
  const codes = p.items.map((i) => (i.code ?? "").toUpperCase()).sort().join(",");
  const sums = p.totals.map((t) => `${t.amount}${t.currency}`).join("+");
  return `seatiks:${p.creditedOn ?? ""}:${codes || sums}`;
}
export const viagogoPayoutKey = (p: ViagogoPayment) => `viagogo:${p.reference}`;

/** The stored detail of a payout entry; null for anything unreadable. */
export function readPayoutDetail(note: string | null | undefined): PayoutDetail | null {
  try {
    const d = JSON.parse(note ?? "");
    return d && Array.isArray(d.lines) ? (d as PayoutDetail) : null;
  } catch {
    return null;
  }
}
