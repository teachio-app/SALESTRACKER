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

// ── The sneaker alerter's mailboxes ──────────────────────────────

export const SNEAKER_STATE_KEY = "GMAIL@sneaker-alert";

/**
 * How many of the sales inbox's newest UIDs the sneaker alerter reads the first
 * time it looks there. The inbox is quiet (90 messages when this was written),
 * so this covers all of it, and alert_log stops a sale that was already
 * announced from the sneaker inbox from pinging again.
 */
export const SNEAKER_SALES_BACKFILL = 200;

export type SneakerMailbox = {
  /** Which inbox, for the cron response. */
  label: "sneaker" | "sales";
  account: MailAccount;
  stateKey: string;
  listOnly: boolean;
  firstRunBackfill: number;
};

/**
 * Every inbox a Hypeboost or StockX sale can arrive in.
 *
 * The sneaker Gmail (SNEAKER_IMAP_*) was the only one until Hypeboost's mail
 * started arriving in the sales inbox instead: a sale on 14.12.2026 landed there
 * and nothing read it, because the ticket poller skips shoe mail and the sneaker
 * alerter never looked. So it reads both.
 *
 * Each inbox has its own watermark: a UID only means something inside one
 * mailbox. The sales inbox is left out when it IS the sneaker inbox, and when
 * SALES_IMAP_* is unset — the fallback there is the Zoho catch-all, which the
 * sneaker alerter has never read. A half-set SALES_IMAP_* comes back as a
 * problem rather than a throw, so it cannot stop the sneaker inbox being read.
 */
export function sneakerMailboxes(env: Env = process.env): { boxes: SneakerMailbox[]; problems: string[] } {
  const boxes: SneakerMailbox[] = [];
  const problems: string[] = [];

  const user = val(env.SNEAKER_IMAP_USER);
  const pass = val(env.SNEAKER_IMAP_PASSWORD);
  if (user && pass) {
    boxes.push({
      label: "sneaker",
      account: {
        host: val(env.SNEAKER_IMAP_HOST) || "imap.gmail.com",
        port: Number(val(env.SNEAKER_IMAP_PORT) || 993),
        user,
        pass,
      },
      stateKey: SNEAKER_STATE_KEY,
      listOnly: false,
      firstRunBackfill: 0,
    });
  } else {
    problems.push("SNEAKER_IMAP_USER / SNEAKER_IMAP_PASSWORD are not set.");
  }

  let sales: SalesAccount | null = null;
  try {
    sales = salesAccount(env);
  } catch (e) {
    problems.push(e instanceof Error ? e.message : String(e));
  }
  if (sales && sales.source === "SALES_IMAP" && sales.account.user.toLowerCase() !== user.toLowerCase()) {
    boxes.push({
      label: "sales",
      account: sales.account,
      stateKey: stateKeyFor(SNEAKER_STATE_KEY, sales),
      listOnly: true,
      firstRunBackfill: SNEAKER_SALES_BACKFILL,
    });
  }

  return { boxes, problems };
}
