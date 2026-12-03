"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { isBulk, type Ticket } from "@/lib/supabase";
import { stockByEventMonth, type StockRow } from "@/lib/monthly";
import { barPath, money as compact, ticks } from "@/app/ProfitChart";

// ─────────────────────────────────────────────────────────────
// Money still to come back — and when.
//
// Buying is not a loss: it's money parked in tickets until the event, when they
// sell and the payout follows. This chart is that money on the month the event
// is played, in two parts stacked in one column:
//   • sold, payout due — at the sale price, the money actually coming (aqua);
//   • unsold — at what was paid for it, the one figure known before it sells
//     (violet).
// Recording a sale moves money from the top part to the bottom one at the price
// it sold for, so a sale above cost makes the month grow.
//
// A row marked "early payout" (paid once the tickets are transferred) has its
// sold part in the current month instead: that money can land any day. Its
// unsold part stays on the event month, so one row can sit in two months; the
// drill-down tags the early part.
//
// Palette: aqua #00a888 (dark slot 3) under violet #9887ef (slot 7), validated
// as an adjacent stacked pair on the panel #111113 — CVD ΔE 15.1, normal-vision
// 23.7, both ≥3:1 — with a 2px surface gap between the two. Neither is the
// profit blue or the loss red; those live in their own frames.
// ─────────────────────────────────────────────────────────────

const DUE = "#00a888";
const UNSOLD = "#9887ef";
const GRID = "#232327";
const BASELINE = "#3f3f46";
const MUTED = "#8a8a94";
const INK = "#ededf0";

const H = 230;
const PAD = { top: 28, right: 8, bottom: 26, left: 44 };
const GAP = 2;
const TIP_W = 240;

const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const names = (rows: Ticket[]) => {
  const uniq = [...new Set(rows.map((t) => t.event_name.trim()))];
  return uniq.slice(0, 3).join(", ") + (uniq.length > 3 ? ` +${uniq.length - 3} more` : "");
};
/** Square-ended block: the lower segment of a stack, under another one. */
const block = (x: number, y: number, w: number, h: number) => `M${x},${y} h${w} v${h} h${-w} Z`;

/** What a row is, in a word, for the drill-down. */
function state(r: StockRow): string {
  if (r.unsold <= 0) return "sold";
  if (isBulk(r.t)) return "bulk";
  const left = Math.max(0, r.t.qty_total - r.t.qty_sold);
  return `${left} left`;
}

export default function StockChart({ tickets, today }: { tickets: Ticket[]; today: string }) {
  const nowKey = today.slice(0, 7);
  const pipe = useMemo(() => stockByEventMonth(tickets, today), [tickets, today]);
  const data = pipe.upcoming;
  const plot = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const [picked, setPicked] = useState<string | null>(null);

  // Drawn at the plot's real pixel width instead of scaled from a fixed
  // viewBox, so the axis text stays 11px on a phone instead of shrinking to 4.
  const hasPlot = data.length > 0;
  useEffect(() => {
    const el = plot.current;
    if (!el) return;
    const ro = new ResizeObserver((es) => setWidth(Math.round(es[0].contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasPlot]);

  if (!hasPlot && pipe.past.cost <= 0 && pipe.undated.cost <= 0) return null;

  const W = width || 900;
  const cw = Math.max(1, W - PAD.left - PAD.right);
  const band = cw / Math.max(1, data.length);
  const barW = Math.max(4, Math.min(24, band - 8));
  const max = Math.max(1, ...data.map((d) => d.total));
  const T = ticks(0, max, 4);
  const hi = Math.max(max, T[T.length - 1]);
  const plotH = H - PAD.top - PAD.bottom;
  const y = (v: number) => PAD.top + plotH - (v / hi) * plotH;
  const base = y(0);
  const cx = (i: number) => PAD.left + i * band + band / 2;
  // Every month gets a label when there's room; otherwise every 2nd, 3rd…
  const stride = Math.max(1, Math.ceil(46 / band));

  // Direct labels on the biggest months only — enough to read the shape at a
  // glance, never a number on every bar — and dropped where they'd collide.
  // Exact figures, not "15.0k": these are the numbers you'd plan around.
  const labelled: number[] = [];
  data.map((_, i) => i)
    .filter((i) => data[i].total > 0)
    .sort((a, b) => data[b].total - data[a].total)
    .slice(0, 3)
    .forEach((i) => { if (labelled.every((j) => Math.abs(cx(i) - cx(j)) >= 50)) labelled.push(i); });

  const tip = hover !== null ? data[hover] : undefined;
  const tipLeft = hover !== null ? Math.min(Math.max(cx(hover) - TIP_W / 2, 0), Math.max(0, W - TIP_W)) : 0;
  const pick = data.find((d) => d.key === picked);
  const toggle = (key: string) => setPicked((p) => (p === key ? null : key));

  return (
    <figure className="chart-card stock-card" id="stock">
      <figcaption className="cap-split">
        <div>
          <span className="chart-title">Money in tickets — when it comes back</span>
          <span className="chart-sub">in the event’s month, or now for early payouts · all rows · EUR</span>
          {/* Two series, so a legend — and each entry says how it's valued. */}
          <span className="chart-legend">
            <span><i className="sw sw-due" />sold · payout due, at the sale price</span>
            <span><i className="sw sw-unsold" />unsold · at what you paid</span>
          </span>
        </div>
        <div className="stock-total">
          <div className="chart-hero">{fmt(pipe.total)}<span className="kpi-unit">EUR</span></div>
          <span className="chart-sub">coming back</span>
        </div>
      </figcaption>

      {hasPlot ? (
        <div className="stock-plot" ref={plot}>
          <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="chart-svg" role="img"
               aria-label={"Money coming back by event month. " + data
                 .filter((d) => d.total > 0)
                 .map((d) => `${d.label}: ${fmt(d.due)} EUR sold, ${fmt(d.unsold)} EUR unsold`).join("; ")}>
            {T.map((v) => (
              <g key={v}>
                {v > 0 && <line x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} stroke={GRID} strokeWidth={1} />}
                <text x={PAD.left - 10} y={y(v)} dy="0.32em" textAnchor="end" fill={MUTED} fontSize={11} className="tick">{compact(v)}</text>
              </g>
            ))}
            {pick && (() => {
              const i = data.indexOf(pick);
              return <rect x={PAD.left + i * band} y={PAD.top - 6} width={band} height={plotH + 6} rx={6} fill="rgba(255,255,255,0.045)" />;
            })()}
            <line x1={PAD.left} x2={W - PAD.right} y1={base} y2={base} stroke={BASELINE} strokeWidth={1} />

            {data.map((d, i) => {
              const x = cx(i) - barW / 2;
              const dueTop = y(d.due);
              const top = y(d.total);
              const dim = hover !== null && hover !== i ? 0.4 : 1;
              // The unsold part sits on the sold part with a 2px surface gap;
              // whichever segment is on top carries the rounded end.
              const unsoldBottom = d.due > 0 ? dueTop - GAP : base;
              return (
                <g key={d.key} opacity={dim} style={{ transition: "opacity 120ms" }}>
                  {d.due > 0 && (
                    <path d={d.unsold > 0 ? block(x, dueTop, barW, base - dueTop) : barPath(x, dueTop, barW, base - dueTop, true)}
                          fill={DUE} />
                  )}
                  {d.unsold > 0 && unsoldBottom - top > 0 && (
                    <path d={barPath(x, top, barW, unsoldBottom - top, true)} fill={UNSOLD} />
                  )}
                </g>
              );
            })}

            {labelled.map((i) => (
              <text key={data[i].key} x={cx(i)} y={y(data[i].total) - 7} textAnchor="middle"
                    fill={INK} fontSize={11.5} fontWeight={600} className="tick">{fmt(data[i].total)}</text>
            ))}

            {data.map((d, i) =>
              i % stride === 0 ? (
                <text key={d.key} x={cx(i)} y={H - 8} textAnchor="middle" fontSize={11} className="tick"
                      fill={d.key === nowKey ? INK : MUTED} fontWeight={d.key === nowKey ? 600 : 400}>
                  {d.label}
                </text>
              ) : null
            )}

            {/* Hit targets: the whole column, not the bar — a 300 EUR month is a
                sliver you'd never land on. Focusable, so the keyboard gets the
                same tooltip and drill-down as the mouse. */}
            {data.map((d, i) => (
              <rect key={d.key} className="stock-hit" x={PAD.left + i * band} y={PAD.top - 6} width={band} height={plotH + 6}
                    fill="transparent" tabIndex={0} role="button"
                    aria-label={`${d.label}: ${fmt(d.total)} EUR coming back`}
                    aria-pressed={picked === d.key}
                    onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}
                    onFocus={() => setHover(i)} onBlur={() => setHover(null)}
                    onClick={() => toggle(d.key)}
                    onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(d.key); } }} />
            ))}
          </svg>

          {tip && (
            <div className="stock-tip" style={{ left: tipLeft, top: 0 }} aria-hidden>
              <div className="stock-tip-title">{tip.label}{tip.key === nowKey ? " · this month" : ""}</div>
              {tip.total > 0 ? (
                <>
                  <div className="stock-tip-big">{fmt(tip.total)} EUR</div>
                  {tip.due > 0 && (
                    <div className="stock-tip-row"><span><i className="sw sw-due" />sold · payout due</span><span>{fmt(tip.due)}</span></div>
                  )}
                  {tip.unsold > 0 && (
                    <div className="stock-tip-row">
                      <span><i className="sw sw-unsold" />unsold{tip.tickets > 0 ? ` · ${plural(tip.tickets, "ticket")}` : ""}</span>
                      <span>{fmt(tip.unsold)}</span>
                    </div>
                  )}
                  <div className="stock-tip-rows">
                    {tip.rows.slice(0, 3).map((r) => (
                      <div className="stock-tip-row" key={r.t.id}>
                        <span>{r.t.event_name}</span>
                        <span>{fmt(r.unsold + r.due)}</span>
                      </div>
                    ))}
                    {tip.rows.length > 3 && <div>+{tip.rows.length - 3} more · click to list</div>}
                  </div>
                </>
              ) : (
                <div>nothing coming back this month</div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="chart-empty">Nothing coming back from upcoming events.</div>
      )}

      {pick && (
        <div className="stock-detail">
          <div className="detail-head">
            <span>{pick.label} — {fmt(pick.total)} EUR coming back</span>
            <button className="stock-close" onClick={() => setPicked(null)} aria-label="Close the list">×</button>
          </div>
          <div className="detail-line detail-cols" aria-hidden>
            <span className="detail-when" />
            <span className="detail-what" />
            <span className="detail-qty" />
            <span className="nums"><i className="sw sw-due" />due</span>
            <span className="nums"><i className="sw sw-unsold" />unsold</span>
          </div>
          {pick.rows.map((r) => (
            <div className="detail-line" key={r.t.id}>
              <span className="detail-when nums">{(r.t.event_date ?? "").slice(0, 10)}</span>
              <span className="detail-what">
                {r.early && (
                  <span className="early-tag" title="Paid once the tickets are transferred, not after the event">early payout</span>
                )}
                {r.t.event_name}
              </span>
              <span className="detail-qty nums">{state(r)}</span>
              <span className="nums">{r.due > 0 ? fmt(r.due) : "—"}</span>
              <span className="nums">{r.unsold > 0 ? fmt(r.unsold) : "—"}</span>
            </div>
          ))}
        </div>
      )}

      <div className="stock-foot">
        <span>
          {pipe.past.cost > 0 && (
            <>Not in the bars: <strong>{fmt(pipe.past.cost)} EUR</strong> still unsold
              for {plural(pipe.past.batches, "event")} already played ({names(pipe.past.rows)}).{" "}</>
          )}
          {pipe.undated.cost > 0 && (
            <><strong>{fmt(pipe.undated.cost)} EUR</strong> in {plural(pipe.undated.batches, "row")} with
              no event date ({names(pipe.undated.rows)}).</>
          )}
        </span>
        {hasPlot && <span className="stock-hint">click a month to list what’s in it</span>}
      </div>
    </figure>
  );
}
