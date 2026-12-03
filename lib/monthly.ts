// ─────────────────────────────────────────────────────────────
// Monthly aggregation — ONE definition of "which month did this land in",
// shared by the charts and the overview page.
//
// Two things get bucketed and they don't agree on what a date is:
//
//   * a ticket sits on the timeline by when it SOLD — sold_at, falling back to
//     the event date (imported rows carry no sale date) and then to creation;
//   * a cash entry sits on occurred_at, the day the money moved.
//
// Kept here rather than inside the chart, because the moment a second page
// counts the same months a second way, the two disagree and both look broken.
// ─────────────────────────────────────────────────────────────

import {
  earlyEvents, eventKey, isBulk, realizedCost, realizedProfit, signedAmount, todayISO,
  type CashEntry, type Ticket,
} from "./supabase";

export type MonthBucket = {
  key: string;   // "2026-08", sortable
  label: string; // "Aug 26"
  // ── Money going OUT: what was bought this month ──
  // A separate dimension from sales, and deliberately so: a batch bought in
  // June and sold in July is an investment in June and a sale in July. Without
  // this, buying is invisible until the month it happens to sell in.
  purchases: number;
  /** Total paid for those batches. Does NOT touch `net` — see below. */
  invested: number;
  /**
   * The part of `invested` still sitting in unsold tickets — money that hasn't
   * come back yet, not money lost. A month of heavy buying shows a big figure
   * here and nothing in profit until those tickets sell.
   */
  stock: number;
  purchaseRows: Ticket[];
  /** Sold ticket rows with a known cost — the ones profit can be read from. */
  sales: number;
  revenue: number;      // ticket sell price
  cost: number;         // realized cost of what sold
  ticketProfit: number; // revenue − cost
  cashIn: number;       // manual income
  cashOut: number;      // manual costs
  cashNet: number;      // cashIn − cashOut
  /** ticketProfit + cashNet — what the month actually made. */
  net: number;
  cum: number;          // running total of `net` across the returned months
  tickets: Ticket[];    // the rows behind the numbers, for a drill-down
  entries: CashEntry[];
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-08-03T…" → "2026-08". Sliced, not parsed: no timezone can shift it. */
export function monthKeyOf(iso: string | null | undefined): string | null {
  if (!iso || iso.length < 7) return null;
  const k = iso.slice(0, 7);
  return /^\d{4}-\d{2}$/.test(k) ? k : null;
}

/**
 * Where a RESULT sits on the timeline: the month the event is played.
 *
 * Not the month it sold in, and the difference is the whole point. Selling a
 * ticket in August for a match next June is not August's result — the money is
 * owed, the event hasn't happened, and lumping it into August makes a quiet
 * month look busy and next June look empty. A result belongs to the event it
 * came from.
 *
 * sold_at and created_at are only fallbacks for a row with no event date at
 * all; every sold row in this book has one.
 */
export function eventMonth(t: Pick<Ticket, "sold_at" | "event_date" | "created_at">): string | null {
  return monthKeyOf(t.event_date) ?? monthKeyOf(t.sold_at) ?? monthKeyOf(t.created_at);
}

/**
 * When the money went out — `purchase_date` and nothing else.
 *
 * No fallback, and that was measured rather than assumed. `created_at` looks
 * like an obvious stand-in until you check: 150 of the 168 priced rows in this
 * book were bulk-imported on a single day, with event dates spread from March
 * 2026 to March 2027. Falling back to creation would have piled 121,030 EUR of
 * buying into one month that saw almost none of it — a column that looks
 * informative and is fiction. `event_date` is no better: it's when the match is
 * played, often months after the money left.
 *
 * So a purchase with no date is not placed anywhere. See undatedInvestment().
 */
export function purchaseMonth(t: Pick<Ticket, "purchase_date">): string | null {
  return monthKeyOf(t.purchase_date);
}

/**
 * What was bought but can't be placed on the timeline, because nobody recorded
 * when. Reported as one figure beside the months rather than smeared across
 * them: money spent that we can't date is a gap in the data, and the way to
 * show a gap is to name it.
 */
export function undatedInvestment(tickets: Ticket[]): { total: number; rows: number } {
  let total = 0, rows = 0;
  for (const t of tickets) {
    if (t.buy_price > 0 && !purchaseMonth(t)) { total += t.buy_price; rows++; }
  }
  return { total, rows };
}

/**
 * What's still in stock, at cost: the part of buy_price that hasn't sold. For a
 * counted batch that's the unsold tickets' share; for a bulk buy, the cost its
 * sales haven't paid back yet (nothing, once the event has been played).
 */
export function unsoldCost(
  t: Pick<Ticket, "buy_price" | "sell_price" | "qty_sold" | "qty_total" | "event_date">,
  today = todayISO()
): number {
  if (t.buy_price <= 0) return 0;
  return Math.max(0, t.buy_price - realizedCost(t, today));
}

/** A sold row's payout while it's still owed — the same rule as awaitingPayout(). */
export function payoutDue(t: Pick<Ticket, "qty_sold" | "paid_out" | "sell_price">): number {
  return t.qty_sold > 0 && !t.paid_out ? Math.max(0, t.sell_price) : 0;
}

export function monthLabel(key: string): string {
  const [y, m] = key.split("-");
  return `${MONTHS[Number(m) - 1] ?? m} ${y.slice(2)}`;
}

/** Every month from first to last, so the x-axis is real time and not a list. */
function fillGaps(keys: string[]): string[] {
  if (keys.length === 0) return [];
  const sorted = [...keys].sort();
  const [fy, fm] = sorted[0].split("-").map(Number);
  const [ly, lm] = sorted[sorted.length - 1].split("-").map(Number);
  const out: string[] = [];
  for (let y = fy, m = fm; y < ly || (y === ly && m <= lm); m === 12 ? ((m = 1), y++) : m++) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
  }
  return out;
}

/**
 * Monthly buckets, oldest first.
 *
 * Only sold rows WITH a known cost contribute ticket profit — a payout whose
 * cost nobody typed in has no profit, and counting it as if the tickets were
 * free would make every chart flatter. That's the same rule the rest of the app
 * uses; unpriced rows are simply absent here.
 *
 * `includeCash` decides whether manual income and costs move `net`. The cash
 * columns are always populated either way, so a page can show them without
 * folding them in.
 */
export function buildMonths(
  tickets: Ticket[],
  entries: CashEntry[] = [],
  { includeCash = true, today = todayISO() }: { includeCash?: boolean; today?: string } = {}
): MonthBucket[] {
  const acc = new Map<string, MonthBucket>();
  const blank = (key: string): MonthBucket => ({
    key, label: monthLabel(key), purchases: 0, invested: 0, stock: 0, purchaseRows: [],
    sales: 0, revenue: 0, cost: 0, ticketProfit: 0,
    cashIn: 0, cashOut: 0, cashNet: 0, net: 0, cum: 0, tickets: [], entries: [],
  });
  const at = (key: string) => acc.get(key) ?? acc.set(key, blank(key)).get(key)!;

  // Purchases: every priced row, sold or not. Stock bought and still sitting
  // there is money spent, and the point of the column is to show that.
  for (const t of tickets) {
    if (t.buy_price <= 0) continue;
    const key = purchaseMonth(t);
    if (!key) continue;
    const b = at(key);
    b.purchases++;
    b.invested += t.buy_price;
    b.stock += unsoldCost(t, today);
    b.purchaseRows.push(t);
  }

  for (const t of tickets) {
    if (t.qty_sold <= 0 || t.buy_price <= 0) continue;
    const key = eventMonth(t);
    if (!key) continue;
    const b = at(key);
    b.sales++;
    b.revenue += t.sell_price;
    b.cost += realizedCost(t, today);
    b.ticketProfit += realizedProfit(t, today);
    b.tickets.push(t);
  }

  for (const e of entries) {
    const key = monthKeyOf(e.occurred_at);
    if (!key) continue;
    const b = at(key);
    if (e.kind === "expense") b.cashOut += e.amount;
    else b.cashIn += e.amount;
    b.cashNet += signedAmount(e);
    b.entries.push(e);
  }

  const out = fillGaps([...acc.keys()]).map((k) => acc.get(k) ?? blank(k));
  let cum = 0;
  for (const b of out) {
    // `invested` is NOT subtracted here, on purpose. This app's profit model
    // counts a cost only when the tickets it bought actually sell — buying
    // stock is money moved, not money lost — so a month of heavy buying must
    // not read as a loss. It's shown beside the result, never inside it.
    b.net = b.ticketProfit + (includeCash ? b.cashNet : 0);
    cum += b.net;
    b.cum = cum;
  }
  return out;
}

/** Totals across the buckets, so the headline and the bars can't disagree. */
export function monthTotals(months: MonthBucket[]) {
  const t = months.reduce(
    (a, m) => ({
      purchases: a.purchases + m.purchases,
      spent: a.spent + m.invested,
      stock: a.stock + m.stock,
      sales: a.sales + m.sales,
      revenue: a.revenue + m.revenue,
      cost: a.cost + m.cost,
      ticketProfit: a.ticketProfit + m.ticketProfit,
      cashIn: a.cashIn + m.cashIn,
      cashOut: a.cashOut + m.cashOut,
      net: a.net + m.net,
    }),
    { purchases: 0, spent: 0, stock: 0, sales: 0, revenue: 0, cost: 0, ticketProfit: 0, cashIn: 0, cashOut: 0, net: 0 }
  );
  // ROI on what was actually put in: ticket cost plus any manual costs that the
  // net already carries. Without a cost there is no return to express.
  const invested = t.cost + t.cashOut;
  return { ...t, invested, roi: invested > 0 ? (t.net / invested) * 100 : 0 };
}

// ─────────────────────────────────────────────────────────────
// Money still to come back, and the month it comes back in.
//
// Two kinds of it:
//   * unsold tickets — at cost, the one figure known before they sell (for a
//     bulk buy, the cost its sales haven't paid back yet);
//   * sold tickets whose payout hasn't landed — at the sale price, because
//     that is what's actually coming.
//
// Both come back around the event: that's when tickets sell and platforms pay.
// So the timeline is the EVENT month, and recording a sale moves money from the
// first kind to the second at the price it sold for — a sale above cost makes
// the month grow. A payout still owed for an event already played is due now
// and sits in the current month.
//
// The exception is an event paid on transfer (marked early payout, see
// earlyEvents()): its payout can land any day, so the sold part sits in the
// current month too, while the unsold tickets stay on the event month. Such a
// row can show up in two months.
// ─────────────────────────────────────────────────────────────

/**
 * One row's part in a month: its unsold stock at cost and its payout due.
 * `early`: the payout was pulled ahead of a later event month because the
 * event pays on transfer.
 */
export type StockRow = { t: Ticket; unsold: number; due: number; early: boolean };

export type StockBucket = {
  key: string;
  label: string;
  unsold: number;    // unsold tickets, at what was paid for them
  due: number;       // sold, payout not in yet — at the sale price
  total: number;     // unsold + due: what comes back this month
  tickets: number;   // unsold tickets on counted batches (a bulk buy has no count)
  rows: StockRow[];  // what's behind it, biggest first
};

/** Stock that can't sit on the timeline, named rather than dropped. */
export type StockLeftover = { cost: number; batches: number; rows: Ticket[] };

export type StockPipeline = {
  /** From the current month on, gap-filled so the axis is real time. */
  upcoming: StockBucket[];
  total: number;
  unsold: number;
  due: number;
  /** Unsold tickets for events already played: unlikely to come back. */
  past: StockLeftover;
  /** Unsold rows with no event date to place them by. */
  undated: StockLeftover;
};

export function stockByEventMonth(tickets: Ticket[], today: string = todayISO()): StockPipeline {
  const nowKey = today.slice(0, 7);
  const acc = new Map<string, StockBucket>();
  const blank = (key: string): StockBucket => ({
    key, label: monthLabel(key), unsold: 0, due: 0, total: 0, tickets: 0, rows: [],
  });
  const past: StockLeftover = { cost: 0, batches: 0, rows: [] };
  const undated: StockLeftover = { cost: 0, batches: 0, rows: [] };
  const early = earlyEvents(tickets);
  const add = (k: string, t: Ticket, unsold: number, due: number, early: boolean) => {
    const b = acc.get(k) ?? acc.set(k, blank(k)).get(k)!;
    b.unsold += unsold;
    b.due += due;
    b.total += unsold + due;
    if (unsold > 0 && !isBulk(t)) b.tickets += Math.max(0, t.qty_total - t.qty_sold);
    b.rows.push({ t, unsold, due, early });
  };

  for (const t of tickets) {
    const unsold = unsoldCost(t, today);
    const due = payoutDue(t);
    if (unsold <= 0 && due <= 0) continue;
    const key = monthKeyOf(t.event_date);
    // Stock sits on its event month if that's still ahead; otherwise it can't
    // be placed and is named apart.
    const barKey = key !== null && key >= nowKey ? key : null;
    if (unsold > 0 && !barKey) {
      const aside = key ? past : undated;
      aside.cost += unsold;
      aside.batches++;
      aside.rows.push(t);
    }
    const inBar = barKey ? unsold : 0;
    if (inBar <= 0 && due <= 0) continue;
    // The payout comes with its event, unless that's over or undated (owed
    // now) or the event pays on transfer (could land any day now).
    const dueKey = barKey && !early.has(eventKey(t)) ? barKey : nowKey;
    if (dueKey === barKey) {
      add(dueKey, t, inBar, due, false);
    } else {
      if (inBar > 0 && barKey) add(barKey, t, inBar, 0, false);
      if (due > 0) add(dueKey, t, 0, due, barKey !== null);
    }
  }

  // The axis starts this month, so "nothing comes back until March" reads as
  // the empty months it is.
  const upcoming = acc.size === 0 ? [] : fillGaps([nowKey, ...acc.keys()]).map((k) => acc.get(k) ?? blank(k));
  for (const b of upcoming) b.rows.sort((x, y) => y.unsold + y.due - (x.unsold + x.due));
  const sum = (f: (b: StockBucket) => number) => upcoming.reduce((a, b) => a + f(b), 0);
  return {
    upcoming,
    total: sum((b) => b.total),
    unsold: sum((b) => b.unsold),
    due: sum((b) => b.due),
    past,
    undated,
  };
}
