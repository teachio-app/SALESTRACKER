import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { PAYOUT_CATEGORIES, PAYOUT_DONE, PAYOUT_OPEN } from "@/lib/payoutLog";

export const dynamic = "force-dynamic";

// Review's Payouts tab: the payouts the poller recorded (see lib/payoutLog.ts),
// and ticking one off. They are rows of `entries` under a reserved category,
// which /api/entries leaves out.

export async function GET() {
  const { data, error } = await supabaseAdmin()
    .from("entries")
    .select("*")
    .in("category", [...PAYOUT_CATEGORIES])
    .order("occurred_at", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(300);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}

/** { id, done } — tick a payout off, or back on. Only payouts: never a real entry. */
export async function PATCH(req: Request) {
  const { id, done } = await req.json();
  if (!id || typeof done !== "boolean") return NextResponse.json({ error: "id and done are required" }, { status: 400 });
  const { data, error } = await supabaseAdmin()
    .from("entries")
    .update({ category: done ? PAYOUT_DONE : PAYOUT_OPEN })
    .eq("id", id)
    .in("category", [...PAYOUT_CATEGORIES])
    .select()
    .maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ error: "no such payout" }, { status: 404 });
  return NextResponse.json(data);
}
