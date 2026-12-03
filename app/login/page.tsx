"use client";

import { useState } from "react";

export default function Login() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(false);
    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    if (res.ok) {
      const next = new URLSearchParams(window.location.search).get("next") || "/";
      // Full navigation so the new cookie rides along on the next request.
      window.location.href = next;
    } else {
      setError(true);
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <div className="login-mark" aria-hidden>
          <svg viewBox="0 0 64 64">
            <defs>
              <linearGradient id="lmark" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#5aa7f5" />
                <stop offset="1" stopColor="#2a6fd0" />
              </linearGradient>
            </defs>
            <rect width="64" height="64" rx="16" fill="url(#lmark)" />
            <rect x="0.75" y="0.75" width="62.5" height="62.5" rx="15.25" fill="none" stroke="#fff" strokeOpacity="0.18" strokeWidth="1.5" />
            <path d="M16 17 H48 V26 H36.5 V49 H27.5 V26 H16 Z" fill="#fff" />
          </svg>
        </div>
        <div className="login-logo">DESKTRACKER</div>
        <div className="login-sub">Sign in to your desk</div>
        <input
          type="password"
          autoFocus
          placeholder="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        {error && <div className="login-err">Wrong password</div>}
        <button className="btn btn-primary" disabled={busy || !password}>
          {busy ? "…" : "Sign in"}
        </button>
      </form>
    </div>
  );
}
