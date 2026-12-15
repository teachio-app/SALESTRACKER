// ─────────────────────────────────────────────────────────────
// Exchange rates — everything the tracker adds up is in EUR.
//
// Purchases are typed in EUR and every total, chart and profit adds the stored
// numbers together as they are. A GBP or USD sale stored as-is would therefore
// be counted as if it were euros: 400 GBP read as 400 EUR. So money in another
// currency is converted when it is recorded, at the European Central Bank's
// reference rate for that day, and the original amount is kept next to it.
//
// The rate comes from Frankfurter (ECB data by date, no key), with the ECB's
// own daily file as the fallback for today's rate. Nothing about the user is
// sent: a currency code and a date.
//
// Pure parsing is kept apart from the fetching so the tests need no network.
// ─────────────────────────────────────────────────────────────

export const BASE_CURRENCY = "EUR";

/** EUR for one unit of a currency, on the ECB working day it was published. */
export type FxRate = { from: string; rate: number; date: string; source: "frankfurter" | "ecb" | "same" };

export const round2 = (n: number) => Math.round(n * 100) / 100;

/** Amount in a currency → EUR. */
export function toBase(amount: number, rate: number): number {
  return round2(amount * rate);
}

const CODE = /^[A-Z]{3}$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The day a rate is asked for: never in the future, since the ECB has nothing there yet. */
export function rateDay(date: string | null | undefined, today = new Date().toISOString().slice(0, 10)): string {
  const d = (date ?? "").slice(0, 10);
  return ISO_DAY.test(d) && d <= today ? d : today;
}

/** Frankfurter's answer: {"base":"GBP","date":"2026-12-14","rates":{"EUR":1.1971}}. */
export function parseFrankfurter(json: unknown, from: string): FxRate | null {
  const j = json as { base?: string; date?: string; rates?: Record<string, number> } | null;
  const rate = j?.rates?.[BASE_CURRENCY];
  if (!j || j.base !== from || typeof rate !== "number" || !(rate > 0) || !ISO_DAY.test(j.date ?? "")) return null;
  return { from, rate, date: j.date!, source: "frankfurter" };
}

/**
 * The ECB's daily file quotes the other way round — units of a currency per
 * EUR (<Cube currency='GBP' rate='0.83538'/>) — so the rate is its inverse.
 */
export function parseEcbXml(xml: string, from: string): FxRate | null {
  const day = xml.match(/time=['"](\d{4}-\d{2}-\d{2})['"]/)?.[1];
  const m = xml.match(new RegExp(`currency=['"]${from}['"]\\s+rate=['"]([\\d.]+)['"]`));
  const perEur = m ? Number(m[1]) : NaN;
  if (!day || !(perEur > 0)) return null;
  return { from, rate: Math.round((1 / perEur) * 1e6) / 1e6, date: day, source: "ecb" };
}

// One lookup per currency and day per server instance: a poller run that meets
// five GBP sales asks once.
const cache = new Map<string, FxRate>();

/**
 * EUR per one `from` on `date` (the latest published day on or before it).
 * Throws when no source answers. Callers must not guess a rate: the sale poller
 * holds the mail and tries again next run, the forms say they couldn't convert.
 */
export async function eurRate(from: string, date?: string | null): Promise<FxRate> {
  const code = (from ?? "").trim().toUpperCase();
  const day = rateDay(date);
  if (code === BASE_CURRENCY) return { from: code, rate: 1, date: day, source: "same" };
  if (!CODE.test(code)) throw new Error(`Unknown currency "${from}"`);

  const key = `${code}|${day}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const errors: string[] = [];
  try {
    const res = await fetch(`https://api.frankfurter.dev/v1/${day}?base=${code}&symbols=${BASE_CURRENCY}`, {
      cache: "no-store", signal: AbortSignal.timeout(6000),
    });
    const r = res.ok ? parseFrankfurter(await res.json(), code) : null;
    if (r) { cache.set(key, r); return r; }
    errors.push(`frankfurter HTTP ${res.status}`);
  } catch (e) {
    errors.push(`frankfurter: ${e instanceof Error ? e.message : String(e)}`);
  }

  // The ECB file only has the latest day, so it can stand in only for a date
  // within the last few days (a weekend or a holiday between them).
  try {
    const res = await fetch("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml", {
      cache: "no-store", signal: AbortSignal.timeout(6000),
    });
    const r = res.ok ? parseEcbXml(await res.text(), code) : null;
    if (r && daysBetween(r.date, day) <= 4) { cache.set(key, r); return r; }
    errors.push(r ? `ecb has ${r.date} only` : `ecb HTTP ${res.status}`);
  } catch (e) {
    errors.push(`ecb: ${e instanceof Error ? e.message : String(e)}`);
  }

  throw new Error(`No ${code}→EUR rate for ${day} (${errors.join("; ")})`);
}

function daysBetween(a: string, b: string): number {
  return Math.abs(new Date(a + "T00:00:00Z").getTime() - new Date(b + "T00:00:00Z").getTime()) / 864e5;
}
