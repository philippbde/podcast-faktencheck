"use client";
import { ArrowRight, BookOpen, Link2, Loader2, Radio } from "lucide-react";
import { useState } from "react";
import { useCheckThreshold } from "@/components/CheckLevel";
import { durationMinutes, estimateCheckCost, levelOf } from "@/lib/checklevels";

interface Episode {
  title: string;
  audioUrl: string;
  link: string | null;
  date: string | null;
  duration: string | null;
  description: string;
}

export function StartActions({ ready, profiles = [] }: { ready: boolean; profiles?: string[] }) {
  const [profile, setProfile] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [feed, setFeed] = useState<{ title: string; episodes: Episode[] } | null>(null);
  const [mode, setMode] = useState<"complete" | "follow">("complete");
  const [notes, setNotes] = useState("");
  const [showNotes, setShowNotes] = useState(false);
  const threshold = useCheckThreshold();
  const level = threshold === null ? null : levelOf(threshold);

  async function create(body: object) {
    setBusy(true);
    setErr(null);
    const res = await fetch("/api/sessions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, notes, profile }) });
    const data = await res.json();
    if (!res.ok) {
      setBusy(false);
      if (data.needsSettings) window.location.href = "/settings#claude";
      else setErr(data.error ?? "Fehler");
      return;
    }
    window.location.href = `/session/${data.id}`;
  }

  async function load(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim()) return;
    setBusy(true);
    setErr(null);
    setFeed(null);
    const res = await fetch("/api/feeds", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }) });
    const data = await res.json();
    setBusy(false);
    if (!res.ok) return setErr(data.error ?? "Fehler");
    if (data.kind === "audio") return create({ source: "episode", title: data.title, audioUrl: data.audioUrl, sourceUrl: data.sourceUrl ?? url, feedDate: data.date, feedDescription: data.description, mode });
    if (!data.episodes.length) return setErr("Im Feed wurden keine Folgen mit Audio gefunden.");
    setFeed(data);
  }

  return (
    <section className="mb-10" aria-label="Neue Folge">
      {profiles.length > 0 && <label className="mb-3 flex items-center gap-3 text-sm">KI-Profil
        <select className="field max-w-xs" value={profile} disabled={busy} onChange={e => setProfile(e.target.value)}>
          <option value="">Aktuelle KI-Steuerung</option>{profiles.map(p => <option key={p}>{p}</option>)}
        </select></label>}
      <div className="card">
        <div className="card-row flex-col items-stretch gap-3">
          <div>
            <div className="flex items-center gap-2 text-[13px] font-medium"><Link2 size={15} className="text-ink-2" /> Folge laden</div>
            <p className="mt-0.5 text-[12px] text-ink-2">Webseite, Apple Podcasts, RSS-Feed oder direkter Audio-Link.</p>
          </div>
          <form onSubmit={load} className="flex gap-2">
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" aria-label="Adresse der Folge oder des Feeds" className="field h-8" disabled={!ready} />
            <button disabled={busy || !ready || !url.trim()} className="btn btn-primary h-8 shrink-0">
              {busy ? <Loader2 size={14} className="animate-spin" /> : <ArrowRight size={14} />} Laden
            </button>
          </form>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <div className="seg" role="radiogroup" aria-label="Analyse">
              {(
                [
                  ["complete", "Vorab", "Ganze Folge vorab gliedern und prüfen"],
                  ["follow", "Beim Abspielen", "Gliederung und Faktenchecks folgen der Wiedergabe"],
                ] as const
              ).map(([k, label, title]) => (
                <button key={k} type="button" role="radio" aria-checked={mode === k} title={title} onClick={() => setMode(k)}>
                  {label}
                </button>
              ))}
            </div>
            {level && (
              <p className="text-[12px] text-ink-3" title={`${level.hint}, ${level.cost}`}>
                Automatisch prüfen: <span className="text-ink-2">{level.label}</span> · <a href="/settings#pruefen" className="hover:text-accent hover:underline">Ändern</a>
              </p>
            )}
          </div>
        </div>
        <div className="card-row">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[13px] font-medium"><Radio size={15} className="text-ink-2" /> Tab mithören</div>
            <p className="mt-0.5 text-[12px] text-ink-2">Einen Browser-Tab mit dem Podcast teilen (am besten in Chrome). Die Gliederung wächst beim Hören.</p>
          </div>
          <button disabled={busy || !ready} onClick={() => create({ source: "live" })} className="btn shrink-0">
            Mithören einrichten
          </button>
        </div>
        <div className={`card-row ${showNotes ? "flex-col items-stretch gap-2" : ""}`}>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[13px] font-medium"><BookOpen size={15} className="text-ink-2" /> Kontext zur Folge <span className="font-normal text-ink-3">optional</span></div>
            <p className="mt-0.5 text-[12px] text-ink-2">
              {showNotes
                ? "Sendung, Hosts, Webseite oder Shownotes. Eigene Hinweise lösen eine zusätzliche Recherche aus; Feed-Beschreibungen nutzt die App direkt. Gilt für die nächste Folge, später in der Folge unter „Kontext“ änderbar."
                : "Beim Mithören wird die Folge automatisch recherchiert. Webseite, Shownotes oder eigene Hinweise kannst du ergänzen."}
            </p>
          </div>
          {showNotes ? (
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              autoFocus
              aria-label="Kontext zur Folge"
              placeholder={"z. B. Name der Sendung und Folge\nhttps://… (Webseite oder Shownotes)"}
              className="field"
            />
          ) : (
            <button type="button" onClick={() => setShowNotes(true)} className="btn shrink-0">
              Hinzufügen
            </button>
          )}
        </div>
      </div>

      {err && <p role="alert" className="mt-3 px-4 text-[13px] text-bad">{err}</p>}

      {feed && (
        <>
          <h2 className="section-title">{feed.title} · Folge wählen</h2>
          <ul className="card scrollbar-thin max-h-[420px] overflow-y-auto">
            {feed.episodes.map((ep) => (
              <li key={ep.audioUrl} className="card-row p-0">
                <button
                  disabled={busy}
                  onClick={() => create({ source: "episode", title: `${feed.title}: ${ep.title}`, audioUrl: ep.audioUrl, sourceUrl: ep.link ?? url, feedDate: ep.date, feedDescription: ep.description, mode })}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:text-accent disabled:opacity-50"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">{ep.title}</span>
                    <span className="text-[12px] text-ink-3">
                      {ep.date ? new Date(ep.date).toLocaleDateString("de-DE") : ""}
                      {ep.duration ? ` · ${fmtDur(ep.duration)}` : ""}
                      {level && durationMinutes(ep.duration) ? ` · Prüfung bei API-Abrechnung ${estimateCheckCost(durationMinutes(ep.duration)!, level.t)}` : ""}
                    </span>
                  </span>
                  <ArrowRight size={14} className="shrink-0 text-ink-3" />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function fmtDur(d: string) {
  const m = durationMinutes(d);
  return m === null ? d : `${m} min`;
}
