"use client";

import { useState } from "react";
import { type Ticket, saleTotals, isBulk, saleFill, shareOf, CURRENCIES } from "@/lib/supabase";
import { BASE_CURRENCY, round2, toBase } from "@/lib/fx";
import { useEurRate, FxNote } from "./useEurRate";

// Quick "record a sale" — APPENDS a fill to the batch's sales, so selling part
// of a batch now and the rest later (at a different price) just adds another
// entry. Full editing of the list lives in the Edit modal.
//
// The amount typed is the WHOLE sale, as the platform paid it, in whatever
// currency it paid in. What counts is shown underneath: converted to EUR at the
// ECB rate, and halved on a purchase shared with the partner (see shareOf()).

function toNum(s: string): number {
  const n = parseFloat(s.replace(",", "."));
  return isNaN(n) ? 0 : n;
}

export default function SellModal({
  ticket, onSave, onClose,
}: {
  ticket: Ticket;
  onSave: (t: Partial<Ticket>) => void;
  onClose: () => void;
}) {
  const already = saleTotals(ticket.sales);
  // A bulk buy has no count to run out of: any number of sales, one at a time.
  const bulk = isBulk(ticket);
  const remaining = bulk ? 0 : Math.max(0, ticket.qty_total - already.qty);
  const [amountText, setAmountText] = useState("");
  const [qty, setQty] = useState(bulk ? 1 : remaining || ticket.qty_total);
  const [currency, setCurrency] = useState<string>(BASE_CURRENCY);
  const today = new Date().toISOString().slice(0, 10);
  const fx = useEurRate(currency, today);

  const amount = toNum(amountText);
  const foreign = currency !== BASE_CURRENCY;
  const gross = foreign ? (fx.rate ? toBase(amount, fx.rate.rate) : 0) : amount;
  const share = shareOf(ticket);
  const mine = round2(gross * share);
  const ready = amount > 0 && qty >= 1 && (!foreign || !!fx.rate);

  function save() {
    if (!ready) return;
    const fills = [
      ...(ticket.sales ?? []),
      saleFill({ qty, amount, currency, at: today, source: "manual" }, share, foreign ? fx.rate : null),
    ];
    const t = saleTotals(fills);
    onSave({
      id: ticket.id,
      sales: fills,
      sell_price: t.amount,
      qty_sold: bulk ? t.qty : Math.min(ticket.qty_total, t.qty),
      status: "sold",
    });
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal modal-sm" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <h2>Record a sale</h2>
          <button className="modal-x" onClick={onClose} aria-label="Close">×</button>
        </header>

        <div className="modal-body">
          <p className="modal-lede">
            {ticket.event_name}
            {already.qty > 0 && (
              <> · <span className="unknown">
                {bulk ? `${already.qty} sold so far` : `${already.qty}/${ticket.qty_total} already sold`}
              </span></>
            )}
          </p>

          <div className="grid-3">
            <label className="field">
              <span className="field-label">Qty this sale</span>
              <input type="number" min={1} max={bulk ? undefined : remaining || ticket.qty_total} value={qty}
                     onChange={(e) => setQty(Math.max(1, +e.target.value))} />
            </label>
            <label className="field">
              <span className="field-label">Sale amount (whole) <i className="req">*</i></span>
              <input inputMode="decimal" autoFocus value={amountText}
                     onChange={(e) => setAmountText(e.target.value)} placeholder="480.00" />
            </label>
            <label className="field">
              <span className="field-label">Paid in</span>
              <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
                {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}
              </select>
            </label>
          </div>

          <FxNote amount={amount} currency={currency} fx={fx} />
          <div className={"split-note" + (ticket.solo ? " is-solo" : "")}>
            {ticket.solo
              ? <>Solo purchase — counts in full{gross > 0 && <>: <strong>{mine.toFixed(2)} EUR</strong></>}</>
              : <>Shared 50/50 — your half{gross > 0 && <>: <strong>{mine.toFixed(2)} EUR</strong> of {gross.toFixed(2)}</>}</>}
            {gross > 0 && qty > 1 && <span className="split-per"> · {(gross / qty).toFixed(2)} per ticket</span>}
          </div>

          <div className="sell-preview">
            {bulk ? (
              <BulkPreview ticket={ticket} soldQty={already.qty + qty} sales={already.amount + mine} />
            ) : remaining > 0 && qty >= remaining
              ? <span>This completes the batch ({ticket.qty_total}/{ticket.qty_total}).</span>
              : <span>After this: <strong>{Math.min(ticket.qty_total, already.qty + qty)}/{ticket.qty_total}</strong> sold.</span>}
          </div>
        </div>

        <footer className="modal-foot">
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={!ready} onClick={save}>Add sale</button>
        </footer>
      </div>
    </div>
  );
}

/** Where a bulk buy stands after this sale: how much of the cost is back. */
function BulkPreview({ ticket, soldQty, sales }: { ticket: Ticket; soldQty: number; sales: number }) {
  const cost = ticket.buy_price;
  const f = (n: number) => Math.round(n).toLocaleString("en-US");
  if (cost <= 0) return <span>After this: <strong>{soldQty}</strong> sold · {f(sales)} {ticket.currency}</span>;
  const over = sales - cost;
  return (
    <span>
      After this: <strong>{soldQty}</strong> sold · {f(sales)} of the {f(cost)} paid
      {over >= 0
        ? <> — cost covered, <strong>+{f(over)}</strong> profit so far</>
        : <> — {Math.round((sales / cost) * 100)}% of the cost back</>}
    </span>
  );
}
