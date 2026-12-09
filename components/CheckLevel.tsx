"use client";
import { useEffect, useState } from "react";

/** Wie viel automatisch geprüft wird – als verständliche Stufen statt eines Schwellwerts. */
export const CHECK_LEVELS = [
  { t: 1.01, label: "Nichts", hint: "nur per Klick", cost: "0 $" },
  { t: 0.75, label: "Das Wichtigste", hint: "zentrale Zahlen & Tatsachen", cost: "ca. 0,50 $/Std." },
  { t: 0.6, label: "Viel", hint: "die meisten konkreten Aussagen", cost: "ca. 3–6 $/Std." },
  { t: 0, label: "Alles Prüfbare", hint: "jede überprüfbare Aussage", cost: "ca. 10–15 $/Std." },
] as const;

export const levelOf = (t: number) => CHECK_LEVELS.reduce((best, l) => (Math.abs(l.t - t) < Math.abs(best.t - t) ? l : best), CHECK_LEVELS[1]);

/**
 * Stufenwahl, speichert sofort. Beim Hochstufen werden schon erkannte Fakten laufender Folgen
 * nachträglich geprüft – das meldet onSaved.
 */
export function CheckLevelPicker({ compact = false, onSaved }: { compact?: boolean; onSaved?: (msg: string) => void }) {
  const [t, setT] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    fetch("/api/settings")
      .then((r) => r.json())
      .then((p) => setT(p.autoCheckThreshold));
  }, []);
  const cur = t === null ? null : levelOf(t);

  async function pick(nt: number) {
    setBusy(true);
    setT(nt);
    const res = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ autoCheckThreshold: nt }) });
    const p = await res.json();
    setBusy(false);
    const l = levelOf(nt);
    onSaved?.(
      p.queued > 0
        ? `Automatisch prüfen: ${l.label}. ${p.queued} bereits erkannte ${p.queued === 1 ? "Fakt wird" : "Fakten werden"} jetzt nachgeprüft.`
        : `Automatisch prüfen: ${l.label}.`,
    );
  }

  return (
    <div className={compact ? "flex flex-wrap gap-1" : "grid gap-2 sm:grid-cols-4"} role="radiogroup" aria-label="Automatisch prüfen">
      {CHECK_LEVELS.map((l) => {
        const on = cur?.t === l.t;
        return (
          <button
            key={l.label}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={busy || t === null}
            onClick={() => pick(l.t)}
            title={`${l.hint} · ${l.cost}`}
            className={
              compact
                ? `rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${on ? "border-accent bg-accent/10 text-accent" : "border-line text-ink-2 hover:border-ink-3"}`
                : `rounded-xl border px-3 py-2.5 text-left transition ${on ? "border-accent bg-accent/10" : "border-line bg-surface hover:border-ink-3"}`
            }
          >
            {compact ? (
              l.label
            ) : (
              <>
                <span className="block text-[13px] font-medium">{l.label}</span>
                <span className="block text-xs text-ink-3">{l.hint}</span>
                <span className="mt-1 block text-xs text-ink-2 tabular-nums">{l.cost}</span>
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}
