// ─────────────────────────────────────────────────────────────
// Which mailbox does each reader use?
//
// There used to be one answer: everything read the Zoho catch-all through
// IMAP_*. That mailbox takes about a thousand messages an hour, nearly all of it
// relayed bot noise, and the sale poller spent its life digging through it. So
// the platforms were pointed at a quiet Gmail inbox instead, and the readers
// split:
//
//   sale poller + Seatix alerter  →  the SALES mailbox   (SALES_IMAP_*)
//   Mail Scanner                  →  the catch-all       (IMAP_*), as before
//
// The scanner stays where it is on purpose: what it searches — order
// confirmations sent to hundreds of catch-all aliases — never moved.
//
// SALES_IMAP_* unset means "not switched yet", and the sale readers fall back to
// IMAP_* exactly as they always behaved. That makes the switch a matter of
// adding two variables, and undoing it a matter of deleting them.
//
// Kept free of imports so it can be unit-tested without a mail client or a
// database behind it.
// ─────────────────────────────────────────────────────────────

export type MailAccount = { host: string; port?: number; user: string; pass: string };

type Env = Record<string, string | undefined>;

export type SalesAccount = {
  account: MailAccount;
  /** Which variables it came from. Reported by the cron routes, never guessed. */
  source: "SALES_IMAP" | "IMAP";
};

const val = (v: string | undefined) => (v ?? "").trim();

/** The Zoho catch-all. The Mail Scanner's mailbox, and the sale readers' fallback. */
export function catchAllAccount(env: Env = process.env): MailAccount {
  return {
    host: val(env.IMAP_HOST) || "imappro.zoho.eu",
    port: Number(val(env.IMAP_PORT) || 993),
    user: val(env.IMAP_USER),
    pass: val(env.IMAP_PASSWORD), // Zoho app-specific password
  };
}

/**
 * The mailbox sale mail arrives in — what the poller and the Seatix alerter read.
 *
 * Half a configuration is an error, not a fallback. With only one of the two
 * variables set, quietly reading the catch-all instead would answer 200 forever
 * from a mailbox the sales no longer reach — the one failure this app cannot
 * see. So it throws, and the cron run fails where someone will notice.
 */
export function salesAccount(env: Env = process.env): SalesAccount {
  const user = val(env.SALES_IMAP_USER);
  const pass = val(env.SALES_IMAP_PASSWORD);
  if (!user && !pass) return { account: catchAllAccount(env), source: "IMAP" };
  if (!user || !pass) {
    throw new Error(
      `${user ? "SALES_IMAP_PASSWORD" : "SALES_IMAP_USER"} is not set — the sales mailbox needs both ` +
        "SALES_IMAP_USER and SALES_IMAP_PASSWORD. No mail was read."
    );
  }
  return {
    account: {
      host: val(env.SALES_IMAP_HOST) || "imap.gmail.com",
      port: Number(val(env.SALES_IMAP_PORT) || 993),
      user,
      pass, // Gmail app password; Google accepts it with or without the spaces
    },
    source: "SALES_IMAP",
  };
}

/**
 * The poll_state key a reader uses for this account.
 *
 * A watermark is a UID, and a UID only means something inside one mailbox. Left
 * under the old key, the Zoho position (8,054,853) would have been applied to a
 * Gmail inbox holding 22 messages. UIDVALIDITY is supposed to catch that and
 * does not: it is 1 on every Gmail inbox this app has seen, so two different
 * accounts can agree on it and the stale mark is believed.
 *
 * So the sales mailbox gets rows of its own, named after the account. The
 * catch-all keeps the bare keys it has always had — nothing to migrate, and
 * taking SALES_IMAP_* away again finds the old rows exactly where they were.
 */
export function stateKeyFor(base: string, sales: SalesAccount): string {
  return sales.source === "SALES_IMAP" ? `${base}#${sales.account.user.toLowerCase()}` : base;
}
