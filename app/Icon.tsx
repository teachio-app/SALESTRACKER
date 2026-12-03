// Line icons for the sidebar and the row actions. Drawn on a 24px grid with a
// 1.75px stroke so they sit at the same weight as Inter at 13–14px. A small
// path table rather than an icon library: there are only a dozen glyphs.

export type IconName =
  | "overview" | "events" | "cashflow" | "charts" | "market" | "review" | "todo" | "scanner"
  | "plus" | "wallet" | "edit" | "copy" | "flag" | "trash" | "check";

const PATHS: Record<IconName, React.ReactNode> = {
  overview: (
    <>
      <rect x="3.5" y="3.5" width="7" height="8.5" rx="1.6" />
      <rect x="13.5" y="3.5" width="7" height="5" rx="1.6" />
      <rect x="13.5" y="11.5" width="7" height="9" rx="1.6" />
      <rect x="3.5" y="15" width="7" height="5.5" rx="1.6" />
    </>
  ),
  events: (
    <>
      <path d="M3 8.5V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v1.5a2.5 2.5 0 0 0 0 5V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3.5a2.5 2.5 0 0 0 0-5Z" />
      <path d="M14.5 5.5v2M14.5 11v2M14.5 16.5v2" />
    </>
  ),
  cashflow: (
    <>
      <path d="M7 20V5" />
      <path d="m3.5 8.5 3.5-3.5 3.5 3.5" />
      <path d="M17 4v15" />
      <path d="m20.5 15.5-3.5 3.5-3.5-3.5" />
    </>
  ),
  charts: (
    <>
      <path d="M4 20h16" />
      <path d="M7.5 16v-4" />
      <path d="M12 16V7" />
      <path d="M16.5 16v-6" />
    </>
  ),
  market: (
    <>
      <path d="m3.5 16.5 5.5-5.5 4 4 7.5-7.5" />
      <path d="M15 7.5h5.5V13" />
    </>
  ),
  review: (
    <>
      <path d="M3.5 13h4.5l1.5 2.5h5L16 13h4.5" />
      <path d="M6.2 5h11.6l2.7 8v4.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V13Z" />
    </>
  ),
  todo: (
    <>
      <path d="m3.5 6.5 1.75 1.75L8.5 5" />
      <path d="M12 7h8.5" />
      <path d="m3.5 15.5 1.75 1.75L8.5 14" />
      <path d="M12 16h8.5" />
    </>
  ),
  scanner: (
    <>
      <path d="M20.5 11V7a2 2 0 0 0-2-2h-13a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2H11" />
      <path d="m3.5 7.5 8.5 5.5 8.5-5.5" />
      <circle cx="17" cy="17" r="2.75" />
      <path d="m21 21-1.9-1.9" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  wallet: (
    <>
      <rect x="3" y="5.5" width="18" height="14" rx="2.5" />
      <path d="M3 10h18" />
      <path d="M16 15h1.5" />
    </>
  ),
  edit: (
    <>
      <path d="M4 20h4L19 9a2.83 2.83 0 0 0-4-4L4 16v4Z" />
      <path d="m13.5 6.5 4 4" />
    </>
  ),
  copy: (
    <>
      <rect x="8.5" y="8.5" width="12" height="12" rx="2" />
      <path d="M15.5 8.5V5.5a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3" />
    </>
  ),
  flag: (
    <>
      <path d="M10.3 4.2 2.6 17.5a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9.5v4" />
      <path d="M12 17h.01" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16" />
      <path d="M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2" />
      <path d="m6 7 .9 12.1a2 2 0 0 0 2 1.9h6.2a2 2 0 0 0 2-1.9L18 7" />
      <path d="M10 11v6M14 11v6" />
    </>
  ),
};

export default function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor"
         strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {PATHS[name]}
    </svg>
  );
}
