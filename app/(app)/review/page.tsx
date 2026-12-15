"use client";

import { useMemo, useState } from "react";
import { useDash } from "../DashContext";
import TicketsTable from "../TicketsTable";
import PayoutsTab from "./PayoutsTab";
import { PAYOUT_DONE } from "@/lib/payoutLog";

// Review, in two tabs:
//   Sales    — every sale from email. None is linked to a purchase by itself:
//              drag it onto its purchase on All Events, or use Link.
//   Payouts  — every payout mail, to check against the bank and tick off.
export default function ReviewPage() {
  const { tickets, payouts, loading, error } = useDash();
  const [tab, setTab] = useState<"sales" | "payouts">("sales");
  const rows = useMemo(() => tickets.filter((t) => t.needs_review), [tickets]);
  const openPayouts = payouts.filter((p) => p.category !== PAYOUT_DONE).length;

  return (
    <>
      <div className="toolbar">
        <h1>Review</h1>
        <div className="period-tabs review-tabs" role="tablist">
          <button role="tab" aria-selected={tab === "sales"}
                  className={"period-tab" + (tab === "sales" ? " is-active" : "")} onClick={() => setTab("sales")}>
            Sales{rows.length > 0 && <span className="tab-count">{rows.length}</span>}
          </button>
          <button role="tab" aria-selected={tab === "payouts"}
                  className={"period-tab" + (tab === "payouts" ? " is-active" : "")} onClick={() => setTab("payouts")}>
            Payouts{openPayouts > 0 && <span className="tab-count">{openPayouts}</span>}
          </button>
        </div>
      </div>

      {tab === "payouts" ? <PayoutsTab /> : (
        <>
          {error && (
            <div className="error-banner">
              <strong>Couldn’t load your rows.</strong> {error}
            </div>
          )}

          {loading ? (
            <div className="empty">Loading…</div>
          ) : error ? null : rows.length === 0 ? (
            <div className="empty">Nothing to review — every sale is linked to a purchase.</div>
          ) : (
            <>
              <div className="chart-notice" style={{ marginBottom: 12 }}>
                Every sale from email lands here — none is linked to a purchase by itself. Search the event on
                {" "}<strong>All Events</strong> and drag the sale onto its purchase, or use <strong>Link</strong>.
                {" "}<strong>No purchase</strong> keeps it as a standalone sale. Either way it leaves this queue.
              </div>
              <TicketsTable rows={rows} showLink />
            </>
          )}
        </>
      )}
    </>
  );
}
