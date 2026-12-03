"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  filterByPeriod, filterEntriesByPeriod, openInvestment, awaitingPayout,
  realizedProfit, todoCounts, todayISO, signedAmount, isBulk,
  type Ticket,
} from "@/lib/supabase";
import { buildMonths, monthTotals, undatedInvestment, unsoldCost, type MonthBucket } from "@/lib/monthly";
import ProfitChart from "@/app/ProfitChart";
import { useDash } from "./DashContext";
import PeriodTabs from "./PeriodTabs";
import StockChart from "./StockChart";

// ─────────────────────────────────────────────────────────────
// Overview — the page the logo leads to.
//
// It answers "how am I doing" in one screen and then lets you dig: the month
// table is the interactive part, and every row opens to show the actual sales
// and cash entries behind its numbers. Nothing here is a new source of truth —
// the months come from lib/monthly.ts, the same function the charts use, so the
// two can never tell different stories about the same month.
//
// Buying is never shown as a minus. Money spent on tickets is money parked in
// them until the event — it comes back when they sell — so a month of heavy
// buying is a month of full stock, not a month in the red. Profit only moves
// when an event is played and its tickets have sold; the stock chart shows
// where the rest of the money is and when it returns.
// ─────────────────────────────────────────────────────────────

const money = (n: number) => (n === 0 ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: 0 }));
const signed = (n: number) => (n === 0 ? "—" : `${n > 0 ? "+" : "−"}${Math.abs(Math.round(n)).toLocaleString("en-US")}`);
const tone = (n: number) => (n > 0 ? "profit-pos" : n < 0 ? "profit-neg" : "");
// The currency rides small and grey after a figure, so the digits carry the tile.
const eur = (s: string) => (s === "—" ? s : <>{s}<span className="kpi-unit">EUR</span></>);
// A bulk buy has no count: say how many sold rather than "6/0".
const qtyLabel = (t: Ticket) =>
  isBulk(t) ? (t.qty_sold > 0 ? `${t.qty_sold} sold` : "bulk buy") : `${t.qty_sold}/${t.qty_total}`;

export default function OverviewPage() {
  const { tickets, entries, todos, loading, error, period } = useDash();
  const [open, setOpen] = useState<string | null>(null);
  const narrow = useNarrow();

  const inPeriod = useMemo(() => filterByPeriod(tickets, period), [tickets, period]);
  const cash = useMemo(() => filterEntriesByPeriod(entries, period), [entries, period]);
  // Newest month first: the current one is what you came to look at.
  const months = useMemo(
    () => [...buildMonths(inPeriod, cash)].reverse(),
    [inPeriod, cash]
  );
  const totals = useMemo(() => monthTotals(months), [months]);

  // Balances, deliberately over EVERY row rather than the period — money still
  // out is out regardless of the window, same as on the Events page.
  const invested = useMemo(() => openInvestment(tickets), [tickets]);
  // Bought, but with no purchase date to place it in a month — named rather
  // than spread across months it didn't happen in.
  const undated = useMemo(() => undatedInvestment(inPeriod), [inPeriod]);
  const nowKey = todayISO().slice(0, 7);
  const awaiting = useMemo(() => awaitingPayout(tickets), [tickets]);
  const todo = useMemo(() => todoCounts(todos, todayISO()), [todos]);
  const problems = tickets.filter((t) => t.flagged).length;
  const unlinked = tickets.filter((t) => t.needs_review).length;

  return (
    <>
      <div className="toolbar">
        <h1>Overview</h1>
        <PeriodTabs />
      </div>

      {error && (
        <div className="error-banner"><strong>Couldn’t load your rows.</strong> {error}</div>
      )}

      {loading ? (
        <div className="empty">Loading…</div>
      ) : error ? null : (
        <>
          {/* Headline: what the period made, and what is still out. */}
          <div className="kpis kpis-auto">
            <div className="kpi">
              <div className="kpi-label">Profit this period</div>
              <div className={"kpi-value " + tone(totals.net)}>{eur(signed(totals.net))}</div>
              <div className="kpi-sub">
                {money(totals.ticketProfit)} tickets
                {totals.cashIn - totals.cashOut !== 0 && ` · ${signed(totals.cashIn - totals.cashOut)} cash`}
                {totals.invested > 0 && ` · ROI ${totals.roi.toFixed(1)}%`}
              </div>
            </div>
            {/* Money going OUT this period — the counterpart to Net, and the
                reason a busy buying month no longer looks like a quiet one. */}
            <div className="kpi" title="Batches whose purchase date is recorded. Rows without one can't be placed in a month — they're counted separately below.">
              <div className="kpi-label">Bought this period</div>
              <div className="kpi-value">{eur(money(totals.spent))}</div>
              <div className="kpi-sub">
                {totals.purchases} batch{totals.purchases === 1 ? "" : "es"}
                {undated.rows > 0 && (
                  <span className="stat-caveat"> · {money(undated.total)} undated</span>
                )}
              </div>
            </div>
            {/* Money parked in tickets, not money lost — and the link goes to
                the chart that says when it comes back. */}
            <div className="kpi" title="What the tickets you still hold cost, plus sold ones not paid out yet. All rows, whatever the period.">
              <div className="kpi-label">Invested now</div>
              <div className="kpi-value">{eur(money(invested.total))}</div>
              <div className="kpi-sub">
                <a className="kpi-link" href="#stock">when it comes back ↓</a>
              </div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Awaiting payout</div>
              <div className="kpi-value">{eur(money(awaiting.total))}</div>
              <div className="kpi-sub">
                {awaiting.now > 0
                  ? <>{money(awaiting.now)} due now · {awaiting.count} row{awaiting.count === 1 ? "" : "s"}</>
                  : <>{awaiting.count} row{awaiting.count === 1 ? "" : "s"} unpaid</>}
              </div>
            </div>
            <div className="kpi">
              <div className="kpi-label">Sold this period</div>
              <div className="kpi-value">{totals.sales || "—"}</div>
              <div className="kpi-sub">{money(totals.revenue)} EUR revenue</div>
            </div>
          </div>

          {/* Anything that needs a person. Only shown when there IS something —
              a row of permanent zeroes teaches you to stop reading it. */}
          {(unlinked > 0 || problems > 0 || todo.overdue > 0 || invested.unpriced > 0) && (
            <div className="needs-row">
              {unlinked > 0 && (
                <Link className="needs-chip" href="/review">
                  <strong>{unlinked}</strong> sale{unlinked === 1 ? "" : "s"} to link
                </Link>
              )}
              {invested.unpriced > 0 && (
                <Link className="needs-chip is-warn" href="/events">
                  <strong>{invested.unpriced}</strong> without a buy price
                </Link>
              )}
              {problems > 0 && (
                <Link className="needs-chip is-bad" href="/events">
                  <strong>{problems}</strong> flagged problem{problems === 1 ? "" : "s"}
                </Link>
              )}
              {todo.overdue > 0 && (
                <Link className="needs-chip is-bad" href="/todo">
                  <strong>{todo.overdue}</strong> to-do past deadline
                </Link>
              )}
            </div>
          )}

          {/* First, because it answers what a month of heavy buying makes you
              ask: where is that money, and when does it come back. A balance,
              like Invested now — every row, not the period: stock bought in
              August for a show next May is there whatever window is chosen. */}
          <StockChart tickets={tickets} today={todayISO()} />

          <ProfitChart tickets={inPeriod} entries={cash} includeCash kpis={false} />

          {/* ── Month by month, click to open ── */}
          <div className="section-head">
            <h2>Month by month</h2>
            <span className="hint" style={{ margin: 0 }}>click a month to see what’s in it</span>
          </div>

          {/* Say why the Bought column is thin, instead of letting it look
              broken — and say what fixes it. */}
          {undated.rows > 0 && (
            <div className="chart-notice" style={{ marginBottom: 10 }}>
              <strong>{money(undated.total)} EUR</strong> of buying isn’t in the months below:{" "}
              {undated.rows} row{undated.rows === 1 ? " has" : "s have"} no <strong>purchase date</strong>,
              and guessing one would put money in months it never moved in. Fill the date in on a row
              (Edit → Purchase date) and it appears here.
            </div>
          )}

          {months.length === 0 ? (
            <div className="empty">Nothing in this period yet.</div>
          ) : (
            <div className="table-wrap">
              <table className="table month-table">
                {/* Two different clocks, on purpose, and the group row says so:
                    Bought / In stock sit on the month the money went out,
                    everything to their right on the month the EVENT is played.
                    A sale in August for a match next June belongs to June —
                    that's when the result happened. */}
                <thead>
                  <tr className="th-groups">
                    <th aria-hidden />
                    <th colSpan={2} className="th-group"><span>{narrow ? "By purchase date" : "Buying · by purchase date"}</span></th>
                    <th colSpan={narrow ? 1 : 3} className="th-group"><span>{narrow ? "By event" : "Results · by event date"}</span></th>
                  </tr>
                  <tr>
                    <th>Month</th>
                    <th className="amount-col" title="Everything paid for batches bought this month.">Bought</th>
                    <th className="amount-col" title="The part of it still in unsold tickets: money waiting to come back, not money lost.">
                      <span className="swatch-stock" aria-hidden />In stock
                    </th>
                    {/* A phone keeps the four that answer "how did it go":
                        the sale count and revenue are in the month's detail. */}
                    {!narrow && <th className="amount-col">Sales</th>}
                    {!narrow && <th className="amount-col">Revenue</th>}
                    <th className="amount-col">Profit</th>
                  </tr>
                </thead>
                <tbody>
                  {months.map((m) => (
                    <MonthRows key={m.key} m={m} now={nowKey} open={open === m.key} narrow={narrow}
                               onToggle={() => setOpen(open === m.key ? null : m.key)} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </>
  );
}

function MonthRows({
  m, now, open, narrow, onToggle,
}: { m: MonthBucket; now: string; open: boolean; narrow: boolean; onToggle: () => void }) {
  const empty = m.sales === 0 && m.entries.length === 0 && m.purchases === 0;
  // Sales sit on their EVENT month, so months that haven't happened yet appear
  // above the current one. Without a marker the top row reads as "now" and this
  // month looks empty — say which row is today.
  const when = m.key === now ? "now" : m.key > now ? "future" : "past";
  return (
    <>
      <tr className={`month-row is-${when}` + (open ? " is-open" : "") + (empty ? " is-empty" : "")}
          onClick={empty ? undefined : onToggle}>
        <td>
          <span className="month-caret">{empty ? "" : open ? "▾" : "▸"}</span> {m.label}
          {when === "now" && <span className="month-tag">this month</span>}
          {when === "future" && <span className="month-tag is-ahead">upcoming</span>}
        </td>
        {/* Neutral, never red: buying is money moved into stock, not a loss. */}
        <td className="nums amount-col" title={m.purchases ? `${m.purchases} batch(es)` : undefined}>
          {money(m.invested)}
        </td>
        <td className="nums amount-col stock-cell">{money(Math.round(m.stock))}</td>
        {!narrow && <td className="nums amount-col">{m.sales || "—"}</td>}
        {!narrow && <td className="nums amount-col">{money(m.revenue)}</td>}
        <td className={"nums amount-col " + tone(m.ticketProfit)}><strong>{signed(m.ticketProfit)}</strong></td>
      </tr>

      {open && (
        <tr className="month-detail">
          <td colSpan={narrow ? 4 : 6}>
            {m.purchaseRows.length > 0 && (
              <div className="detail-block">
                <div className="detail-head">
                  Bought — {money(m.invested)} EUR
                  {m.stock >= 1 && ` · ${money(Math.round(m.stock))} still in stock`}
                </div>
                {[...m.purchaseRows]
                  .sort((a, b) => (b.purchase_date ?? "").localeCompare(a.purchase_date ?? ""))
                  .map((t: Ticket) => (
                    <div className="detail-line" key={t.id}>
                      <span className="detail-when nums">{(t.purchase_date ?? t.created_at ?? "").slice(0, 10)}</span>
                      <span className="detail-what">{t.event_name}</span>
                      <span className="detail-qty nums">{qtyLabel(t)}</span>
                      <span className="nums">{money(t.buy_price)}</span>
                      {/* Says whether that money has come back yet. */}
                      <StockState t={t} />
                    </div>
                  ))}
              </div>
            )}
            {m.tickets.length > 0 && (
              <div className="detail-block">
                {/* Dated by the EVENT, matching the row above it. */}
                <div className="detail-head">Events this month — {m.sales} sold</div>
                {[...m.tickets]
                  .sort((a, b) => (a.event_date ?? "").localeCompare(b.event_date ?? ""))
                  .map((t: Ticket) => (
                    <div className="detail-line" key={t.id}>
                      <span className="detail-when nums">{(t.event_date ?? "").slice(0, 10)}</span>
                      <span className="detail-what">{t.event_name}</span>
                      <span className="detail-qty nums">{qtyLabel(t)}</span>
                      <span className="nums">{money(t.sell_price)}</span>
                      <span className="nums unknown">−{money(t.buy_price)}</span>
                      <span className={"nums " + tone(realizedProfit(t))}>{signed(realizedProfit(t))}</span>
                    </div>
                  ))}
              </div>
            )}
            {/* Cash has no column any more, but it's still worth seeing when a
                month is opened — it just doesn't belong in a table about
                tickets bought and events played. */}
            {m.entries.length > 0 && (
              <div className="detail-block">
                <div className="detail-head">Cashflow</div>
                {[...m.entries]
                  .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))
                  .map((e) => (
                    <div className="detail-line" key={e.id}>
                      <span className="detail-when nums">{e.occurred_at}</span>
                      <span className="detail-what">{e.description}</span>
                      <span className={"nums " + (e.kind === "expense" ? "amount-out" : "amount-in")}>
                        {signed(signedAmount(e))} {e.currency}
                      </span>
                    </div>
                  ))}
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

/** Where a batch's money is: still in tickets, partly back, or all back. */
function StockState({ t }: { t: Ticket }) {
  if (unsoldCost(t) <= 0) return <span className="state-chip is-sold">sold</span>;
  return <span className="state-chip is-stock">{t.qty_sold > 0 ? "part sold" : "in stock"}</span>;
}

/** Phone width: the month table drops to the columns that fit there. */
function useNarrow(query = "(max-width: 720px)") {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const sync = () => setNarrow(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, [query]);
  return narrow;
}
