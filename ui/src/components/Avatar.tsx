import { useEffect, useMemo, useState } from "react";
import { dataUriToBlobUrl } from "@pocketcontext/ui-kit";

const TINT_CLASSES = [
  "bg-[var(--pc-accent-soft)] text-[var(--pc-accent)]",
  "bg-[var(--pc-info-soft)] text-[var(--pc-info)]",
  "bg-[var(--pc-warn-soft)] text-[var(--pc-warn)]",
  "bg-[var(--pc-surface-subtle)] text-[var(--pc-text)]",
];

/**
 * Computes Unicode-safe initials using code-point iteration (`Array.from`)
 * so emojis, accented letters, and CJK characters never split surrogate pairs.
 */
export function unicodeInitials(name?: string | null, email?: string | null): string {
  const source = (name || "").trim() || (email || "").trim();
  if (!source) return "?";
  const cleaned = source.replace(/^["'<(\s]+|["'>)\s]+$/g, "");
  const base = cleaned.includes("@") && !cleaned.includes(" ") ? cleaned.split("@")[0] : cleaned;
  const words = base
    .split(/[\s._-]+/)
    .map((w) => Array.from(w.trim()))
    .filter((chars) => chars.length > 0);
  if (words.length === 0) return "?";
  if (words.length === 1) {
    return words[0].slice(0, 2).join("").toUpperCase();
  }
  return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase();
}

function stableHash(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i++) {
    h = (h * 31 + input.charCodeAt(i)) >>> 0;
  }
  return h;
}

/**
 * CSP-safe avatar component.
 *
 * Converts inline `data:image/*` payloads into `blob:` ObjectURLs via
 * `@pocketcontext/ui-kit` (`dataUriToBlobUrl` / `URL.createObjectURL`) so
 * raw `data:` URIs are NEVER placed in `<img src>` under Drop's strict
 * `img-src 'self' blob:` CSP.
 */
export default function Avatar({
  src,
  name,
  email,
  size = 36,
  className = "",
}: {
  src?: string | null;
  name?: string | null;
  email?: string | null;
  size?: number;
  className?: string;
}) {
  const [broken, setBroken] = useState(false);

  const blobSrc = useMemo(() => {
    const resolved = dataUriToBlobUrl(src);
    if (!resolved || /^data:/i.test(resolved)) return "";
    return resolved;
  }, [src]);

  useEffect(() => {
    setBroken(false);
  }, [blobSrc]);

  const label = (name || email || "Contact").trim();
  const initials = useMemo(() => unicodeInitials(name, email), [name, email]);
  const tint = TINT_CLASSES[stableHash(label.toLowerCase()) % TINT_CLASSES.length];
  const fontSize = Math.max(11, Math.round(size * 0.36));

  if (blobSrc && !broken) {
    return (
      <img
        src={blobSrc}
        alt={label}
        width={size}
        height={size}
        style={{ width: size, height: size }}
        className={`rounded-full object-cover shrink-0 border border-[var(--pc-border)] bg-[var(--pc-surface-subtle)] ${className}`}
        onError={() => setBroken(true)}
      />
    );
  }

  return (
    <span
      role="img"
      aria-label={label}
      style={{ width: size, height: size, fontSize }}
      className={`inline-flex items-center justify-center rounded-full font-semibold shrink-0 select-none border border-[var(--pc-border)] ${tint} ${className}`}
    >
      {initials}
    </span>
  );
}
