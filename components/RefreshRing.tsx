"use client";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { RefreshSchedule } from "@/lib/pipeline";
import { useStore } from "@/lib/store";

/*
 * Fortschrittskringel für Felder, die sich regelmäßig von selbst aktualisieren
 * (Gesprächsstrang, Einordnung, Gliederungsprüfung). Den Zeitplan liefert der Server;
 * alle Kringel einer Folge teilen sich eine Abfrage.
 */

type Entry = { data: RefreshSchedule | null; offset: number; listeners: Set<() => void>; timer?: ReturnType<typeof setTimeout> };
const entries = new Map<string, Entry>();

async function poll(sid: string) {
  const e = entries.get(sid);
  if (!e || !e.listeners.size) return;
  try {
    if (document.visibilityState === "visible") {
      const res = await fetch(`/api/sessions/${sid}/schedule`, { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as RefreshSchedule;
        e.data = data;
        e.offset = Date.now() - data.now;
        e.listeners.forEach(l => l());
      }
    }
  } catch { /* nächster Versuch */ }
  if (e.listeners.size) e.timer = setTimeout(() => void poll(sid), 3000);
}

/** Zeitplan sofort neu holen, z. B. nachdem ein Kringel angeklickt wurde. */
export function pollSchedule(sid: string) {
  const e = entries.get(sid);
  if (!e?.listeners.size) return;
  if (e.timer) clearTimeout(e.timer);
  void poll(sid);
}

function subscribe(sid: string, listener: () => void) {
  let e = entries.get(sid);
  if (!e) entries.set(sid, e = { data: null, offset: 0, listeners: new Set() });
  e.listeners.add(listener);
  if (e.listeners.size === 1) void poll(sid);
  return () => {
    e.listeners.delete(listener);
    if (!e.listeners.size && e.timer) { clearTimeout(e.timer); e.timer = undefined; }
  };
}

/** Zeitplan der Folge, auf die Browseruhr umgerechnet (`at`/`from` passen zu Date.now()). */
export function useSchedule(sid: string, active = true): RefreshSchedule | null {
  const sub = useCallback((cb: () => void) => active ? subscribe(sid, cb) : () => {}, [sid, active]);
  const entry = useSyncExternalStore(
    sub,
    () => entries.get(sid)?.data ?? null,
    () => null,
  );
  if (!entry || !active) return null;
  const off = entries.get(sid)?.offset ?? 0;
  const shift = (t: number | null) => t === null ? null : t + off;
  return {
    ...entry,
    now: entry.now + off,
    outline: entry.outline && { ...entry.outline, from: entry.outline.from + off, at: entry.outline.at + off },
    assess: {
      ...entry.assess,
      timerFrom: shift(entry.assess.timerFrom),
      timerAt: shift(entry.assess.timerAt),
      last: Object.fromEntries(Object.entries(entry.assess.last).map(([k, v]) => [k, v + off])),
    },
  };
}

function useNow(on: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

export function fmtWait(sec: number) {
  if (sec <= 3) return "gleich";
  if (sec < 90) return `in ${Math.ceil(sec)} s`;
  return `in ${Math.round(sec / 60)} min`;
}

/**
 * Der Kringel: füllt sich bis zur nächsten Aktualisierung, dreht sich, solange sie läuft.
 * Entweder Uhrzeiten (`from`/`at` in ms) oder ein fertiger Anteil samt Restsekunden.
 */
export function RefreshRing({ what, running = false, from, at, progress, remaining, label = true, idle = false, className = "", onRefresh }: {
  /** Klick auf den Kringel: sofort aktualisieren. Wirft bei Fehlern; die Meldung erscheint als Hinweis. */
  onRefresh?: () => Promise<unknown>;
  /** Was sich aktualisiert, für den Tooltip, z. B. „Die Einordnung“ */
  what: string;
  running?: boolean;
  from?: number;
  at?: number;
  progress?: number;
  remaining?: number;
  label?: boolean;
  /** Gerade ist nichts geplant, weil seit dem letzten Mal nichts dazugekommen ist: leerer Kringel */
  idle?: boolean;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const notify = useStore(x => x.notify);
  running ||= busy;
  const timed = from !== undefined && at !== undefined;
  const now = useNow(timed && !running);
  let p = progress ?? 0;
  let rest = remaining ?? 0;
  if (timed) {
    const span = Math.max(1, at - from);
    p = (now - from) / span;
    rest = Math.max(0, (at - now) / 1000);
  }
  p = Math.min(1, Math.max(0, p));
  const text = running ? "läuft" : idle ? "aktuell" : fmtWait(rest);
  const title = running ? `${what} wird gerade aktualisiert.` : idle ? `${what} ist auf dem Stand des Gesprächs.` : rest <= 3 ? `${what} aktualisiert sich gleich.` : `${what} aktualisiert sich ${fmtWait(rest).replace("in ", "in etwa ").replace(" s", " Sekunden").replace(" min", " Minuten")}.`;
  const r = 5.5;
  const c = 2 * Math.PI * r;
  const clickable = !!onRefresh && !running;
  const fullTitle = clickable ? `${title} Klicken, um jetzt zu aktualisieren.` : title;
  async function click() {
    if (!onRefresh || running) return;
    setBusy(true);
    try { await onRefresh(); } catch (error) { notify(error instanceof Error ? error.message : "Die Aktualisierung ist fehlgeschlagen."); }
    finally { setBusy(false); }
  }
  const Tag = onRefresh ? "button" : "span";
  return <Tag
    {...(onRefresh ? { type: "button" as const, onClick: () => void click(), disabled: running } : { role: "status" })}
    className={`inline-flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-ink-3 ${onRefresh ? "-mx-1 rounded-md px-1 hover:bg-fill hover:text-accent disabled:cursor-default disabled:hover:bg-transparent" : ""} ${className}`}
    title={fullTitle} aria-label={fullTitle}>
    <svg width="14" height="14" viewBox="0 0 14 14" className={running ? "animate-spin" : ""} aria-hidden>
      <circle cx="7" cy="7" r={r} fill="none" stroke="var(--line)" strokeWidth="2" />
      <circle
        cx="7" cy="7" r={r} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round"
        strokeDasharray={c} strokeDashoffset={running ? c * 0.7 : idle ? c : c * (1 - p)} opacity={idle && !running ? 0 : 1}
        transform="rotate(-90 7 7)" style={{ transition: running ? undefined : "stroke-dashoffset 0.5s linear" }}
      />
    </svg>
    {label && <span className="inline-block w-[3.6rem] text-left">{text}</span>}
  </Tag>;
}

/** Kopfzeile: Fortschritt bis zum nächsten Kontrollgang über die ganze Gliederung (in Gesprächszeit). */
export function ReviewRing({ sid, active }: { sid: string; active: boolean }) {
  const r = useSchedule(sid, active)?.review;
  if (!r) return null;
  const name = r.profile ? "Gesprächsstil" : "Gliederungsprüfung";
  const what = r.profile ? "Der Gesprächsstil" : "Die Gliederungsprüfung";
  return <span className="inline-flex shrink-0 items-center gap-1">
    <span aria-hidden>·</span>
    <span className="hidden xl:inline">{name}</span>
    <RefreshRing what={what} running={r.running} progress={r.done / r.every} remaining={Math.max(0, r.every - r.done)} onRefresh={async () => {
      const res = await fetch(`/api/sessions/${sid}/detail`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: "review" }) });
      const p = await res.json().catch(() => ({}));
      pollSchedule(sid);
      if (!res.ok) throw new Error(p.error || "Die Gliederungsprüfung ist fehlgeschlagen.");
      useStore.getState().notify("Gliederungsprüfung abgeschlossen.");
    }} />
  </span>;
}
