export function MailMark({ size = 24 }: { size?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 32 32"
      width={size}
      height={size}
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="2" y="2" width="28" height="28" rx="8" fill="var(--pc-accent)" />
      <rect
        x="6.75"
        y="9.25"
        width="18.5"
        height="13.5"
        rx="2.6"
        fill="none"
        stroke="var(--pc-accent-text)"
        strokeWidth="2.1"
        strokeLinejoin="round"
      />
      <path
        d="M7.6 10.6 16 17.1l8.4-6.5"
        fill="none"
        stroke="var(--pc-accent-text)"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="24" cy="24" r="1.45" fill="var(--pc-accent-text)" opacity="0.82" />
    </svg>
  );
}

export default function Brand({
  compact = false,
  href,
}: {
  compact?: boolean;
  href?: string;
}) {
  const content = (
    <div className="inline-flex items-center gap-2.5 select-none">
      <MailMark size={28} />
      {!compact && (
        <div className="leading-tight text-left">
          <div className="text-sm font-semibold tracking-tight text-[var(--pc-text)]">
            PocketContext
          </div>
          <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--pc-accent)]">
            Mail
          </div>
        </div>
      )}
    </div>
  );

  if (href) {
    return (
      <a
        href={href}
        className="inline-flex items-center rounded-lg hover:opacity-85 transition-opacity no-underline focus-visible:outline-2 focus-visible:outline-[var(--pc-accent)] focus-visible:outline-offset-2"
      >
        {content}
      </a>
    );
  }
  return content;
}
