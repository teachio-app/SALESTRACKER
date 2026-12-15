import { NextResponse } from "next/server";
import { eurRate } from "@/lib/fx";

export const dynamic = "force-dynamic";

// The ECB rate for the forms: "this GBP amount is X EUR". Server-side so the
// browser needn't reach a third-party site, and behind the dashboard login like
// every other /api route.
//
//   GET /api/fx?from=GBP&date=2026-12-14   →  { from, rate, date, source }
export async function GET(req: Request) {
  const u = new URL(req.url);
  try {
    return NextResponse.json(await eurRate(u.searchParams.get("from") ?? "", u.searchParams.get("date")));
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 });
  }
}
