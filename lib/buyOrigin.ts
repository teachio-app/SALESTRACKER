import { supabaseAdmin, type FillOrigin } from "./supabase";

// ─────────────────────────────────────────────────────────────
// What a purchase cost in the currency it was paid in.
//
// buy_price is always EUR — every total, chart and profit adds it up as it
// is. A purchase paid in GBP is converted on save (see PurchaseModal), and the
// pounds are kept here so the table can show "300.00 GBP" with the euros next
// to it, and the Edit modal can reopen it in pounds.
//
// Not a column, for the same reason as Solo (lib/solo.ts): a column means SQL
// in Supabase by hand. alert_log is a (channel, key) set, so the key carries
// the value:  "<ticket id>|<currency>|<amount>|<rate>|<rate date>".
// Nothing prunes this channel — see the note in supabase/schema.sql.
//
// Server-only: it uses the service-role client.
// ─────────────────────────────────────────────────────────────

export const BUY_FX_CHANNEL = "buy-fx";

export function buyOriginKey(id: string, o: FillOrigin): string {
  return [id, o.currency, o.amount, o.rate, o.date ?? ""].join("|");
}

/** The key back into an id and an origin; null for anything malformed. */
export function parseBuyOriginKey(key: string): { id: string; origin: FillOrigin } | null {
  const [id, currency, amount, rate, date] = key.split("|");
  const a = Number(amount), r = Number(rate);
  if (!id || !/^[A-Z]{3}$/.test(currency ?? "") || !(a >= 0) || !(r > 0)) return null;
  return { id, origin: { amount: a, currency, rate: r, ...(date ? { date } : {}) } };
}

/** Every purchase's origin, by ticket id. Throws on a failed read. */
export async function buyOrigins(): Promise<Map<string, FillOrigin>> {
  const { data, error } = await supabaseAdmin().from("alert_log").select("key").eq("channel", BUY_FX_CHANNEL);
  if (error) throw new Error(`purchase currencies read failed: ${error.message}`);
  const out = new Map<string, FillOrigin>();
  for (const r of data ?? []) {
    const p = parseBuyOriginKey(r.key as string);
    if (p) out.set(p.id, p.origin);
  }
  return out;
}

/** Replace a purchase's origin; null clears it (paid in EUR). */
export async function setBuyOrigin(ids: string[], origin: FillOrigin | null): Promise<void> {
  if (ids.length === 0) return;
  const db = supabaseAdmin();
  for (const id of ids) {
    // `like` treats _ and % as wildcards; a uuid has neither.
    const { error } = await db.from("alert_log").delete().eq("channel", BUY_FX_CHANNEL).like("key", `${id}|%`);
    if (error) throw new Error(`purchase currency clear failed: ${error.message}`);
  }
  if (!origin) return;
  const { error } = await db.from("alert_log").insert(ids.map((id) => ({ channel: BUY_FX_CHANNEL, key: buyOriginKey(id, origin) })));
  if (error) throw new Error(`purchase currency save failed: ${error.message}`);
}
