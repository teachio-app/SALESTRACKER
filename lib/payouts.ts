// ─────────────────────────────────────────────────────────────
// Which rows a Seatiks payout pays.
//
// A payout lists sale codes ("5865F799") with event, quantity and amount. A
// sale is found, in order of trust:
//
//   1. BY CODE on the row — rows record the code as order_ref, read from the
//      sale confirmation's subject;
//   2. BY CODE on a fill — a sale linked onto a purchase row is a fill on it,
//      and the fill keeps its own code;
//   3. BY AMOUNT — same event, same quantity, same payout to the cent, not yet
//      paid. Sales recorded before codes were kept have nothing else to match
//      on. Identical sales are interchangeable for this (two "2 tix · €540" rows
//      for the same match pay the same), so with several, the oldest is taken.
//
// A row is paid when every sale on it is: a purchase that sold in two fills is
// not "paid" because one of them landed.
//
// Pure — the caller reads the rows and writes the result — so it's testable
// against real payouts without a database.
// ─────────────────────────────────────────────────────────────

import type { SeatiksPayoutItem } from "./parsers/seatiksPayout";
import { platformAmount, type SaleFill } from "./supabase";

export type PayoutRow = {
  id: string;
  event_name: string;
  source: string | null;
  order_ref: string | null;
  qty_sold: number;
  sell_price: number;
  currency: string;
  paid_out: boolean;
  sold_at: string | null;
  sales: SaleFill[] | null;
};

export type PayoutMatch = { item: SeatiksPayoutItem; rowId: string; how: "code" | "fill code" | "amount"; alreadyPaid: boolean };
export type PayoutPlan = {
  updates: { id: string; paid_out: boolean; sales: SaleFill[] }[];
  matches: PayoutMatch[];
  unmatched: SeatiksPayoutItem[];
};

const norm = (s: string | null | undefined) =>
  (s ?? "").toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/[^a-z0-9]+/g, " ").trim();
const sameEvent = (a: string | null, b: string) => {
  const x = norm(a);
  const y = norm(b);
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
};
const cents = (n: number) => Math.round(n * 100);

// A payout quotes what the platform paid, in its own currency. Our fills hold
// our HALF of a shared sale, converted to EUR — so the comparison is made
// against the whole amount as the platform paid it (see platformAmount()).
const fillCurrency = (f: SaleFill | undefined, rowCurrency: string) => f?.orig?.currency ?? rowCurrency;
const samePay = (f: SaleFill, item: { qty: number | null; amount: number }) =>
  f.qty === item.qty && cents(platformAmount(f)) === cents(item.amount);

export function planSeatiksPayout(items: SeatiksPayoutItem[], rows: PayoutRow[]): PayoutPlan {
  // Working copies, so a row matched by two items sees the first one's change.
  const work = new Map(rows.map((r) => [r.id, { ...r, sales: (r.sales ?? []).map((f) => ({ ...f })) }]));
  const touched = new Set<string>();
  const matches: PayoutMatch[] = [];
  const unmatched: SeatiksPayoutItem[] = [];
  const code = (s: string | null | undefined) => (s ?? "").toUpperCase();

  const settle = (r: PayoutRow & { sales: SaleFill[] }) => {
    r.paid_out = r.sales.length > 1 ? r.sales.every((f) => f.paid) : true;
  };

  for (const item of items) {
    const c = code(item.code);
    let hit: { row: PayoutRow & { sales: SaleFill[] }; how: PayoutMatch["how"]; alreadyPaid: boolean } | null = null;

    // 1 + 2: by code.
    for (const r of work.values()) {
      const fill = r.sales.find((f) => code(f.ref) === c);
      if (fill) {
        hit = { row: r, how: "fill code", alreadyPaid: !!fill.paid || (r.sales.length <= 1 && r.paid_out) };
        if (!hit.alreadyPaid) fill.paid = true;
        break;
      }
      if (code(r.order_ref) === c) {
        hit = { row: r, how: "code", alreadyPaid: r.paid_out };
        if (!r.paid_out) {
          // On a row of several sales, the code names one of them: mark the one
          // with this quantity and amount; failing that, trust the code and pay
          // the row.
          const fill = r.sales.length > 1
            ? r.sales.find((f) => !f.paid && samePay(f, item))
            : r.sales[0];
          if (fill) fill.paid = true;
          else if (r.sales.length > 1) r.sales.forEach((f) => { f.paid = true; });
        }
        break;
      }
    }

    // 3: by amount, among unpaid Seatix sales of the same event.
    if (!hit) {
      const candidates: { row: PayoutRow & { sales: SaleFill[] }; fill: SaleFill | null; at: string }[] = [];
      for (const r of work.values()) {
        if ((r.source ?? "") !== "seatix" || !sameEvent(r.event_name, item.eventName ?? "")) continue;
        if (r.sales.length > 1) {
          for (const f of r.sales) {
            if (!f.paid && !f.ref && fillCurrency(f, r.currency) === item.currency && samePay(f, item)) candidates.push({ row: r, fill: f, at: f.at ?? r.sold_at ?? "" });
          }
        } else if (
          !r.paid_out && !r.order_ref && r.qty_sold === item.qty &&
          fillCurrency(r.sales[0], r.currency) === item.currency &&
          cents(r.sales[0] ? platformAmount(r.sales[0]) : r.sell_price) === cents(item.amount)
        ) {
          candidates.push({ row: r, fill: r.sales[0] ?? null, at: r.sold_at ?? "" });
        }
      }
      candidates.sort((a, b) => a.at.localeCompare(b.at));
      const pick = candidates[0];
      if (pick) {
        if (pick.fill) pick.fill.paid = true;
        hit = { row: pick.row, how: "amount", alreadyPaid: false };
      }
    }

    if (!hit) { unmatched.push(item); continue; }
    if (!hit.alreadyPaid) {
      settle(hit.row);
      touched.add(hit.row.id);
    }
    matches.push({ item, rowId: hit.row.id, how: hit.how, alreadyPaid: hit.alreadyPaid });
  }

  return {
    updates: [...touched].map((id) => {
      const r = work.get(id)!;
      return { id, paid_out: r.paid_out, sales: r.sales };
    }),
    matches,
    unmatched,
  };
}
