import { ChevronRight, Headphones, Loader2, Play, X } from "lucide-react";
import Link from "next/link";
import { claudeReady, getSettings } from "@/lib/settings";
import { ActivityButton } from "@/components/Overlays";
import { StartActions } from "@/components/StartActions";
import { listSessions } from "@/lib/db";
import { stats } from "@/lib/tree";
import { StatCounts, VerdictBar } from "@/components/Verdict";
import { Attention, PageHeader } from "@/components/ui/controls";

export const dynamic = "force-dynamic";

export default async function Home({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q = "" } = await searchParams;
  const all = listSessions();
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const sessions = terms.length ? all.filter(({ session }) => terms.every((t) => `${session.title} ${session.summary ?? ""}`.toLowerCase().includes(t))) : all;
  const st = getSettings();
  const aiReady = claudeReady(st) && claudeReady(st, "Gliederung");
  const ready = !!(aiReady && st.deepgramKey);
  const missing = [!aiReady && "Claude", !st.deepgramKey && "Deepgram"].filter(Boolean).join(" und ");
  const demo = all.find((x) => x.session.source === "demo")?.session;
  return (
    <div className="mx-auto max-w-[760px]">
      <PageHeader title="Folgen" subtitle="Mithören, in Themen gliedern, Aussagen prüfen." actions={<ActivityButton />} />

      {!ready && (
        <a href={!aiReady ? "/settings#claude" : "/settings#transkription"} className="card mb-3 flex items-center gap-3 px-4 py-3 hover:bg-surface-2/50">
          <Attention title="Nicht startklar" />
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium">Noch nicht startklar</span>
            <span className="block text-[12px] text-ink-2">Es fehlt der Zugang zu {missing}. Die Demo läuft auch ohne.</span>
          </span>
          <span className="text-[13px] text-accent">Einrichten</span>
          <ChevronRight size={14} className="text-ink-3" />
        </a>
      )}

      {demo && !terms.length && (
        <Link href={`/session/${demo.id}`} className="card mb-3 flex items-center gap-3 px-4 py-3 hover:bg-surface-2/50">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent/12 text-accent">
            <Headphones size={16} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-medium">Demo anhören, ohne Zugänge</span>
            <span className="block truncate text-[12px] text-ink-2">{demo.title} · Transkript, Themen und Prüfergebnisse laufen mit.</span>
          </span>
          <span className="grid size-7 shrink-0 place-items-center rounded-full bg-accent text-white">
            <Play size={12} fill="currentColor" />
          </span>
        </Link>
      )}

      {!terms.length && (
        <>
          <h2 className="section-title">Neue Folge</h2>
          <StartActions profiles={st.profiles?.map(p => p.name)} ready={ready} />
        </>
      )}

      <h2 className="section-title flex items-baseline justify-between">
        <span>{terms.length ? `Treffer für „${q}“` : "Verlauf"}</span>
        {terms.length > 0 && (
          <Link href="/" className="inline-flex items-center gap-1 text-[12px] font-normal text-ink-3 hover:text-ink">
            <X size={12} /> Suche aufheben
          </Link>
        )}
      </h2>
      {sessions.length === 0 ? (
        <p className="card px-4 py-6 text-center text-[13px] text-ink-3">{terms.length ? "Keine Folge gefunden." : "Noch keine Folgen."}</p>
      ) : (
        <ul className="card">
          {sessions.map(({ session, topicCount, claimCount, verdicts }) => {
            const s = stats(verdicts);
            return (
              <li key={session.id} className="card-row p-0">
                <Link href={`/session/${session.id}`} className="group flex w-full items-center gap-4 px-4 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-[13px] font-medium">{session.title}</span>
                      {session.source === "demo" && <span className="shrink-0 rounded-[5px] bg-accent/12 px-1.5 py-px text-[10px] font-semibold text-accent">Demo</span>}
                    </span>
                    <span className="mt-0.5 block truncate text-[12px] text-ink-2">
                      {session.status === "running" ? (
                        <span className="inline-flex items-center gap-1.5 text-accent">
                          <Loader2 size={11} className="animate-spin" /> {session.progress || "Läuft …"}
                        </span>
                      ) : session.status === "error" ? (
                        <span className="text-bad">{session.progress || "Abgebrochen"}</span>
                      ) : (
                        session.summary || `${topicCount} Themen · ${claimCount} Aussagen`
                      )}
                    </span>
                  </span>
                  <span className="hidden w-28 shrink-0 sm:block" title={`${topicCount} Themen · ${claimCount} Aussagen`}>
                    <VerdictBar st={s} />
                    <span className="mt-1.5 flex items-center justify-between text-[11px] text-ink-3 tabular-nums">
                      <span>{new Date(session.createdAt).toLocaleDateString("de-DE", { day: "numeric", month: "short" })}</span>
                      <StatCounts st={{ ...s, ok: 0, open: 0, unsup: 0, notCheckable: 0 }} className="gap-1.5 text-[11px]" />
                    </span>
                  </span>
                  <ChevronRight size={14} className="shrink-0 text-ink-3 group-hover:text-ink" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
