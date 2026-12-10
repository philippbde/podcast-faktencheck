import { AlertTriangle, ArrowUpRight, Loader2, Settings, Sparkles } from "lucide-react";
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
        <a href="/settings" className="rounded-full p-2.5 text-ink-3 hover:bg-surface-2 hover:text-ink" title="Einstellungen">
          <Settings size={18} />
        </a>
      </div>

      <a href="/onboarding" className="mb-6 flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-5 py-4 hover:border-accent">
        <span><span className="block text-sm font-semibold">Neu hier? In vier Schritten zur ersten Folge.</span><span className="text-[13px] text-ink-2">Zugänge einrichten, Prüfumfang wählen und Ergebnisse verstehen.</span></span>
        <ArrowUpRight size={18} className="shrink-0 text-accent" />
      </a>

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
                <ArrowUpRight size={16} className="shrink-0 text-ink-3 group-hover:text-ink" />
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

