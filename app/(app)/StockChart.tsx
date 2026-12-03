"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Ticket } from "@/lib/supabase";
import { stockByEventMonth, unsoldCost } from "@/lib/monthly";
import { barPath, money as compact, ticks } from "@/app/ProfitChart";

// ─────────────────────────────────────────────────────────────
// Money in tickets — and when it comes back.
//
// Buying is not a loss. It's money parked in tickets until the event, when they
// sell and the payout follows. This chart is that money, at what was paid for
// it, placed on the month the event is played — so a heavy month of buying
// reads as "15k coming back in May", not as a hole in the profit.
//
// Its own hue, not the profit blue: this is money waiting, not a result. Violet
// is dark slot 7 of the validated palette (≥3:1 on the panel #111113). It is
// never plotted beside the blue in one frame — the two are too close to tell
// apart as two series of the same chart — so it lives in a card of its own.
// ─────────────────────────────────────────────────────────────

const STOCK = "#9887ef";
const GRID = "#232327";
const BASELINE = "#3f3f46";
const MUTED = "#8a8a94";
const INK = "#ededf0";

const H = 230;
const PAD = { top: 28, right: 8, bottom: 26, left: 44 };
const TIP_W = 232;

const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const left = (t: Ticket) => Math.max(0, t.qty_total - t.qty_sold);
const names = (rows: Ticket[]) => {
  const uniq = [...new Set(rows.map((t) => t.event_name.trim()))];
  return uniq.slice(0, 3).join(", ") + (uniq.length > 3 ? ` +${uniq.length - 3} more` : "");
};

export default function StockChart({ tickets, nowKey }: { tickets: Ticket[]; nowKey: string }) {
  const pipe = useMemo(() => stockByEventMonth(tickets, nowKey), [tickets, nowKey]);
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
  const max = Math.max(1, ...data.map((d) => d.cost));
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
    .filter((i) => data[i].cost > 0)
    .sort((a, b) => data[b].cost - data[a].cost)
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
          <span className="chart-sub">
            unsold tickets at what you paid, in the month the event is played · all rows · EUR
          </span>
        </div>
        <div className="stock-total">
          <div className="chart-hero">{fmt(pipe.total)}<span className="kpi-unit">EUR</span></div>
          <span className="chart-sub">in upcoming events</span>
        </div>
      </figcaption>

      {hasPlot ? (
        <div className="stock-plot" ref={plot}>
          <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="chart-svg" role="img"
               aria-label={"Money in unsold tickets by event month. " + data
                 .filter((d) => d.cost > 0).map((d) => `${d.label}: ${fmt(d.cost)} EUR`).join(", ")}>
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
              const h = base - y(d.cost);
              const dim = hover !== null && hover !== i;
              return (
                <path key={d.key} d={barPath(cx(i) - barW / 2, base - h, barW, h, true)} fill={STOCK}
                      opacity={dim ? 0.4 : 1} style={{ transition: "opacity 120ms" }} />
              );
            })}

            {labelled.map((i) => (
              <text key={data[i].key} x={cx(i)} y={y(data[i].cost) - 7} textAnchor="middle"
                    fill={INK} fontSize={11.5} fontWeight={600} className="tick">{fmt(data[i].cost)}</text>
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
                    aria-label={`${d.label}: ${fmt(d.cost)} EUR in ${plural(d.batches, "batch", "batches")}`}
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
              {tip.cost > 0 ? (
                <>
                  <div className="stock-tip-big">{fmt(tip.cost)} EUR</div>
                  <div>{plural(tip.tickets, "ticket")} in {plural(tip.batches, "batch", "batches")}</div>
                  <div className="stock-tip-rows">
                    {tip.rows.slice(0, 3).map((t) => (
                      <div className="stock-tip-row" key={t.id}>
                        <span>{t.event_name}</span>
                        <span>{fmt(unsoldCost(t))}</span>
                      </div>
                    ))}
                    {tip.rows.length > 3 && <div>+{tip.rows.length - 3} more · click to list</div>}
                  </div>
                </>
              ) : (
                <div>nothing unsold for this month</div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="chart-empty">Nothing unsold for upcoming events.</div>
      )}

      {pick && (
        <div className="stock-detail">
          <div className="detail-head">
            <span>{pick.label} — {fmt(pick.cost)} EUR in {plural(pick.tickets, "ticket")}</span>
            <button className="stock-close" onClick={() => setPicked(null)} aria-label="Close the list">×</button>
          </div>
          {pick.rows.map((t) => (
            <div className="detail-line" key={t.id}>
              <span className="detail-when nums">{(t.event_date ?? "").slice(0, 10)}</span>
              <span className="detail-what">{t.event_name}</span>
              <span className="detail-qty nums">{left(t)} left</span>
              <span className="nums">{fmt(unsoldCost(t))}</span>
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
        {hasPlot && <span className="stock-hint">click a month to list its batches</span>}
      </div>
    </figure>
  );
}
