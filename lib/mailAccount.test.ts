// Run: npx tsx lib/mailAccount.test.ts
// Which mailbox a reader ends up on. Getting this wrong is silent in the worst
// way: the poller logs in somewhere, finds no sales, and answers 200.

import { salesAccount, catchAllAccount, stateKeyFor } from "./mailAccount";

let failed = 0;
function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) console.log(`        expected ${JSON.stringify(expected)}\n        actual   ${JSON.stringify(actual)}`);
}
function throws(label: string, fn: () => unknown, pattern: RegExp) {
  let msg = "";
  try { fn(); } catch (e) { msg = e instanceof Error ? e.message : String(e); }
  const ok = pattern.test(msg);
  if (!ok) failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}`);
  if (!ok) console.log(`        expected an error matching ${pattern}\n        actual   ${JSON.stringify(msg)}`);
}

const ZOHO = {
  IMAP_HOST: "imappro.zoho.eu", IMAP_PORT: "993",
  IMAP_USER: "owner@example.com", IMAP_PASSWORD: "zoho-app-password",
};
const GMAIL = { SALES_IMAP_USER: "Sales.Box@gmail.com", SALES_IMAP_PASSWORD: "abcd efgh ijkl mnop" };

console.log("\nsalesAccount() — before the switch");
check("no SALES_IMAP_* → the catch-all, as it always was", salesAccount(ZOHO), {
  account: { host: "imappro.zoho.eu", port: 993, user: "owner@example.com", pass: "zoho-app-password" },
  source: "IMAP",
});
check("blank SALES_IMAP_* counts as unset", salesAccount({ ...ZOHO, SALES_IMAP_USER: "  ", SALES_IMAP_PASSWORD: "" }).source, "IMAP");
check("Zoho host is still the default", salesAccount({ IMAP_USER: "a@b.c", IMAP_PASSWORD: "x" }).account.host, "imappro.zoho.eu");

console.log("\nsalesAccount() — after the switch");
check("SALES_IMAP_* wins over IMAP_*", salesAccount({ ...ZOHO, ...GMAIL }), {
  account: { host: "imap.gmail.com", port: 993, user: "Sales.Box@gmail.com", pass: "abcd efgh ijkl mnop" },
  source: "SALES_IMAP",
});
check("host and port can be overridden", salesAccount({ ...GMAIL, SALES_IMAP_HOST: "imap.example.org", SALES_IMAP_PORT: "1993" }).account,
  { host: "imap.example.org", port: 1993, user: "Sales.Box@gmail.com", pass: "abcd efgh ijkl mnop" });
check("stray whitespace around a pasted value is dropped",
  salesAccount({ SALES_IMAP_USER: " sales@gmail.com \r", SALES_IMAP_PASSWORD: " abcd efgh ijkl mnop " }).account,
  { host: "imap.gmail.com", port: 993, user: "sales@gmail.com", pass: "abcd efgh ijkl mnop" });

console.log("\nhalf a configuration fails loudly instead of reading the old mailbox");
throws("user without a password", () => salesAccount({ ...ZOHO, SALES_IMAP_USER: "sales@gmail.com" }), /SALES_IMAP_PASSWORD is not set/);
throws("password without a user", () => salesAccount({ ...ZOHO, SALES_IMAP_PASSWORD: "abcd efgh ijkl mnop" }), /SALES_IMAP_USER is not set/);

console.log("\ncatchAllAccount() — the scanner's mailbox never follows the switch");
check("ignores SALES_IMAP_*", catchAllAccount({ ...ZOHO, ...GMAIL }),
  { host: "imappro.zoho.eu", port: 993, user: "owner@example.com", pass: "zoho-app-password" });

console.log("\nstateKeyFor()");
const before = salesAccount(ZOHO);
const after = salesAccount({ ...ZOHO, ...GMAIL });
check("catch-all keeps the poller's original row", stateKeyFor("INBOX", before), "INBOX");
check("catch-all keeps the alerter's original row", stateKeyFor("INBOX@seatix-alert", before), "INBOX@seatix-alert");
check("sales mailbox gets its own poller row", stateKeyFor("INBOX", after), "INBOX#sales.box@gmail.com");
check("sales mailbox gets its own alerter row", stateKeyFor("INBOX@seatix-alert", after), "INBOX@seatix-alert#sales.box@gmail.com");
check("the two readers never share a row", stateKeyFor("INBOX", after) !== stateKeyFor("INBOX@seatix-alert", after), true);
check("a different sales account is a different row",
  stateKeyFor("INBOX", salesAccount({ SALES_IMAP_USER: "other@gmail.com", SALES_IMAP_PASSWORD: "x" })), "INBOX#other@gmail.com");

console.log(failed === 0 ? "\nAll checks passed.\n" : `\n${failed} check(s) FAILED.\n`);
process.exit(failed === 0 ? 0 : 1);
