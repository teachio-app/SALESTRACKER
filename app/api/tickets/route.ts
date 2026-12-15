import { NextResponse } from "next/server";
import { supabaseAdmin, withEarly, reshare, saleTotals, shareOf, type SaleFill } from "@/lib/supabase";
import { soloIds, setSolo } from "@/lib/solo";

export const dynamic = "force-dynamic";

// Columns the client must never write: `profit` is a generated column (Postgres
// rejects any write with 428C9, failing the whole PATCH), and the timestamps /
// key are managed by the DB. The Edit modal sends the whole row back, so strip
// these before insert/update or every edit silently fails and reverts.
//
// `solo` isn't a column at all — it lives in alert_log (lib/solo.ts) — so it is
// stripped too and written separately.
const READONLY = ["profit", "id", "created_at", "updated_at", "solo"];
function clean<T extends Record<string, unknown>>(body: T): Partial<T> {
  const out = { ...body };
  for (const k of READONLY) delete out[k];
  return out;
}


export async function GET() {
  const db = supabaseAdmin();
  const { data, error } = await db
    .from("tickets")
    .select("*")
    .order("event_date", { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  // A failed read of the solo marks fails the whole load. Showing every
  // purchase as shared instead would split the next sale linked to a solo one.
  try {
    const solo = await soloIds();
    return NextResponse.json((data ?? []).map((t) => ({ ...t, solo: solo.has(t.id) })));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const db = supabaseAdmin();
  const body = await req.json();
  const { data, error } = await db.from("tickets").insert(clean(body)).select().single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (body.solo === true) {
    try { await setSolo([data.id], true); }
    catch (e) { return NextResponse.json({ error: "Saved, but not as solo: " + (e instanceof Error ? e.message : String(e)) }, { status: 500 }); }
  }
  return NextResponse.json({ ...data, solo: body.solo === true });
}

export async function PATCH(req: Request) {
  const db = supabaseAdmin();
  const { id, ids, early, solo, ...patch } = await req.json();

  // Early payout: a mark on each sale of the given rows (SaleFill.early). Every
  // row has its own sales list, so it's one write per row, made from the list
  // as it is now, so a sale the poller appended a moment ago is kept rather
  // than replaced by the browser's older copy. Rows with no sale are skipped:
  // there's nothing to mark.
  if (Array.isArray(ids) && typeof early === "boolean") {
    const { data: rows, error } = await db.from("tickets").select("id, sales").in("id", ids);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    let updated = 0;
    for (const r of rows ?? []) {
      if (!Array.isArray(r.sales) || r.sales.length === 0) continue;
      const { error: e } = await db.from("tickets").update({ sales: withEarly(r.sales, early) }).eq("id", r.id);
      if (e) return NextResponse.json({ error: e.message }, { status: 500 });
      updated++;
    }
    return NextResponse.json({ ok: true, updated });
  }

  // Bulk edit from the table's selection. One statement rather than one request
  // per row: twenty selected rows shouldn't mean twenty round trips, and a
  // half-finished loop would leave the table in a state nobody asked for.
  // Solo / shared for the table's selection: the mark, and every sale that
  // knows its whole amount re-split to match, from the list as it is now.
  if (Array.isArray(ids) && typeof solo === "boolean") {
    try { await setSolo(ids, solo); }
    catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 }); }
    const { data: rows, error } = await db.from("tickets").select("id, sales").in("id", ids);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    let updated = 0;
    for (const r of rows ?? []) {
      const fills = (Array.isArray(r.sales) ? r.sales : []) as SaleFill[];
      if (!fills.some((f) => f.gross != null)) continue;
      const next = reshare(fills, shareOf({ solo }));
      const { error: e } = await db.from("tickets").update({ sales: next, sell_price: saleTotals(next).amount }).eq("id", r.id);
      if (e) return NextResponse.json({ error: e.message }, { status: 500 });
      updated++;
    }
    return NextResponse.json({ ok: true, updated });
  }

  if (Array.isArray(ids)) {
    if (ids.length === 0) return NextResponse.json({ error: "no rows given" }, { status: 400 });
    const { data, error } = await db.from("tickets").update(clean(patch)).in("id", ids).select("id");
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, updated: data?.length ?? 0 });
  }

  const { data, error } = await db.from("tickets").update(clean(patch)).eq("id", id).select().single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  // The Edit modal has already re-split the sales it sends; this is the mark.
  if (typeof solo === "boolean") {
    try { await setSolo([id], solo); }
    catch (e) { return NextResponse.json({ error: "Saved, but the solo mark wasn't: " + (e instanceof Error ? e.message : String(e)) }, { status: 500 }); }
  }
  return NextResponse.json(data);
}

export async function DELETE(req: Request) {
  const db = supabaseAdmin();
  const { id, ids } = await req.json();

  if (Array.isArray(ids)) {
    if (ids.length === 0) return NextResponse.json({ error: "no rows given" }, { status: 400 });
    const { data, error } = await db.from("tickets").delete().in("id", ids).select("id");
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    await setSolo(ids, false).catch(() => {}); // a leftover mark names no row and does nothing
    return NextResponse.json({ ok: true, deleted: data?.length ?? 0 });
  }

  const { error } = await db.from("tickets").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  await setSolo([id], false).catch(() => {});
  return NextResponse.json({ ok: true });
}
