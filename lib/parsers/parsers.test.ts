// Run: npx tsx lib/parsers/parsers.test.ts
// Asserts the parsers against the real emails in __fixtures__/real-emails.ts.

import { parseViagogo } from "./viagogo";
import { parseSeatix } from "./seatix";
import { classify } from "./classify";
import { processEmail } from "./index";
import { parseViagogoPayment, isViagogoPayment } from "./viagogoPayment";
import { parseLa28Order, isLa28Order, parseLa28Date } from "./la28";
import { htmlToText, pickExtractSource } from "../htmlText";
import { shouldOpen } from "../mailFilter";
import { seatixAlertPayload } from "../discord";
import {
  SEATIX_SALE, SEATIX_SALE_TRAP, VIAGOGO_SALE, VIAGOGO_CONCERT,
  SEATIX_SALE_USD, SEATIX_SALE_USD_SUBJECT,
  SEATIX_DENMARK, SEATIX_DENMARK_SUBJECT,
  VIAGOGO_SALE_V2, VIAGOGO_SALE_V2_SUBJECT,
  VIAGOGO_SALE_V3, VIAGOGO_SALE_V3_SUBJECT,
  VIAGOGO_PAYMENT, VIAGOGO_PAYMENT_SUBJECT, asEmail,
  VIAGOGO_DELIVERED, VIAGOGO_DELIVERED_SUBJECT,
  VIAGOGO_SALE_V4, VIAGOGO_SALE_V4_SUBJECT,
  VIAGOGO_DELIVER_REMINDER, VIAGOGO_DELIVER_REMINDER_SUBJECT,
  LA28_CRICKET, LA28_CRICKET_SUBJECT, LA28_CRICKET_HTML,
  LA28_ATHLETICS, LA28_ATHLETICS_SUBJECT,
  LA28_MULTI, LA28_MULTI_SUBJECT,
} from "./__fixtures__/real-emails";

let failed = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  const ok = a === e;
  if (!ok) failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) console.log(`        expected ${e}\n        actual   ${a}`);
}

console.log("\nclassify()");
check("viagogo → sale", classify(asEmail(VIAGOGO_SALE)), "sale");
check("seatix  → sale", classify(asEmail(SEATIX_SALE)), "sale");

console.log("\nparseViagogo()");
const v = parseViagogo(asEmail(VIAGOGO_SALE));
check("recognised", v !== null, true);
check("orderRef", v?.orderRef, "648690186");
check("externalId", v?.externalId, "viagogo:648690186");
check("eventName", v?.eventName, "England vs Argentina - World Cup - Semi Finals (Match 102)");
check("eventDate", v?.eventDate, "2026-07-15");
check("location", v?.location, "Mercedes-Benz Stadium, Atlanta");
check("section", v?.section, "216");
check("seatRow", v?.seatRow, "5");
check("seats", v?.seats, "24 - 24");
check("qty", v?.qty, 1);
check("sellPrice", v?.sellPrice, 3691.8);

console.log("\nparseSeatix()");
const s = parseSeatix(asEmail(SEATIX_SALE));
check("recognised", s !== null, true);
check("eventName", s?.eventName, "France vs England - World Cup - Match 103 (Bronze Final)");
check("eventDate", s?.eventDate, "2026-07-18");
check("location", s?.location, "Hard Rock Stadium");
check("section", s?.section, "122");
check("seatRow", s?.seatRow, "30");
check("seats", s?.seats, "10");
check("qty", s?.qty, 1);
check("sellPrice", s?.sellPrice, 675);
check("faceValue", s?.faceValue, 1500);

console.log("\nparseSeatix() — the sender address must not be read as a seat");
const st = parseSeatix(asEmail(SEATIX_SALE_TRAP));
check("recognised", st !== null, true);
check("seats is the seat, not 'iks sales@seatiks.com'", st?.seats, "14 - 15");
check("section keeps a worded name", st?.section, "Golden Circle 2 Links");
check("seatRow", st?.seatRow, "1");
check("eventName", st?.eventName, "Bad Bunny - Most Wanted Tour");
check("venue", st?.location, "Estadio Metropolitano");
check("qty", st?.qty, 2);
check("payout", st?.sellPrice, 820);
check("faceValue", st?.faceValue, 560);

console.log("\nparseSeatix() — the same layout settling in dollars");
// The money regexes had € hard-coded. A dollar sale matched nothing, payout
// came back null, and the mail was filed as an unreadable stub.
const su = parseSeatix(asEmail(SEATIX_SALE_USD, SEATIX_SALE_USD_SUBJECT));
check("recognised at all", su !== null, true);
check("payout read despite the $ sign", su?.sellPrice, 548.32);
check("currency comes from the mail, not a default", su?.currency, "USD");
check("eventName", su?.eventName, "Andrea Bocelli Cardiff");
check("venue", su?.location, "Principality Stadium - Cardiff");
check("section", su?.section, "Floor Q");
check("seatRow", su?.seatRow, "23");
check("seats", su?.seats, "19-20");
check("qty", su?.qty, 2);
check("faceValue", su?.faceValue, 548.32);
// The euro mail must keep working, and keep saying EUR.
check("euro sale still reads EUR", parseSeatix(asEmail(SEATIX_SALE))?.currency, "EUR");
check("euro payout still 675", parseSeatix(asEmail(SEATIX_SALE))?.sellPrice, 675);

console.log("\nparseViagogo() — concert at an arena (no 'World Cup', no 'Stadium')");
const c = parseViagogo(asEmail(VIAGOGO_CONCERT));
check("recognised", c !== null, true);
check("eventName is the event, not the headline", c?.eventName, "Coldplay - Music of the Spheres Tour");
check("location", c?.location, "O2 Arena, London");
check("eventDate", c?.eventDate, "2026-08-21");
check("qty", c?.qty, 2);
check("sellPrice", c?.sellPrice, 480);

console.log("\nparseViagogo() — NEW 2026 format (Sale Info block)");
const v2email = asEmail(VIAGOGO_SALE_V2, VIAGOGO_SALE_V2_SUBJECT);
check("classifies as sale", classify(v2email), "sale");
const v2 = parseViagogo(v2email);
check("recognised", v2 !== null, true);
check("orderRef", v2?.orderRef, "649272626");
check("eventName", v2?.eventName, "Bad Bunny");
check("eventDate", v2?.eventDate, "2026-07-22");
check("location", v2?.location, "King Baudouin Stadium, Brussels, BE");
check("section", v2?.section, "3 A");
check("seatRow", v2?.seatRow, "21");
check("seats", v2?.seats, "19 - 19");
check("qty", v2?.qty, 1);
check("sellPrice", v2?.sellPrice, 219.75);

console.log("\nparseViagogo() — 'Please send your tickets' format");
const v3email = asEmail(VIAGOGO_SALE_V3, VIAGOGO_SALE_V3_SUBJECT);
check("classifies as sale", classify(v3email), "sale");
const v3 = parseViagogo(v3email);
check("recognised", v3 !== null, true);
check("orderRef", v3?.orderRef, "649481835");
check("eventName", v3?.eventName, "The Weeknd");
check("eventDate (not the ship-by date)", v3?.eventDate, "2026-07-25");
check("location", v3?.location, "San Siro");
check("section", v3?.section, "326");
check("seatRow", v3?.seatRow, "11");
check("qty", v3?.qty, 2);
check("sellPrice (Total Proceeds)", v3?.sellPrice, 123.06);

console.log("\nthe sale that went missing on 24 September — the WHOLE chain");
// It reached the tracker only after a manual rewind. The parser was never at
// fault, so testing the parser alone would have proved nothing: every step
// between the mail arriving and a row existing is asserted here.
const dkMail = asEmail(SEATIX_DENMARK, SEATIX_DENMARK_SUBJECT);
const dkEnvelope = { from: "sales@seatiks.com", subject: SEATIX_DENMARK_SUBJECT };
check("1. the envelope filter opens it", shouldOpen(dkEnvelope), true);
check("2. classify calls it a sale", classify(dkMail), "sale");
check("3. processEmail inserts it", processEmail(dkMail).action, "insert");
const dk = parseSeatix(dkMail);
check("4. and it parses", dk !== null, true);
check("   eventName", dk?.eventName, "Nations League - Denmark vs Portugal");
check("   eventDate", dk?.eventDate, "2026-10-01");
check("   venue", dk?.location, "Parken Stadium");
check("   section", dk?.section, "Tribune A A2");
check("   seatRow", dk?.seatRow, "6");
check("   seats", dk?.seats, "2-3");
check("   qty", dk?.qty, 2);
check("   payout", dk?.sellPrice, 500);
check("   currency", dk?.currency, "EUR");
check("   faceValue", dk?.faceValue, 120);
// Seatix fronts several marketplaces — this one sold through Ticombo — so
// nothing may key on which platform the body names.
check("   the Ticombo platform line changes nothing", dk?.source, "seatix");
// 5. and the alert renders, with the role ping intact.
const dkAlert = seatixAlertPayload(dk!, "1533762485767766058") as {
  content: string; embeds: { title: string; fields: { name: string; value: string }[] }[];
};
check("5. the alert pings the role", dkAlert.content, "<@&1533762485767766058>");
check("   titled with the event", dkAlert.embeds[0].title,
  "💰 Sold — Nations League - Denmark vs Portugal");
check("   payout on the alert",
  dkAlert.embeds[0].fields.find((f) => f.name === "Payout")?.value, "500.00 EUR");

console.log("\ncurrency is read, never assumed");
// Every money regex in every parser used to have € baked in. A Seatix sale in
// dollars matched nothing and was filed as an unreadable stub; viagogo would
// have done the same the first time something sold in pounds.
const inGBP = VIAGOGO_SALE.replace(/€3,691\.80/, "£3,691.80");
const gbp = parseViagogo(asEmail(inGBP));
check("a pound sale still parses", gbp?.sellPrice, 3691.8);
check("and says GBP", gbp?.currency, "GBP");
const inUSD = VIAGOGO_SALE_V3.replace(/€123\.06/, "$123.06");
const usd = parseViagogo(asEmail(inUSD, VIAGOGO_SALE_V3_SUBJECT));
check("a dollar sale still parses", usd?.sellPrice, 123.06);
check("and says USD", usd?.currency, "USD");
check("the euro original is unchanged", parseViagogo(asEmail(VIAGOGO_SALE))?.currency, "EUR");

console.log("\nparseViagogoPayment()");
const payEmail = asEmail(VIAGOGO_PAYMENT, VIAGOGO_PAYMENT_SUBJECT);
check("recognised as payment", isViagogoPayment(payEmail), true);
const pay = parseViagogoPayment(payEmail);
check("reference", pay?.reference, "66726239");
check("paidOn", pay?.paidOn, "2026-07-17");
check("total", pay?.total, 4164.7);
check("item count", pay?.items.length, 3);
check("item[0] orderId", pay?.items[0].orderId, "643845545");
check("item[0] event", pay?.items[0].eventName, "Bad Bunny");
check("item[0] amount", pay?.items[0].amount, 472.9);
check("item[0] qty", pay?.items[0].qty, 2);
check("item[1] orderId", pay?.items[1].orderId, "648353121");
check("item[1] event", pay?.items[1].eventName, "Norway vs England - World Cup - Quarter-Finals (Match 99)");
check("item[1] amount", pay?.items[1].amount, 2004.12);
check("item[2] amount", pay?.items[2].amount, 1687.68);
check("a sale email is NOT a payment", isViagogoPayment(asEmail(VIAGOGO_SALE)), false);

console.log("\nparseLa28Order() — table layout (label and value on separate lines)");
const la = parseLa28Order({ subject: LA28_CRICKET_SUBJECT, body: LA28_CRICKET });
check("recognised", la !== null, true);
check("orderRef", la?.orderRef, "391532671");
check("event", la?.event, "CKT27 Cricket Men's Bronze Medal");
check("qty (8, not 16 — the service fee repeats the count)", la?.qty, 8);
check("total (order total, not the 320.00 subtotal)", la?.total, 396.88);
check("currency", la?.currency, "USD");
check("eventDate (MM.DD.YYYY → ISO)", la?.eventDate, "2028-07-28");
check("venue", la?.venue, "Fairgrounds Cricket Stadium, 1101 W McKinley Ave, POMONA, CA 91768");
check("items", la?.items, 1);

console.log("\nparseLa28Order() — different sport / price / qty, inline layout");
const lb = parseLa28Order({ subject: LA28_ATHLETICS_SUBJECT, body: LA28_ATHLETICS });
check("recognised", lb !== null, true);
check("orderRef", lb?.orderRef, "402118934");
check("event", lb?.event, "ATH14 Athletics Women's 100m Final");
check("qty", lb?.qty, 2);
check("total (thousands separator)", lb?.total, 1240.5);
check("eventDate", lb?.eventDate, "2028-08-05");
check("venue", lb?.venue, "Los Angeles Memorial Coliseum, 3911 S Figueroa St, LOS ANGELES, CA 90037");

console.log("\nparseLa28Order() — one order, two events, two categories");
const lc = parseLa28Order({ subject: LA28_MULTI_SUBJECT, body: LA28_MULTI });
check("both events", lc?.event, "SWM03 Swimming Men's 200m Butterfly Final + BSK09 Basketball Women's Quarterfinal");
check("items", lc?.items, 2);
check("qty summed across categories, fees excluded", lc?.qty, 6);
check("total", lc?.total, 2013);
check("eventDate is the first item's", lc?.eventDate, "2028-07-24");

console.log("\nparseLa28Order() — the production path: real HTML → htmlToText → parser");
const lh = parseLa28Order({
  subject: LA28_CRICKET_SUBJECT,
  body: pickExtractSource("", htmlToText(LA28_CRICKET_HTML)),
});
check("recognised", lh !== null, true);
check("orderRef", lh?.orderRef, "391532671");
check("event (not the duplicate in the img alt)", lh?.event, "CKT27 Cricket Men's Bronze Medal");
check("items (alt text must not count as a second event)", lh?.items, 1);
check("qty", lh?.qty, 8);
check("total", lh?.total, 396.88);
check("currency", lh?.currency, "USD");
check("eventDate", lh?.eventDate, "2028-07-28");
check("venue (rejoined across the <br>)", lh?.venue,
  "Fairgrounds Cricket Stadium, 1101 W McKinley Ave, POMONA, CA 91768");
// Both parts present is the normal MIME case; extraction must read one of them.
check("text+html both present → still 8 tickets, not 16", parseLa28Order({
  subject: LA28_CRICKET_SUBJECT,
  body: pickExtractSource(LA28_CRICKET, htmlToText(LA28_CRICKET_HTML)),
})?.qty, 8);

console.log("\nparseLa28Order() — guards");
check("order # survives an image-only body", parseLa28Order({
  subject: LA28_CRICKET_SUBJECT,
  body: "LA28 Order number: Order details Venue: TBC",
})?.orderRef, "391532671");
check("a viagogo sale is not an LA28 order", parseLa28Order({ subject: "", body: VIAGOGO_SALE }), null);
check("isLa28Order on a seatix mail → false", isLa28Order("", SEATIX_SALE), false);
// 07.09.2028 is ambiguous: Jul 9 2028 is a Sunday, Sep 7 2028 is a Thursday.
check("month-first when the weekday agrees", parseLa28Date("Sun, 07.09.2028, 09:00"), "2028-07-09");
check("weekday overrides month-first when it disagrees", parseLa28Date("Thu, 07.09.2028"), "2028-09-07");
check("no weekday → month-first (US sender)", parseLa28Date("07.09.2028"), "2028-07-09");
check("day > 12 needs no weekday", parseLa28Date("07.28.2028"), "2028-07-28");

console.log("\nA delivery confirmation is not a sale");
// It carries Sale Info + Payment Total + OrderID #, the exact fingerprint the
// 2026 sale format is recognised by, so it used to classify as a sale and try
// to insert the order again. external_id hid that — until a sale email was
// missed, and the delivery mail created the row instead, dated the day of
// delivery and carrying no seat detail to match a purchase by.
const delivered = asEmail(VIAGOGO_DELIVERED, VIAGOGO_DELIVERED_SUBJECT);
check("classified as a delivery", classify(delivered), "delivered");
check("and therefore skipped", processEmail(delivered).action, "skip");
// The guard must not swallow real sales that mention delivery in passing.
check("a genuine sale is still a sale", classify(asEmail(VIAGOGO_SALE)), "sale");
check("...and the V3 send-your-tickets format", classify(asEmail(VIAGOGO_SALE_V3, VIAGOGO_SALE_V3_SUBJECT)), "sale");
check("...and the V2 Sale Info format", classify(asEmail(VIAGOGO_SALE_V2, VIAGOGO_SALE_V2_SUBJECT)), "sale");
check("...and seatix", classify(asEmail(SEATIX_SALE)), "sale");

console.log("\nA 'deliver the tickets to your sale' reminder is not a sale");
// It repeats the whole Sale Info block, so on 3 Dec 2026 it was inserted as a
// new sale (order 660870669) and pinged Discord.
const reminder = asEmail(VIAGOGO_DELIVER_REMINDER, VIAGOGO_DELIVER_REMINDER_SUBJECT);
check("classified as a transfer reminder", classify(reminder), "transfer_pending");
check("and therefore skipped", processEmail(reminder).action, "skip");
check("the body alone is enough", classify(asEmail(VIAGOGO_DELIVER_REMINDER)), "transfer_pending");
check("the subject alone is enough", classify(asEmail("", VIAGOGO_DELIVER_REMINDER_SUBJECT)), "transfer_pending");
check("a real sale is still a sale (V2)", classify(asEmail(VIAGOGO_SALE_V2, VIAGOGO_SALE_V2_SUBJECT)), "sale");
check("a real sale is still a sale (V3)", classify(asEmail(VIAGOGO_SALE_V3, VIAGOGO_SALE_V3_SUBJECT)), "sale");

console.log("\nparseViagogo() — 'Your tickets have been sold' format (2026-12)");
const v4 = asEmail(VIAGOGO_SALE_V4, VIAGOGO_SALE_V4_SUBJECT);
check("classifies as sale (was unknown)", classify(v4), "sale");
check("processEmail inserts it", processEmail(v4).action, "insert");
const p4 = parseViagogo(v4);
check("order", p4?.orderRef, "661038227");
check("dedupe key", p4?.externalId, "viagogo:661038227");
check("event", p4?.eventName, "Calin & Viktor Sheen");
check("event date", p4?.eventDate, "2026-12-05");
check("section", p4?.section, "416");
check("row", p4?.seatRow, "9");
check("qty", p4?.qty, 2);
check("payout", p4?.sellPrice, 114.28);
check("currency", p4?.currency, "EUR");

console.log("\nCross-parser: neither parser may claim the other's email");
check("viagogo parser on seatix mail → null", parseViagogo(asEmail(SEATIX_SALE)), null);
check("seatix parser on viagogo mail → null", parseSeatix(asEmail(VIAGOGO_SALE)), null);

console.log(failed === 0 ? "\nAll checks passed.\n" : `\n${failed} check(s) FAILED.\n`);
process.exit(failed === 0 ? 0 : 1);
