// Run: npx tsx lib/payouts.test.ts
//
// Seatiks payouts, end to end on the pure side: the real "wallet credited"
// mails parse (HTML and the glued plain-text fallback), the sale confirmation
// yields the code they list, and the planner pays the right rows — by code,
// by a fill's code, or by event + qty + amount for sales recorded before codes.

import { isSeatiksPayout, parseSeatiksPayout, parseShortDate } from "./parsers/seatiksPayout";
import { parseSeatix } from "./parsers/seatix";
import { isViagogoPayment } from "./parsers/viagogoPayment";
import { processEmail } from "./parsers";
import { planSeatiksPayout, type PayoutRow } from "./payouts";
import { seatiksPayoutPayload } from "./discord";
import { PAYOUT_4_SALES, PAYOUT_1_SALE, SALE_472B19AC } from "./parsers/__fixtures__/seatiks-payouts";

let failed = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) console.log(`        expected ${JSON.stringify(expected)}\n        actual   ${JSON.stringify(actual)}`);
}

console.log("\nrecognising the mail");
check("a payout is a payout", isSeatiksPayout(PAYOUT_4_SALES), true);
check("a sale confirmation is not", isSeatiksPayout(SALE_472B19AC), false);
check("not mistaken for a viagogo payment", isViagogoPayment(PAYOUT_4_SALES), false);
check("not read as a sale", processEmail(PAYOUT_4_SALES).action, "skip");
check("the Seatix sale parser ignores it", parseSeatix(PAYOUT_4_SALES), null);

console.log("\nthe four-sale payout, from the HTML table");
{
  const p = parseSeatiksPayout(PAYOUT_4_SALES)!;
  check("4 sales", p.items.length, 4);
  check("first row", p.items[0], { code: "5865F799", eventName: "Nations League - Denmark vs Portugal", eventDate: "2026-10-01", qty: 4, amount: 800, currency: "EUR" });
  check("the USD row", p.items[3], { code: "F1B115BB", eventName: "Celine Dion Nanterre", eventDate: "2026-09-23", qty: 1, amount: 172.32, currency: "USD" });
  check("totals per currency", p.totals, [{ amount: 1550, currency: "EUR" }, { amount: 172.32, currency: "USD" }]);
  check("credited on", p.creditedOn, "2026-10-06");
}

console.log("\nthe glued plain text, when there is no HTML");
{
  const p = parseSeatiksPayout({ ...PAYOUT_4_SALES, html: "" })!;
  check("same 4 sales", p.items.map((i) => [i.code, i.qty, i.amount, i.currency]), [
    ["5865F799", 4, 800, "EUR"], ["F2AE369E", 2, 540, "EUR"], ["7F0B6B2F", 2, 210, "EUR"], ["F1B115BB", 1, 172.32, "USD"],
  ]);
  check("event names kept", p.items[0].eventName, "Nations League - Denmark vs Portugal");
  check("totals", p.totals, [{ amount: 1550, currency: "EUR" }, { amount: 172.32, currency: "USD" }]);
}

console.log("\nthe one-sale payout");
{
  const p = parseSeatiksPayout(PAYOUT_1_SALE)!;
  check("one sale", p.items, [{ code: "8EEB3937", eventName: "Teddy Swims", eventDate: "2027-03-17", qty: 2, amount: 371.31, currency: "USD" }]);
  check("credited on", p.creditedOn, "2026-10-04");
}

console.log("\nthe sale confirmation now keeps its code");
{
  const s = parseSeatix(SALE_472B19AC)!;
  check("order ref from the subject", s.orderRef, "472B19AC");
  check("the dedupe key is unchanged", s.externalId.startsWith("seatix:"), true);
}

console.log("\nshort dates");
check("01-Oct-26", parseShortDate("01-Oct-26"), "2026-10-01");
check("17-Mar-27", parseShortDate("17-Mar-27"), "2027-03-17");
check("not a date", parseShortDate("Oct 1"), null);

console.log("\npaying the right rows");
{
  const row = (o: Partial<PayoutRow>): PayoutRow => ({
    id: Math.random().toString(36).slice(2), event_name: "Nations League - Denmark vs Portugal", source: "seatix",
    order_ref: null, qty_sold: 2, sell_price: 0, currency: "EUR", paid_out: false, sold_at: "2026-09-26T10:00:00Z",
    sales: [], ...o,
  });
  const byCode = row({ id: "code", order_ref: "5865F799", qty_sold: 4, sell_price: 800, sales: [{ qty: 4, amount: 800, ref: "5865F799" }] });
  // Two identical older sales — one of them is paid by "F2AE369E".
  const twinA = row({ id: "twinA", sell_price: 540, sold_at: "2026-09-25T08:00:00Z", sales: [{ qty: 2, amount: 540 }] });
  const twinB = row({ id: "twinB", sell_price: 540, sold_at: "2026-09-27T08:00:00Z", sales: [{ qty: 2, amount: 540 }] });
  // A purchase that sold in two fills; one of them is 7F0B6B2F.
  const purchase = row({ id: "purchase", source: "manual", qty_sold: 4, sell_price: 420, sales: [
    { qty: 2, amount: 210, ref: "7F0B6B2F" }, { qty: 2, amount: 210, ref: "AAAA1111" },
  ] });
  const usd = row({ id: "usd", event_name: "Celine Dion Nanterre", qty_sold: 1, sell_price: 172.32, currency: "USD", sales: [{ qty: 1, amount: 172.32 }] });
  const other = row({ id: "other", event_name: "Something Else", sell_price: 540 });

  const plan = planSeatiksPayout(parseSeatiksPayout(PAYOUT_4_SALES)!.items, [byCode, twinA, twinB, purchase, usd, other]);
  const how = Object.fromEntries(plan.matches.map((m) => [m.item.code, `${m.rowId}:${m.how}`]));
  check("5865F799 by the row's code", how["5865F799"], "code:fill code");
  check("F2AE369E by amount — the older twin", how["F2AE369E"], "twinA:amount");
  check("7F0B6B2F by the fill's code", how["7F0B6B2F"], "purchase:fill code");
  check("F1B115BB by amount, in USD", how["F1B115BB"], "usd:amount");
  check("nothing left unmatched", plan.unmatched.length, 0);

  const upd = Object.fromEntries(plan.updates.map((u) => [u.id, u.paid_out]));
  check("single sales are paid", [upd.code, upd.twinA, upd.usd], [true, true, true]);
  check("the twin not listed stays unpaid", "twinB" in upd, false);
  check("a purchase with one of two fills paid is NOT paid", upd.purchase, false);
  check("…but that fill is", plan.updates.find((u) => u.id === "purchase")!.sales.map((f) => !!f.paid), [true, false]);
  check("another event's €540 is untouched", "other" in upd, false);

  // The second fill's payout arriving later completes the purchase.
  const later = planSeatiksPayout(
    [{ code: "AAAA1111", eventName: "Nations League - Denmark vs Portugal", eventDate: "2026-10-01", qty: 2, amount: 210, currency: "EUR" }],
    [{ ...purchase, sales: plan.updates.find((u) => u.id === "purchase")!.sales }],
  );
  check("the second payout pays the purchase", later.updates[0]?.paid_out, true);

  const again = planSeatiksPayout(parseSeatiksPayout(PAYOUT_1_SALE)!.items, [row({ id: "teddy", event_name: "Teddy Swims", order_ref: "8EEB3937", paid_out: true, currency: "USD" })]);
  check("an already-paid row is reported, not rewritten", [again.matches[0].alreadyPaid, again.updates.length], [true, 0]);
  check("a payout for nothing in the tracker is unmatched", planSeatiksPayout(parseSeatiksPayout(PAYOUT_1_SALE)!.items, []).unmatched.length, 1);
  check("amount must match to the cent", planSeatiksPayout(parseSeatiksPayout(PAYOUT_1_SALE)!.items,
    [row({ event_name: "Teddy Swims", currency: "USD", sell_price: 371.3, sales: [{ qty: 2, amount: 371.3 }] })]).unmatched.length, 1);
}

console.log("\nthe Discord message");
{
  const p = parseSeatiksPayout(PAYOUT_4_SALES)!;
  const plan = planSeatiksPayout(p.items, []);
  const e = seatiksPayoutPayload(p, plan).embeds[0];
  check("title has both currencies", e.title, "💸 Seatiks wallet credited — +€1,550.00 · +$172.32");
  check("each sale on its own line", (e.description ?? "").split("\n").length, 4);
  check("unmatched sales are called out", e.fields.some((f) => f.name === "Not matched"), true);
}

console.log(failed === 0 ? "\nAll payout tests passed.\n" : `\n${failed} test(s) FAILED.\n`);
process.exit(failed === 0 ? 0 : 1);
