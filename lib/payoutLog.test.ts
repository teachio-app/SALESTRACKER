// Run: npx tsx lib/payoutLog.test.ts
// Review's Payouts tab: what a payout mail turns into, and that viagogo
// payments still find their sales now that every sale is linked by hand.

import { parseSeatiksPayout } from "./parsers/seatiksPayout";
import { PAYOUT_4_SALES } from "./parsers/__fixtures__/seatiks-payouts";
import { planSeatiksPayout, type PayoutRow } from "./payouts";
import {
  seatiksPayoutRows, viagogoPayoutRows, seatiksPayoutKey, viagogoPayoutKey, readPayoutDetail,
  isPayoutCategory, PAYOUT_OPEN, PAYOUT_DONE,
} from "./payoutLog";
import type { ViagogoPayment } from "./parsers/viagogoPayment";

let failed = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) console.log(`        expected ${JSON.stringify(expected)}\n        actual   ${JSON.stringify(actual)}`);
}

const row = (o: Partial<PayoutRow>): PayoutRow => ({
  id: "r", event_name: "x", source: "seatix", order_ref: null, qty_sold: 1, sell_price: 0,
  currency: "EUR", paid_out: false, sold_at: "2026-10-01", sales: [], ...o,
});

console.log("\nSeatiks wallet credit → Payouts tab");
{
  const p = parseSeatiksPayout(PAYOUT_4_SALES)!;
  const plan = planSeatiksPayout(p.items, [
    row({ id: "a", order_ref: "5865F799", qty_sold: 4, sell_price: 400, sales: [{ qty: 4, amount: 400, gross: 800, share: 0.5 }] }),
  ]);
  const rows = seatiksPayoutRows(p, plan, "2026-12-15");
  check("one entry per currency", rows.map((r) => [r.amount, r.currency]), [[1550, "EUR"], [172.32, "USD"]]);
  check("open, dated the credit day", rows.map((r) => [r.category, r.occurred_at]), [[PAYOUT_OPEN, "2026-10-06"], [PAYOUT_OPEN, "2026-10-06"]]);
  const eur = readPayoutDetail(rows[0].note)!;
  check("the EUR entry lists the EUR sales", eur.lines.map((l) => l.currency), ["EUR", "EUR", "EUR"]);
  check("what was found", eur.lines.map((l) => [l.code, l.paid]), [["5865F799", "marked"], ["F2AE369E", "none"], ["7F0B6B2F", "none"]]);
  check("described", rows[1].description, "Seatiks wallet credited · 1 sale");
  check("its key is stable", seatiksPayoutKey(p), seatiksPayoutKey(parseSeatiksPayout(PAYOUT_4_SALES)!));
}

console.log("\nviagogo payment → linked sales paid one by one");
{
  const pay: ViagogoPayment = {
    reference: "998877", paidOn: "2026-12-12", total: 900, currency: "EUR",
    items: [
      { orderId: "111111", eventName: "Rosalía", amount: 500, qty: 2 },
      { orderId: "222222", eventName: "Rosalía", amount: 400, qty: 2 },
      { orderId: "333333", eventName: "Someone else", amount: 0, qty: 1 },
    ],
  };
  // A purchase with two sales dragged onto it from Review: the row's order_ref
  // is the last one linked, the first sale's number is only on its fill.
  const purchase = row({
    id: "p", source: "manual", order_ref: "222222", qty_sold: 4, sell_price: 450,
    sales: [{ qty: 2, amount: 250, gross: 500, ref: "111111" }, { qty: 2, amount: 200, gross: 400, ref: "222222" }],
  });
  const items = pay.items.map((i) => ({ code: i.orderId, eventName: i.eventName, eventDate: null, qty: i.qty, amount: i.amount, currency: pay.currency }));
  const plan = planSeatiksPayout(items, [purchase]);
  check("both sales found", plan.matches.map((m) => [m.item.code, m.how]), [["111111", "fill code"], ["222222", "fill code"]]);
  check("the purchase is paid", plan.updates[0]?.paid_out, true);
  check("the unknown order is reported", plan.unmatched.map((u) => u.code), ["333333"]);
  const rows = viagogoPayoutRows(pay, plan, items, "2026-12-15");
  check("one entry, the payment total", rows.map((r) => [r.amount, r.currency, r.occurred_at]), [[900, "EUR", "2026-12-12"]]);
  check("described", rows[0].description, "viagogo payment #998877 · 3 sales");
  check("each line's outcome", readPayoutDetail(rows[0].note)!.lines.map((l) => l.paid), ["marked", "marked", "none"]);
  check("key", viagogoPayoutKey(pay), "viagogo:998877");
}

console.log("\ncategories and notes");
check("open and done are payouts", [isPayoutCategory(PAYOUT_OPEN), isPayoutCategory(PAYOUT_DONE)], [true, true]);
check("a real entry is not", [isPayoutCategory("Fees"), isPayoutCategory(null)], [false, false]);
check("an unreadable note reads as nothing", [readPayoutDetail("not json"), readPayoutDetail(null)], [null, null]);

console.log(failed === 0 ? "\nAll checks passed.\n" : `\n${failed} check(s) FAILED.\n`);
process.exit(failed === 0 ? 0 : 1);
