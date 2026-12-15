"use client";

import { useMemo, useState } from "react";
import { useDash } from "../DashContext";
import { PAYOUT_DONE, readPayoutDetail, type PayoutLine } from "@/lib/payoutLog";
import type { CashEntry } from "@/lib/supabase";

// Review → Payouts: every payout mail, as money to check against the bank and
// tick off. The poller has already marked the sales they cover as paid; each
// line says what it found. Ticked ones drop to the bottom, greyed out.

const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (d: string) =>
  new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

const PAID_LABEL: Record<PayoutLine["paid"], string> = {
  marked: "marked paid",
  already: "was paid already",
  none: "not in the tracker",
};

export default function PayoutsTab() {
  const { payouts, payoutsError, tickPayout, loading } = useDash();
  const [showDone, setShowDone] = useState(false);

  const open = useMemo(() => payouts.filter((p) => p.category !== PAYOUT_DONE), [payouts]);
  const done = useMemo(() => payouts.filter((p) => p.category === PAYOUT_DONE), [payouts]);
  // Per currency: euros and dollars don't add up.
  const openSum = useMemo(() => {
    const by = new Map<string, number>();
    for (const p of open) by.set(p.currency, (by.get(p.currency) ?? 0) + Number(p.amount));
    return [...by];
  }, [open]);

  if (payoutsError) {
    return <div className="error-banner"><strong>Couldn’t load the payouts.</strong> {payoutsError}</div>;
  }
  if (loading) return <div className="empty">Loading…</div>;

  return (
    <>
      <div className="chart-notice" style={{ marginBottom: 12 }}>
        Every payout mail from Seatiks and viagogo lands here. The sales it covers are already marked
        {" "}<strong>Paid</strong>; check the money arrived, then tick it off.
        {open.length > 0 && (
          <> <strong>{open.length} to tick off</strong> · {openSum.map(([c, n]) => `+${money(n)} ${c}`).join(" · ")}</>
        )}
      </div>

      {payouts.length === 0 ? (
        <div className="empty">No payouts yet. They appear here as their mails arrive.</div>
      ) : (
        <>
          {open.length === 0 && <div className="empty">All payouts are ticked off.</div>}
          {open.length > 0 && <div className="todo-list">{open.map((p) => <Row key={p.id} p={p} onTick={tickPayout} />)}</div>}

          {done.length > 0 && (
            <div className="table-toolbar" style={{ marginTop: 16 }}>
              <label className="scan-check" style={{ margin: 0 }}>
                <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
                <span>Show ticked off ({done.length})</span>
              </label>
            </div>
          )}
          {showDone && done.length > 0 && (
            <div className="todo-list">{done.map((p) => <Row key={p.id} p={p} onTick={tickPayout} />)}</div>
          )}
        </>
      )}
    </>
  );
}

function Row({ p, onTick }: { p: CashEntry; onTick: (id: string, done: boolean) => void }) {
  const ticked = p.category === PAYOUT_DONE;
  const detail = readPayoutDetail(p.note);
  return (
    <div className={"todo-row payout-row" + (ticked ? " is-done" : "")}>
      <input type="checkbox" className="todo-check" checked={ticked}
             onChange={(e) => onTick(p.id, e.target.checked)}
             aria-label={(ticked ? "Untick " : "Tick off ") + p.description} />
      <div className="todo-body">
        <div className="payout-head">
          <span className="todo-text">{p.description}</span>
          <span className="payout-amount nums">+{money(Number(p.amount))} {p.currency}</span>
        </div>
        <div className="todo-meta">
          <span className="todo-due">{day(p.occurred_at)}</span>
          {detail?.platform && <span className="payout-platform">{detail.platform === "seatiks" ? "Seatiks" : "viagogo"}</span>}
        </div>
        {detail && detail.lines.length > 0 && (
          <ul className="payout-lines">
            {detail.lines.map((l, i) => (
              <li key={i}>
                <span className="payout-ev">{l.event ?? "—"}{l.qty ? ` ×${l.qty}` : ""}</span>
                <span className="nums">{money(l.amount)} {l.currency}</span>
                {l.code && <span className="payout-code">{l.code}</span>}
                <span className={"payout-paid is-" + l.paid}>{PAID_LABEL[l.paid]}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
