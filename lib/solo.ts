import { supabaseAdmin } from "./supabase";

// ─────────────────────────────────────────────────────────────
// Which purchases are SOLO — ours alone, not split with the partner.
//
// Shared is the default and needs no record; a solo purchase is the exception
// and is remembered here. It isn't a column on `tickets` because adding one
// means running SQL in Supabase by hand, which the owner doesn't want to do.
// alert_log is already a (channel, key) set with a primary key, so a solo
// purchase is the row ("solo", <ticket id>). Nothing prunes that channel — see
// the note in supabase/schema.sql.
//
// Server-only: it uses the service-role client.
// ─────────────────────────────────────────────────────────────

export const SOLO_CHANNEL = "solo";

/** Ids of the solo purchases, optionally only among `ids`. Throws on a failed read — never "none are solo". */
export async function soloIds(ids?: string[]): Promise<Set<string>> {
  let q = supabaseAdmin().from("alert_log").select("key").eq("channel", SOLO_CHANNEL);
  if (ids) {
    if (ids.length === 0) return new Set();
    q = q.in("key", ids);
  }
  const { data, error } = await q;
  if (error) throw new Error(`solo marks read failed: ${error.message}`);
  return new Set((data ?? []).map((r) => r.key as string));
}

/** Mark purchases solo, or shared again (the default). */
export async function setSolo(ids: string[], on: boolean): Promise<void> {
  if (ids.length === 0) return;
  const db = supabaseAdmin();
  const { error } = on
    ? await db.from("alert_log").upsert(ids.map((key) => ({ channel: SOLO_CHANNEL, key })), {
        onConflict: "channel,key", ignoreDuplicates: true,
      })
    : await db.from("alert_log").delete().eq("channel", SOLO_CHANNEL).in("key", ids);
  if (error) throw new Error(`solo mark ${on ? "set" : "clear"} failed: ${error.message}`);
}
