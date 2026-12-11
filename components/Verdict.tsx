import { Check, CircleDashed, CircleHelp, Loader2, MessageSquareQuote, TriangleAlert, X } from "lucide-react";
import type { Verdict } from "@/lib/types";
import { bucket, VERDICT_LABEL, type Stats } from "@/lib/tree";

const BUCKET_VAR = { ok: "var(--ok)", warn: "var(--warn)", bad: "var(--bad)", unsup: "var(--unsup)", open: "var(--open)", notCheckable: "var(--ink-3)" } as const;

export function verdictColor(v: Verdict) {
  if (v === "pending") return "var(--pending)";
  return BUCKET_VAR[bucket(v)];
}

/** Gestapelter Balken mit dem Anteil der Urteile. */
export function VerdictBar({ st, className = "" }: { st: Stats; className?: string }) {
  const parts: [keyof typeof BUCKET_VAR, number][] = [
    ["bad", st.bad],
    ["warn", st.warn],
    ["unsup", st.unsup],
    ["ok", st.ok],
    ["open", st.open],
    ["notCheckable", st.notCheckable],
  ];
  const label = `${st.ok} stimmen, ${st.warn} teilweise richtig oder irreführend, ${st.bad} falsch, ${st.unsup} unbelegt, ${st.open} ungeprüft oder in Prüfung, ${st.notCheckable} nicht prüfbar`;
  return (
    <div className={`flex h-1.5 w-full gap-[2px] overflow-hidden rounded-full ${className}`} role="img" aria-label={label} title={label}>
      {st.total === 0 ? (
        <div className="h-full w-full rounded-full bg-open/60" />
      ) : (
        parts.filter(([, n]) => n > 0).map(([k, n]) => <div key={k} className="h-full first:rounded-l-full last:rounded-r-full" style={{ flexGrow: n, background: BUCKET_VAR[k] }} />)
      )}
    </div>
  );
}

/** Kleine Zähler: ✕ 2  ⚠ 3  ✓ 5 */
/** `fixed`: alle Urteilsarten immer zeigen (null gedimmt), damit sich die Breite nicht ständig ändert. */
export function StatCounts({ st, className = "", fixed = false }: { st: Stats; className?: string; fixed?: boolean }) {
  const items: [keyof typeof BUCKET_VAR, number, string, React.ReactNode][] = [
    ["bad", st.bad, "falsch", <X key="x" size={12} strokeWidth={3} />],
    ["warn", st.warn, "teilweise richtig oder irreführend", <TriangleAlert key="w" size={12} strokeWidth={2.5} />],
    ["ok", st.ok, "stimmen", <Check key="c" size={12} strokeWidth={3} />],
    ["unsup", st.unsup, "unbelegt", <CircleHelp key="u" size={12} strokeWidth={2.5} />],
    ["open", st.open, "ungeprüft oder in Prüfung", <CircleDashed key="o" size={12} strokeWidth={2.5} />],
    ["notCheckable", st.notCheckable, "nicht prüfbar", <MessageSquareQuote key="n" size={12} strokeWidth={2.5} />],
  ];
  return (
    <div className={`flex items-center gap-2.5 flex-wrap text-xs font-medium tabular-nums ${className}`}>
      {items.map(([k, n, label, icon]) =>
        n > 0 || (fixed && k !== "notCheckable") ? (
          <span key={k} className={`inline-flex items-center gap-0.5 ${n ? "" : "opacity-35"}`} style={{ color: BUCKET_VAR[k] }} title={`${n} ${label}`} aria-label={`${n} ${label}`}>
            {icon}
            <span className={fixed ? "min-w-[2ch]" : ""}>{n}</span>
          </span>
        ) : null,
      )}
    </div>
  );
}

function Icon({ v, size }: { v: Verdict; size: number }) {
  switch (v) {
    case "true":
      return <Check size={size} strokeWidth={3} />;
    case "partly":
    case "misleading":
      return <TriangleAlert size={size} strokeWidth={2.5} />;
    case "false":
      return <X size={size} strokeWidth={3} />;
    case "unsupported":
      return <CircleHelp size={size} strokeWidth={2.5} />;
    case "pending":
      return <Loader2 size={size} strokeWidth={2.5} className="spin" />;
    case "not_checkable":
      return <MessageSquareQuote size={size} strokeWidth={2.2} />;
    default:
      return <CircleDashed size={size} strokeWidth={2.5} />;
  }
}

export function VerdictBadge({ v, size = "sm" }: { v: Verdict; size?: "sm" | "lg" }) {
  const color = verdictColor(v);
  const muted = v === "unchecked" || v === "not_checkable";
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full font-semibold ${size === "lg" ? "px-3 py-1 text-sm" : "px-2 py-0.5 text-[11px]"}`}
      style={{
        color: muted ? "var(--ink-2)" : color,
        background: `color-mix(in oklab, ${muted ? "var(--ink-3)" : color} ${muted ? 12 : 14}%, transparent)`,
      }}
    >
      <Icon v={v} size={size === "lg" ? 15 : 12} />
      {VERDICT_LABEL[v]}
    </span>
  );
}

export function VerdictDot({ v }: { v: Verdict }) {
  return <span className="inline-block size-2 shrink-0 rounded-full" style={{ background: verdictColor(v) }} />;
}

/** Relevanz eines Fakts (wie lohnend eine Prüfung ist) als fünf Balken + Prozent. */
export function Relevance({ value, showLabel = true }: { value: number; showLabel?: boolean }) {
  const pct = Math.round(value * 100);
  const filled = Math.round(value * 5);
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] text-ink-3 tabular-nums" title={`Relevanz ${pct} % – wie wichtig und überprüfbar die Aussage ist`}>
      <span className="flex items-end gap-[2px]" aria-hidden>
        {[0, 1, 2, 3, 4].map((i) => (
          <span key={i} className="w-[3px] rounded-[1px]" style={{ height: 4 + i * 2, background: i < filled ? "var(--ink-2)" : "var(--line)" }} />
        ))}
      </span>
      {showLabel ? `Relevanz ${pct} %` : `${pct} %`}
    </span>
  );
}
