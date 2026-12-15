"use client";

import { useEffect, useState } from "react";
import { BASE_CURRENCY, type FxRate } from "@/lib/fx";

// The ECB rate for a form: "this GBP amount is X EUR". Fetched through
// /api/fx, which is behind the login. EUR needs no lookup and has no rate.

export type RateState = { rate: FxRate | null; loading: boolean; error: string | null };

export function useEurRate(currency: string | null | undefined, date?: string | null): RateState {
  const code = (currency || BASE_CURRENCY).toUpperCase();
  const day = (date ?? "").slice(0, 10);
  const [st, setSt] = useState<RateState>({ rate: null, loading: false, error: null });

  useEffect(() => {
    if (code === BASE_CURRENCY) {
      setSt({ rate: null, loading: false, error: null });
      return;
    }
    let live = true;
    setSt({ rate: null, loading: true, error: null });
    fetch(`/api/fx?from=${code}${day ? `&date=${day}` : ""}`)
      .then(async (r) => {
        const b = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(b.error ?? `HTTP ${r.status}`);
        return b as FxRate;
      })
      .then((rate) => { if (live) setSt({ rate, loading: false, error: null }); })
      .catch((e) => { if (live) setSt({ rate: null, loading: false, error: e instanceof Error ? e.message : String(e) }); });
    return () => { live = false; };
  }, [code, day]);

  return st;
}

const fmtDay = (d: string) =>
  new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** One line under an amount in another currency: what it comes to in EUR, and at what rate. */
export function FxNote({ amount, currency, fx }: { amount: number; currency: string; fx: RateState }) {
  if ((currency || BASE_CURRENCY) === BASE_CURRENCY) return null;
  if (fx.loading) return <div className="fx-note">Getting the ECB rate for {currency}…</div>;
  if (fx.error || !fx.rate) {
    return <div className="fx-note is-bad">Couldn&apos;t get the {currency} rate, so this can&apos;t be saved yet. Try again in a moment.</div>;
  }
  return (
    <div className="fx-note">
      {amount > 0 && <><strong>= {(Math.round(amount * fx.rate.rate * 100) / 100).toFixed(2)} EUR</strong> · </>}
      1 {currency} = {fx.rate.rate.toFixed(4)} EUR <span className="fx-src">ECB, {fmtDay(fx.rate.date)}</span>
    </div>
  );
}
