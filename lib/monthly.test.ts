// Run: npx tsx lib/monthly.test.ts
// Monthly bucketing. Shared by the charts and the overview, so an error here
// makes two pages tell different stories about the same month — and the
// disagreement is what you'd notice, not the cause.

import {
  buildMonths, monthTotals, monthKeyOf, eventMonth, undatedInvestment,
  unsoldCost, stockByEventMonth,
} from "./monthly";
import type { CashEntry, Ticket } from "./supabase";

let failed = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) console.log(`        expected ${JSON.stringify(expected)}\n        actual   ${JSON.stringify(actual)}`);
}

function ticket(t: Partial<Ticket>): Ticket {
  return {
    id: Math.random().toString(36).slice(2), event_name: "E", event_date: null, location: null,
    section: null, seat_row: null, seats: null, qty_total: 1, qty_sold: 1, status: "sold",
    buy_price: 100, sell_price: 150, currency: "EUR", order_ref: null, source: null,
    external_id: null, needs_review: false, purchase_date: null, ticket_type: null,
    email_used: null, payment_method: null, vgg_event_id: null, comment: null, paid_out: false,
    flagged: false, flag_note: null, sales: [], profit: 0, sold_at: null,
    created_at: "2026-01-01T00:00:00Z", updated_at: "", ...t,
  };
}
function entry(e: Partial<CashEntry>): CashEntry {
  return {
    id: Math.random().toString(36).slice(2), kind: "income", description: "x", amount: 100,
    currency: "EUR", category: null, occurred_at: "2026-03-10", ticket_id: null, note: null,
    created_at: "", updated_at: "", ...e,
  };
}

console.log("\nwhich month is this in");
check("sliced, not parsed — no timezone can shift it", monthKeyOf("2026-03-01T00:30:00Z"), "2026-03");
check("a plain date", monthKeyOf("2026-03-01"), "2026-03");
check("nothing", monthKeyOf(null), null);
// A result belongs to the month the EVENT is played, not the month it sold in:
// selling in May for a September match is September's result, not May's.
check("the event date wins over the sale date",
  eventMonth({ sold_at: "2026-05-02T00:00:00Z", event_date: "2026-09-01", created_at: "2026-01-01" }), "2026-09");
check("no event date → fall back to the sale",
  eventMonth({ sold_at: "2026-05-02T00:00:00Z", event_date: null, created_at: "2026-01-01" }), "2026-05");
check("neither → creation", eventMonth({ sold_at: null, event_date: null, created_at: "2026-01-01" }), "2026-01");

console.log("\nbuckets");
// No purchase_date on these: this block is about the SALE dimension, and a
// purchase would add months of its own and make the assertions ambiguous.
const tickets = [
  ticket({ event_date: "2026-03-05", sold_at: "2026-01-05T00:00:00Z", buy_price: 100, sell_price: 150 }),
  ticket({ event_date: "2026-03-20", sold_at: "2026-02-20T00:00:00Z", buy_price: 200, sell_price: 260 }),
  ticket({ event_date: "2026-05-01", sold_at: "2026-01-01T00:00:00Z", buy_price: 100, sell_price: 80 }),
];
const entries = [
  entry({ occurred_at: "2026-03-10", kind: "income", amount: 300 }),
  entry({ occurred_at: "2026-04-02", kind: "expense", amount: 50 }),
];
const m = buildMonths(tickets, entries);
check("gap-filled, so the axis is real time", m.map((x) => x.key), ["2026-03", "2026-04", "2026-05"]);
check("March: two sales", m[0].sales, 2);
check("March revenue", m[0].revenue, 410);
check("March ticket profit", m[0].ticketProfit, 110);
check("March cash in", m[0].cashIn, 300);
check("March net = tickets + cash", m[0].net, 410);
check("April has no sales but still exists, with its cost", [m[1].sales, m[1].net], [0, -50]);
check("May is a loss", m[2].net, -20);
check("running total", m.map((x) => x.cum), [410, 360, 340]);

console.log("\npurchases — money going out, on its own timeline");
// Bought in February, sold in March: an investment in one month and a sale in
// the other. Before this, buying was invisible until the month it sold in.
const bought = buildMonths(
  [ticket({ purchase_date: "2026-02-14", event_date: "2026-03-05", sold_at: "2026-02-20T00:00:00Z", buy_price: 500, sell_price: 700 })],
  []
);
check("both months exist", bought.map((b) => b.key), ["2026-02", "2026-03"]);
check("February records the purchase", [bought[0].purchases, bought[0].invested], [1, 500]);
check("...and no sale", bought[0].sales, 0);
check("March records the sale", [bought[1].sales, bought[1].revenue], [1, 700]);
check("...and no purchase", bought[1].purchases, 0);

// The rule that matters: buying stock is money moved, not money lost. A month
// of heavy buying must not read as a loss.
check("a purchase does NOT dent net", bought[0].net, 0);
check("net still equals ticket profit + cash", bought[1].net, 200);
check("unsold stock is still counted as invested",
  buildMonths([ticket({ purchase_date: "2026-02-01", qty_sold: 0, sold_at: null, buy_price: 300 })])[0].invested, 300);
check("a row with no buy price is not a purchase",
  buildMonths([ticket({ purchase_date: "2026-02-01", buy_price: 0, qty_sold: 0, sold_at: null })]).length, 0);

console.log("\nan undated purchase is never placed in a month");
// Measured, not assumed: 150 of 168 priced rows in the real book were imported
// on one day with events spread over a year. A created_at fallback would have
// put 121,030 EUR of buying into a month that saw almost none of it.
const undated = ticket({
  purchase_date: null, created_at: "2026-07-17T00:00:00Z", event_date: "2026-11-01",
  sold_at: null, qty_sold: 0, buy_price: 800,
});
check("it forms no month at all", buildMonths([undated]).length, 0);
check("but it is counted, and countable", undatedInvestment([undated]), { total: 800, rows: 1 });
check("a dated purchase is not 'undated'",
  undatedInvestment([ticket({ purchase_date: "2026-02-01", buy_price: 500 })]), { total: 0, rows: 0 });
check("nor is a row with no buy price",
  undatedInvestment([ticket({ purchase_date: null, buy_price: 0 })]), { total: 0, rows: 0 });

console.log("\ncash can be excluded");
const noCash = buildMonths(tickets, entries, { includeCash: false });
check("net is tickets only", noCash.map((x) => x.net), [110, 0, -20]);
check("but the cash columns are still filled in", noCash[0].cashIn, 300);
check("so a page can show cash without folding it in", noCash[1].cashOut, 50);

console.log("\nwhat is left out");
// A payout with no buy price has no known profit; counting it as if the tickets
// were free would flatter every chart. Same rule as everywhere else in the app.
check("a sold row with no buy price contributes nothing",
  buildMonths([ticket({ event_date: "2026-03-01", buy_price: 0, sell_price: 240 })]).length, 0);
check("an unsold row contributes nothing",
  buildMonths([ticket({ sold_at: null, event_date: "2026-03-01", qty_sold: 0, purchase_date: null })]).length, 0);

// The case the whole change is for.
const ahead = buildMonths([ticket({
  purchase_date: "2026-08-01", event_date: "2027-06-10", sold_at: "2026-08-20T00:00:00Z",
  buy_price: 400, sell_price: 900,
})]);
check("bought and sold in August, event next June → two clocks",
  ahead.filter((b) => b.invested || b.sales).map((b) => [b.key, b.invested, b.sales]),
  [["2026-08", 400, 0], ["2027-06", 0, 1]]);
check("...and the profit lands with the event", ahead[ahead.length - 1].ticketProfit, 500);
check("no data at all → no months", buildMonths([], []), []);

console.log("\ntotals agree with the buckets");
const t = monthTotals(m);
check("net", t.net, m.reduce((s, x) => s + x.net, 0));
check("net equals the last cumulative point", t.net, m[m.length - 1].cum);
// Ticket cost 100 + 200 + 100 = 400, plus the 50 manual cost.
check("invested counts manual costs too", t.invested, 450);
check("cost is the ticket side alone", t.cost, 400);
check("roi = net / invested", Number(t.roi.toFixed(2)), Number(((340 / 450) * 100).toFixed(2)));
check("empty months, no divide by zero", monthTotals([]).roi, 0);

console.log("\nbuying is stock, not a loss");
// The November case: a big batch bought, nothing sold yet. The month shows the
// money sitting in tickets and no loss anywhere.
const nov = buildMonths([
  ticket({ purchase_date: "2026-11-26", event_date: "2027-05-13", buy_price: 9279, qty_total: 1, qty_sold: 0, sell_price: 0, sold_at: null }),
  ticket({ purchase_date: "2026-11-06", event_date: "2026-11-14", buy_price: 411, qty_total: 1, qty_sold: 1, sell_price: 674, sold_at: "2026-11-27" }),
  ticket({ purchase_date: "2026-11-20", event_date: "2027-01-21", buy_price: 400, qty_total: 4, qty_sold: 1, sell_price: 150, sold_at: "2026-11-30" }),
]);
const novB = nov.find((b) => b.key === "2026-11")!;
check("bought: everything paid that month", novB.invested, 9279 + 411 + 400);
check("in stock: only the unsold part (9279 + 3 of 4 × 100)", novB.stock, 9279 + 300);
check("the unsold batch puts nothing into profit", novB.ticketProfit, 674 - 411);
check("totals carry the stock", monthTotals(nov).stock, 9279 + 300);
check("unsold cost of a part-sold batch", unsoldCost({ buy_price: 400, qty_total: 4, qty_sold: 1 }), 300);
check("an oversold row has nothing left in stock", unsoldCost({ buy_price: 100, qty_total: 1, qty_sold: 2 }), 0);
check("an unpriced row has no stock to count", unsoldCost({ buy_price: 0, qty_total: 2, qty_sold: 0 }), 0);

console.log("\nwhere the stock comes back");
const pipe = stockByEventMonth([
  ticket({ event_date: "2027-01-21", buy_price: 3000, qty_total: 1, qty_sold: 0 }),
  ticket({ event_date: "2027-01-05", buy_price: 400, qty_total: 4, qty_sold: 1 }),
  ticket({ event_date: "2027-03-02", buy_price: 500, qty_total: 1, qty_sold: 0 }),
  ticket({ event_date: "2026-05-10", buy_price: 178, qty_total: 1, qty_sold: 0 }), // already played
  ticket({ event_date: null, buy_price: 90, qty_total: 1, qty_sold: 0 }),          // no date
  ticket({ event_date: "2027-01-30", buy_price: 999, qty_total: 1, qty_sold: 1 }), // sold out
], "2026-12");
check("months run from the first upcoming one, gaps filled", pipe.upcoming.map((b) => b.key), ["2027-01", "2027-02", "2027-03"]);
check("January holds both unsold batches", pipe.upcoming[0].cost, 3000 + 300);
check("...counted as tickets too", pipe.upcoming[0].tickets, 1 + 3);
check("biggest batch first in the drill-down", pipe.upcoming[0].rows[0].buy_price, 3000);
check("an empty month in between is zero, not missing", pipe.upcoming[1].cost, 0);
check("total = the upcoming months only", pipe.total, 3800);
check("played events still unsold are named apart", [pipe.past.cost, pipe.past.batches], [178, 1]);
check("…with the rows, so the page can say which", pipe.past.rows.map((r) => r.event_date), ["2026-05-10"]);
check("rows with no event date are named apart", [pipe.undated.cost, pipe.undated.batches], [90, 1]);
check("nothing in stock → nothing to chart", stockByEventMonth([], "2026-12").upcoming, []);

console.log(failed === 0 ? "\nAll checks passed.\n" : `\n${failed} check(s) FAILED.\n`);
process.exit(failed === 0 ? 0 : 1);
