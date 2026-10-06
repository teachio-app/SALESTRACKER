import type { RawEmail } from "./types";
import { htmlToText } from "../htmlText";

// ─────────────────────────────────────────────────────────────
// SEATIKS PAYOUT ("Your wallet has been credited") PARSER
//
// Seatiks' counterpart to viagogo's "You have just been paid": the payouts for
// one or more sales have landed in the wallet. No ticket row comes from it — it
// marks the sales it covers as paid and pings the payments channel.
//
// One table per currency, one row per sale, the event name above the sale code:
//
//     EUR balance
//     Sale | Event date | Qty | Payout
//     Nations League - Denmark vs Portugal
//     5865F799 | 01-Oct-26 | 4 | +800.00 EUR
//     Total EUR  +1,550.00 EUR
//
// The SALE CODE is the number from that sale's "Sale confirmation #5865F799"
// mail — the key that ties a payout back to the row it pays.
//
// The HTML part is read, cell by cell. The plain-text part glues the cells into
// "5865F79901-Oct-264+800.00 EUR", which only splits correctly while the code
// stays exactly eight characters; it is the fallback, not the source.
// ─────────────────────────────────────────────────────────────

export type SeatiksPayoutItem = {
  code: string;            // "5865F799" — the sale confirmation number
  eventName: string | null;
  eventDate: string | null; // ISO date
  qty: number | null;
  amount: number;
  currency: string;         // "EUR", "USD", …
};

export type SeatiksPayout = {
  creditedOn: string | null; // ISO date
  totals: { currency: string; amount: number }[];
  items: SeatiksPayoutItem[];
};

export function isSeatiksPayout(email: RawEmail): boolean {
  const from = `${email.from ?? ""}`;
  const hay = `${email.subject}\n${email.text || ""}\n${email.html || ""}`;
  return /seatiks|seatix/i.test(`${from}\n${hay}`) && /wallet has been credited|wallet credited/i.test(hay);
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "01-Oct-26" → "2026-10-01". Built from parts — Date() would shift the day by timezone. */
export function parseShortDate(raw: string): string | null {
  const m = raw.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{2}|\d{4})$/);
  if (!m) return null;
  const mi = MONTHS.indexOf(m[2].toLowerCase());
  if (mi < 0) return null;
  const y = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${y}-${String(mi + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
}

/** "+1,550.00 EUR" → { amount: 1550, currency: "EUR" }. */
function signedAmount(raw: string): { amount: number; currency: string } | null {
  const m = raw.replace(/ /g, " ").trim().match(/^\+?\s*([\d.,]+)\s*([A-Z]{3})$/);
  if (!m) return null;
  // The payout table always writes "1,550.00": comma thousands, dot decimal.
  const amount = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(amount) ? { amount, currency: m[2] } : null;
}

const CODE = /^[A-Z0-9]{6,12}$/;
const DATE_CELL = /^\d{1,2}-[A-Za-z]{3}-\d{2,4}$/;
const NOT_EVENT = /^(sale|event date|qty|payout|total\b|[A-Z]{3} balance)$/i;

/** Rows from the table cells, one cell per line (the HTML part, flattened). */
function itemsFromCells(lines: string[]): SeatiksPayoutItem[] {
  const out: SeatiksPayoutItem[] = [];
  for (let i = 0; i + 3 < lines.length; i++) {
    // code, date, qty, payout — four cells in a row, the event on the line above.
    const [code, date, qty, pay] = lines.slice(i, i + 4);
    if (!CODE.test(code) || !DATE_CELL.test(date) || !/^\d{1,3}$/.test(qty)) continue;
    const money = signedAmount(pay);
    if (!money) continue;
    const prev = lines[i - 1] ?? "";
    out.push({
      code,
      eventName: prev && !NOT_EVENT.test(prev) && !signedAmount(prev) ? prev : null,
      eventDate: parseShortDate(date),
      qty: Number(qty),
      amount: money.amount,
      currency: money.currency,
    });
    i += 3;
  }
  return out;
}

/** Rows from the plain-text part, where the cells arrive glued together. */
function itemsFromGluedText(lines: string[]): SeatiksPayoutItem[] {
  const out: SeatiksPayoutItem[] = [];
  const ROW = /^([A-Z0-9]{8})(\d{1,2}-[A-Za-z]{3}-\d{2})(\d{1,3})\+\s*([\d.,]+)\s*([A-Z]{3})$/;
  lines.forEach((line, i) => {
    const m = line.match(ROW);
    if (!m) return;
    const prev = lines[i - 1] ?? "";
    out.push({
      code: m[1],
      eventName: prev && !/^SaleEvent dateQtyPayout$/i.test(prev) && !NOT_EVENT.test(prev) ? prev : null,
      eventDate: parseShortDate(m[2]),
      qty: Number(m[3]),
      amount: Number(m[4].replace(/,/g, "")),
      currency: m[5],
    });
  });
  return out;
}

export function parseSeatiksPayout(email: RawEmail): SeatiksPayout | null {
  if (!isSeatiksPayout(email)) return null;

  const fromHtml = email.html ? htmlToText(email.html).split("\n").map((l) => l.trim()).filter(Boolean) : [];
  const fromText = (email.text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let items = itemsFromCells(fromHtml);
  if (!items.length) items = itemsFromCells(fromText);
  if (!items.length) items = itemsFromGluedText(fromText);
  if (!items.length) return null;

  const body = fromHtml.length ? fromHtml.join("\n") : fromText.join("\n");

  // "Total EUR" then "+1,550.00 EUR" (two cells), or "Total EUR+1,550.00 EUR".
  const totals: { currency: string; amount: number }[] = [];
  for (const m of body.matchAll(/Total ([A-Z]{3})\s*\n?\s*(\+?\s*[\d.,]+\s*[A-Z]{3})/g)) {
    const money = signedAmount(m[2]);
    if (money && money.currency === m[1]) totals.push(money);
  }
  // No totals line read: add the rows up per currency rather than show nothing.
  if (!totals.length) {
    const by = new Map<string, number>();
    for (const it of items) by.set(it.currency, (by.get(it.currency) ?? 0) + it.amount);
    for (const [currency, amount] of by) totals.push({ currency, amount: Math.round(amount * 100) / 100 });
  }

  // "We credited your wallet on Tuesday 6 October 2026."
  const dm = body.match(/credited your wallet on\s+(?:[A-Za-z]+,?\s+)?(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/i);
  const mi = dm ? MONTHS.indexOf(dm[2].slice(0, 3).toLowerCase()) : -1;
  const creditedOn = dm && mi >= 0 ? `${dm[3]}-${String(mi + 1).padStart(2, "0")}-${dm[1].padStart(2, "0")}` : null;

  return { creditedOn, totals, items };
}
