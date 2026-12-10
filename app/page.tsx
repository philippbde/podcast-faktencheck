import { AlertTriangle, ArrowUpRight, BarChart3, Headphones, Loader2, Play, Settings, Sparkles } from "lucide-react";
import { claudeReady, getSettings } from "@/lib/settings";
import { HomeButtons } from "@/components/Overlays";
import { StartActions } from "@/components/StartActions";
import { listSessions } from "@/lib/db";
import { stats } from "@/lib/tree";
import { StatCounts, VerdictBar } from "@/components/Verdict";

export const dynamic = "force-dynamic";

export default function Home() {
  const sessions = listSessions();
  const st = getSettings();
  const ready = !!(claudeReady(st) && st.deepgramKey);
  const demo = sessions.find((x) => x.session.source === "demo")?.session;
  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 sm:py-16">
      <div className="mb-10 flex items-center gap-3">
        <span className="grid size-10 place-items-center rounded-xl bg-ink text-bg">
          <Sparkles size={18} />
        </span>
        <div>
          <h1 className="text-2xl font-semibold">Podcast-Faktencheck</h1>
          <p className="text-sm text-ink-2">Mithören, in Themen gliedern, Aussagen prüfen.</p>
        </div>
        <div className="ml-auto flex items-center gap-1">
          <HomeButtons />
        </div>
        <a href="/analytics" className="rounded-full p-2.5 text-ink-3 hover:bg-surface-2 hover:text-ink" title="Auswertung">
          <BarChart3 size={18} />
        </a>
        <a href="/settings" className="rounded-full p-2.5 text-ink-3 hover:bg-surface-2 hover:text-ink" title="Einstellungen">
          <Settings size={18} />
        </a>
      </div>

      <a href="/onboarding" className="mb-6 flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-5 py-4 hover:border-accent">
        <span><span className="block text-sm font-semibold">Neu hier? In vier Schritten zur ersten Folge.</span><span className="text-[13px] text-ink-2">Zugänge einrichten, Prüfumfang wählen und Ergebnisse verstehen.</span></span>
        <ArrowUpRight size={18} className="shrink-0 text-accent" />
      </a>

      {demo && (
        <a href={`/session/${demo.id}`} className="mb-4 flex items-center gap-4 rounded-2xl bg-ink px-5 py-4 text-bg transition hover:opacity-95">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-bg/15">
            <Headphones size={18} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold">Demo anhören – ohne Zugänge</span>
            <span className="block truncate text-[13px] text-bg/70">{demo.title}</span>
            <span className="mt-0.5 block text-[12px] text-bg/60">Ton starten – Transkript, Themen und Prüfergebnisse laufen mit.</span>
          </span>
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-bg text-ink">
            <Play size={15} fill="currentColor" />
          </span>
        </a>
      )}

      {!ready && (
        <a href="/settings" className="mb-4 flex items-center gap-3 rounded-2xl border border-warn/40 bg-warn/10 px-4 py-3 text-[13px] hover:border-warn">
          <AlertTriangle size={16} className="shrink-0 text-warn" />
          <span>
            <b>Noch nicht startklar:</b> Es fehlt der Zugang zu {[!claudeReady(st) && "Claude", !st.deepgramKey && "Deepgram"].filter(Boolean).join(" und ")}. Hier einrichten →
          </span>
        </a>
      )}

      <StartActions ready={ready} />

      <h2 className="mb-3 text-[13px] font-semibold text-ink-2">Verlauf</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        {sessions.map(({ session, topicCount, claimCount, verdicts }) => {
          const st = stats(verdicts);
          return (
            <a key={session.id} href={`/session/${session.id}`} className="group flex flex-col rounded-2xl border border-line bg-surface p-5 transition hover:-translate-y-0.5 hover:shadow-md">
              <div className="flex items-start justify-between gap-3">
                <h3 className="font-semibold">{session.title}</h3>
                <div className="flex shrink-0 items-center gap-2">
                  {session.source === "demo" && <span className="rounded-full bg-accent/10 px-2 py-0.5 text-[10px] font-semibold text-accent">Demo</span>}
                  <ArrowUpRight size={16} className="text-ink-3 group-hover:text-ink" />
                </div>
              </div>
              <p className="mt-1 line-clamp-2 text-[13px] text-ink-2">
                {session.status === "running" ? (
                  <span className="inline-flex items-center gap-1.5 text-accent">
                    <Loader2 size={12} className="animate-spin" /> {session.progress || "Läuft …"}
                  </span>
                ) : session.status === "error" ? (
                  <span className="text-bad">{session.progress || "Abgebrochen"}</span>
                ) : (
                  session.summary
                )}
              </p>
              <VerdictBar st={st} className="mt-4" />
              <div className="mt-2 flex items-center justify-between text-xs text-ink-3">
                <span>
                  {topicCount} Themen · {claimCount} Aussagen · {new Date(session.createdAt).toLocaleDateString("de-DE")}
                </span>
                <StatCounts st={st} />
              </div>
            </a>
          );
        })}
      </div>
    </div>
  );
}

