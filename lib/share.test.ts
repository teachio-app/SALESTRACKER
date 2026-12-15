// Run: npx tsx lib/share.test.ts
// The 50/50 split with the partner, and money in other currencies.

import { shareOf, splitFill, reshare, saleFill, platformAmount, saleTotals, SHARED, type SaleFill } from "./supabase";
import { parseFrankfurter, parseEcbXml, rateDay, toBase } from "./fx";
import { planSeatiksPayout, type PayoutRow } from "./payouts";
import { buyOriginKey, parseBuyOriginKey } from "./buyOrigin";

let failed = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) console.log(`        expected ${JSON.stringify(expected)}\n        actual   ${JSON.stringify(actual)}`);
}

console.log("\nshareOf() — shared is the default");
check("a purchase with nothing set is shared", shareOf({}), 0.5);
check("solo is ours in full", shareOf({ solo: true }), 1);
check("no purchase at all (a REVIEW sale) is shared", shareOf(null), SHARED);

console.log("\nsaleFill() — what the poller stores");
const eur = saleFill({ qty: 2, amount: 480, currency: "EUR", at: "2026-12-14", ext: "viagogo:1", source: "viagogo", ref: "159" }, SHARED, null);
check("our half counts", eur.amount, 240);
check("the whole is kept", [eur.gross, eur.share], [480, 0.5]);
check("no conversion note on EUR", "orig" in eur, false);
check("dedupe key and code kept", [eur.ext, eur.ref, eur.source], ["viagogo:1", "159", "viagogo"]);
const gbp = saleFill({ qty: 2, amount: 400, currency: "GBP", at: "2026-12-14" }, SHARED, { from: "GBP", rate: 1.1971, date: "2026-12-14" });
check("GBP converted, then halved", [gbp.gross, gbp.amount], [478.84, 239.42]);
check("the platform's own amount is kept", gbp.orig, { amount: 400, currency: "GBP", rate: 1.1971, date: "2026-12-14" });
const solo = saleFill({ qty: 1, amount: 172.32, currency: "USD", at: "2026-12-14" }, 1, { from: "USD", rate: 0.92989, date: "2026-12-14" });
check("a solo sale counts in full", solo.amount, solo.gross);
check("a rate for another currency is not applied", saleFill({ qty: 1, amount: 100, currency: "EUR", at: "x" }, 1, { from: "GBP", rate: 1.2, date: "x" }).amount, 100);

console.log("\nsplitFill() — linking a REVIEW sale");
check("a sale from before the split: its amount was the whole", splitFill({ qty: 2, amount: 500 }, SHARED), { qty: 2, amount: 250, gross: 500, share: 0.5 });
check("…onto a solo purchase stays whole", splitFill({ qty: 2, amount: 500 }, 1).amount, 500);
check("a new REVIEW sale (already halved) onto a solo purchase is whole again", splitFill(eur, 1).amount, 480);
check("…and onto a shared one stays half", splitFill(eur, SHARED).amount, 240);

console.log("\nreshare() — switching a purchase to or from solo");
const fills: SaleFill[] = [eur, { qty: 1, amount: 150 }];
const toSolo = reshare(fills, 1);
check("a sale that knows its whole is re-split", toSolo[0].amount, 480);
check("a sale typed before the split is left alone", toSolo[1], { qty: 1, amount: 150 });
check("back to shared lands where it started", reshare(toSolo, SHARED)[0].amount, 240);
check("the row total follows", saleTotals(toSolo).amount, 630);

console.log("\nplatformAmount() — what payout mails quote");
check("EUR sale: the whole", platformAmount(eur), 480);
check("GBP sale: the GBP", platformAmount(gbp), 400);
check("an old sale: its amount", platformAmount({ qty: 1, amount: 99 }), 99);

console.log("\nSeatiks payouts still find halved sales");
{
  const row = (r: Partial<PayoutRow>): PayoutRow => ({
    id: "r", event_name: "Eric Clapton London", source: "seatix", order_ref: null, qty_sold: 2,
    sell_price: 0, currency: "EUR", paid_out: false, sold_at: "2026-12-14", sales: [], ...r,
  });
  const half = saleFill({ qty: 2, amount: 310, currency: "EUR", at: "2026-12-14" }, SHARED, null);
  const item = { code: "ZZZ", eventName: "Eric Clapton London", eventDate: "2027-05-01", qty: 2, amount: 310, currency: "EUR" };
  const plan = planSeatiksPayout([item], [row({ id: "a", sell_price: half.amount, sales: [half] })]);
  check("matched on the whole amount, not our half", plan.matches.map((m) => [m.rowId, m.how]), [["a", "amount"]]);
  const usd = saleFill({ qty: 1, amount: 172.32, currency: "USD", at: "2026-12-14" }, SHARED, { from: "USD", rate: 0.92989, date: "2026-12-14" });
  const plan2 = planSeatiksPayout(
    [{ ...item, qty: 1, amount: 172.32, currency: "USD" }],
    [row({ id: "u", qty_sold: 1, sell_price: usd.amount, sales: [usd] })],
  );
  check("a USD sale stored in EUR is matched in USD", plan2.matches.map((m) => m.rowId), ["u"]);
}

console.log("\nexchange rates");
check("Frankfurter answer", parseFrankfurter({ amount: 1, base: "GBP", date: "2026-12-14", rates: { EUR: 1.1971 } }, "GBP"),
  { from: "GBP", rate: 1.1971, date: "2026-12-14", source: "frankfurter" });
check("an answer for another currency is refused", parseFrankfurter({ base: "USD", date: "2026-12-14", rates: { EUR: 0.93 } }, "GBP"), null);
check("an error body is refused", parseFrankfurter({ message: "not found" }, "GBP"), null);
const xml = `<Cube><Cube time='2026-12-14'><Cube currency='USD' rate='1.0754'/><Cube currency='GBP' rate='0.83538'/></Cube></Cube>`;
check("ECB file: quoted per EUR, so inverted", parseEcbXml(xml, "GBP"), { from: "GBP", rate: 1.197060, date: "2026-12-14", source: "ecb" });
check("ECB file without that currency", parseEcbXml(xml, "JPY"), null);
check("a future date asks for today", rateDay("2027-05-01", "2026-12-15"), "2026-12-15");
check("a past date is kept", rateDay("2026-12-01T10:00:00Z", "2026-12-15"), "2026-12-01");
check("no date is today", rateDay(null, "2026-12-15"), "2026-12-15");
check("toBase rounds to the cent", toBase(400, 1.19706), 478.82);

console.log("\na purchase's currency, kept beside the row");
{
  const id = "09b6cd8f-1412-4c6b-9087-55c42e364a67";
  const o = { amount: 300, currency: "GBP", rate: 1.1971, date: "2026-12-14" };
  check("key", buyOriginKey(id, o), id + "|GBP|300|1.1971|2026-12-14");
  check("read back", parseBuyOriginKey(buyOriginKey(id, o)), { id, origin: o });
  check("no date is fine", parseBuyOriginKey(id + "|USD|99.5|0.92989|"), { id, origin: { amount: 99.5, currency: "USD", rate: 0.92989 } });
  check("malformed is ignored", [parseBuyOriginKey("junk"), parseBuyOriginKey(id + "|gbp|1|1|"), parseBuyOriginKey(id + "|GBP|1|0|")], [null, null, null]);
}

console.log(failed === 0 ? "\nAll checks passed.\n" : `\n${failed} check(s) FAILED.\n`);
process.exit(failed === 0 ? 0 : 1);
