"use client";
import { useEffect, useState } from "react";
import { CHECK_LEVELS, levelOf, stricter } from "@/lib/checklevels";

export { CHECK_LEVELS, levelOf };

const THRESHOLD_CHANGED = "check-threshold-changed";

/** Beide Anzeigen beim Zurückkehren und nach dem Speichern aktuell halten. */
export function useCheckThreshold() {
  const [threshold, setThreshold] = useState<number | null>(null);
  useEffect(() => {
    let version = 0;
    const refresh = async () => {
      const request = ++version;
      try {
        const res = await fetch("/api/settings");
        if (!res.ok) return;
        const p = await res.json();
        if (request === version) setThreshold(p.autoCheckThreshold);
      } catch {} // Beim nächsten Fokus erneut laden.
    };
    const saved = (event: Event) => {
      version++;
      setThreshold((event as CustomEvent<number>).detail);
    };
    void refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener(THRESHOLD_CHANGED, saved);
    return () => {
      version++;
      window.removeEventListener("focus", refresh);
      window.removeEventListener(THRESHOLD_CHANGED, saved);
    };
  }, []);
  return threshold;
}

/**
 * Stufenwahl, speichert sofort. Beim Hochstufen werden schon erkannte Aussagen laufender Folgen
 * nachträglich geprüft – das meldet onSaved.
 */
export function CheckLevelPicker({ compact = false, onSaved, throttledSessionId }: { compact?: boolean; onSaved?: (msg: string) => void; throttledSessionId?: string }) {
  const t = useCheckThreshold();
  const [busy, setBusy] = useState(false);
  const cur = t === null ? null : levelOf(t);
  // Kostenbremse aktiv: gilt für diese Folge eine strengere Stufe als eingestellt
  const eff = t === null ? null : throttledSessionId ? levelOf(stricter(t)) : cur;
  const throttled = !!throttledSessionId && !!eff && !!cur && eff.t !== cur.t;

  async function pick(nt: number) {
    setBusy(true);
    try {
      const res = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ autoCheckThreshold: nt }) });
      const p = await res.json();
      if (!res.ok) throw new Error(p.error ?? "Prüfstufe konnte nicht gespeichert werden.");
      window.dispatchEvent(new CustomEvent(THRESHOLD_CHANGED, { detail: p.autoCheckThreshold }));
      let queued: number = p.queued ?? 0;
      let throttleMessage = "";
      // Klick in einer gedrosselten Folge hebt die Bremse für diese Folge auf
      if (throttledSessionId) {
        try {
          const r2 = await fetch(`/api/sessions/${throttledSessionId}/throttle`, { method: "POST" });
          const p2 = await r2.json();
          if (!r2.ok) throw new Error();
          throttleMessage = " Kostenbremse für diese Folge aufgehoben.";
          queued += p2.queued ?? 0;
        } catch {
          throttleMessage = " Kostenbremse konnte nicht aufgehoben werden. Bitte erneut versuchen.";
        }
      }
      onSaved?.(
        `Automatisch prüfen: ${levelOf(p.autoCheckThreshold).label}.${throttleMessage}` +
          (queued > 0 ? ` ${queued} bereits erkannte ${queued === 1 ? "Aussage wird" : "Aussagen werden"} jetzt nachgeprüft.` : ""),
      );
    } catch {
      onSaved?.("Prüfstufe konnte nicht gespeichert werden. Bitte erneut versuchen.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={compact ? "flex h-7 items-center rounded-full border border-line bg-surface p-0.5" : "grid gap-2 sm:grid-cols-4"} role="radiogroup" aria-label="Automatisch prüfen">
      {CHECK_LEVELS.map((l) => {
        const on = eff?.t === l.t;
        const configured = throttled && cur?.t === l.t;
        return (
          <button
            key={l.label}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={busy || t === null}
            onClick={() => pick(l.t)}
            title={
              on && throttled
                ? `Gilt gerade wegen der Kostenbremse (über 2 $). Eingestellt ist „${cur?.label}“. Klick hebt die Bremse für diese Folge auf.`
                : configured
                  ? "So eingestellt, wird in dieser Folge aber wegen der Kostenbremse gerade nicht angewendet. Klick hebt die Bremse auf."
                  : `${l.hint} · API: ${l.cost}`
            }
            className={
              compact
                ? `h-full whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium transition ${on ? (throttled ? "bg-warn/15 text-ink" : "bg-surface-2 text-ink shadow-sm") : configured ? "text-ink-2 underline decoration-dashed underline-offset-2" : "text-ink-3 hover:text-ink"}`
                : `rounded-xl border px-3 py-2.5 text-left transition ${on ? "border-accent bg-accent/10" : "border-line bg-surface hover:border-ink-3"}`
            }
          >
            {compact ? (
              ({ "Das Wichtigste": "Wichtigstes", "Alles Prüfbare": "Alles" } as Record<string, string>)[l.label] ?? l.label
            ) : (
              <>
                <span className="block text-[13px] font-medium">{l.label}</span>
                <span className="block text-xs text-ink-3">{l.hint}</span>
                <span className="mt-1 block text-xs text-ink-2 tabular-nums">API: {l.cost}</span>
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}
