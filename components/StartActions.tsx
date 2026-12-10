"use client";
import { ArrowRight, BookOpen, Link2, Loader2, Radio } from "lucide-react";
import Link from "next/link";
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

export function StartActions({ ready }: { ready: boolean }) {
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
    const res = await fetch("/api/sessions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, notes }) });
    const data = await res.json();
    if (!res.ok) {
      setBusy(false);
      if (data.needsSettings) window.location.href = "/settings";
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

  const card = "rounded-2xl border border-line bg-surface p-5";
  return (
    <div className="mb-12 grid gap-3 sm:grid-cols-2">
      <div className={`${card} flex flex-col`}>
        <div className="mb-2 flex items-center gap-2 font-semibold">
          <Radio size={18} /> Live mithören
        </div>
        <p className="text-[13px] text-ink-2">Einen Browser-Tab (z. B. Spotify Web, YouTube, ARD Audiothek) teilen – die Gliederung wächst beim Hören. Am besten in Chrome.</p>
        <button
          disabled={busy || !ready}
          onClick={() => create({ source: "live" })}
          className="mt-4 inline-flex items-center gap-2 self-start rounded-full bg-ink px-4 py-2 text-[13px] font-medium text-bg disabled:opacity-40"
        >
          Neue Live-Session <ArrowRight size={14} />
        </button>
      </div>

      <div className={card}>
        <div className="mb-2 flex items-center gap-2 font-semibold">
          <Link2 size={18} /> Episode laden
        </div>
        <form onSubmit={load} className="flex gap-2">
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="Webseite, Apple Podcasts, RSS oder MP3"
            className="min-w-0 flex-1 rounded-full border border-line bg-bg px-3.5 py-2 text-[13px] outline-none focus:border-accent"
            disabled={!ready}
          />
          <button disabled={busy || !ready || !url.trim()} className="inline-flex items-center gap-1.5 rounded-full bg-ink px-4 py-2 text-[13px] font-medium text-bg disabled:opacity-40">
            {busy ? <Loader2 size={14} className="animate-spin" /> : <ArrowRight size={14} />}
          </button>
        </form>
        <div className="mt-3 flex gap-1 rounded-full bg-surface-2 p-0.5 text-xs">
          {(
            [
              ["complete", "Komplett analysieren", "Ganze Folge vorab gliedern und prüfen"],
              ["follow", "Mitlaufen", "Gliederung wächst, während du die Folge abspielst"],
            ] as const
          ).map(([k, label, title]) => (
            <button key={k} type="button" title={title} onClick={() => setMode(k)} className={`flex-1 rounded-full px-3 py-1.5 font-medium ${mode === k ? "bg-surface text-ink shadow-sm" : "text-ink-3"}`}>
              {label}
            </button>
          ))}
        </div>
        {level && (
          <p className="mt-3 text-xs text-ink-3">
            Automatisch geprüft wird: <span className="font-medium text-ink-2">{level.label}</span> ({level.hint}, {level.cost}).{" "}
            <Link href="/settings" className="underline hover:text-accent">Ändern</Link>
          </p>
        )}
      </div>

      <div className="sm:col-span-2">
        {showNotes ? (
          <div className={card}>
            <div className="mb-1 flex items-center gap-2 text-[13px] font-semibold">
              <BookOpen size={15} /> Kontext zur Folge <span className="font-normal text-ink-3">(optional)</span>
            </div>
            <p className="mb-2 text-xs text-ink-3">Name der Sendung, Link zur Webseite oder Shownotes, Namen der Hosts – Mit eigenen Hinweisen beauftragst du eine zusätzliche Recherche. Vorhandene Folgenbeschreibungen aus dem Feed nutzt die App direkt.</p>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              placeholder={"z. B. Name der Sendung und Folge\nhttps://… (Webseite oder Shownotes)"}
              className="w-full rounded-xl border border-line bg-bg px-3.5 py-2.5 text-[13px] outline-none focus:border-accent"
            />
            <p className="mt-1 text-xs text-ink-3">Gilt für die nächste Folge, die du oben startest. Später jederzeit in der Folge unter „Kontext“ änderbar.</p>
          </div>
        ) : (
          <button type="button" onClick={() => setShowNotes(true)} className="inline-flex items-center gap-1.5 text-[13px] text-ink-3 hover:text-ink">
            <BookOpen size={14} /> Kontext zur Folge mitgeben (Webseite, Shownotes, Notizen) …
          </button>
        )}
      </div>

      {err && <p className="text-[13px] text-bad sm:col-span-2">{err}</p>}

      {feed && (
        <div className={`${card} sm:col-span-2`}>
          <div className="mb-3 text-[13px] font-semibold">{feed.title} – Folge wählen</div>
          <ul className="max-h-[420px] divide-y divide-line overflow-y-auto">
            {feed.episodes.map((ep) => (
              <li key={ep.audioUrl}>
                <button
                  disabled={busy}
                  onClick={() => create({ source: "episode", title: `${feed.title}: ${ep.title}`, audioUrl: ep.audioUrl, sourceUrl: ep.link ?? url, feedDate: ep.date, feedDescription: ep.description, mode })}
                  className="flex w-full items-center gap-3 px-1 py-2.5 text-left hover:text-accent disabled:opacity-50"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium">{ep.title}</span>
                    <span className="text-xs text-ink-3">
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
        </div>
      )}
    </div>
  );
}

function fmtDur(d: string) {
  const m = durationMinutes(d);
  return m === null ? d : `${m} min`;
}
