"use client";
import { AudioLines, BarChart3, BookOpen, Keyboard, KeyRound, Library, ListChecks, Monitor, PanelLeft, Search, SlidersHorizontal, Sparkles, X } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Attention } from "./controls";

export interface SidebarStatus {
  /** Claude ist erreichbar (Abo oder API-Key). */
  claude: boolean;
  /** Deepgram-Key ist hinterlegt. */
  deepgram: boolean;
  /** Hinweis, wenn die Claude-Anmeldung bald abläuft */
  login?: string;
}

interface Item {
  href: string;
  label: string;
  icon: ReactNode;
  /** Suchbegriffe für das Suchfeld */
  keywords: string;
  /** Statuszeile unter dem Eintrag, wenn etwas fehlt */
  problem?: string;
  /** Abschnitt der Einstellungsseite (Hash) */
  section?: string;
}

/** Abschnitte der Einstellungsseite, in Reihenfolge der Seitenleiste. */
export const SETTINGS_SECTIONS = ["allgemein", "claude", "openai", "transkription", "pruefen", "tastatur"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

function subscribeHash(cb: () => void) {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
}
/** Aktueller Abschnitt der Einstellungsseite aus dem Hash (#claude …). */
export function useSettingsSection(): SettingsSection {
  const hash = useSyncExternalStore(subscribeHash, () => window.location.hash.slice(1), () => "");
  return (SETTINGS_SECTIONS as readonly string[]).includes(hash) ? (hash as SettingsSection) : "allgemein";
}

const ic = { size: 17, strokeWidth: 1.75 };

function groups(status: SidebarStatus): { title?: string; items: Item[] }[] {
  return [
    {
      items: [
        { href: "/", label: "Folgen", icon: <Library {...ic} />, keywords: "start verlauf episoden podcast demo neue folge rss live" },
        { href: "/onboarding", label: "Erste Schritte", icon: <BookOpen {...ic} />, keywords: "anleitung hilfe einrichtung onboarding" },
      ],
    },
    {
      title: "Auswerten",
      items: [{ href: "/analytics", label: "Auswertung", icon: <BarChart3 {...ic} />, keywords: "analytics kosten qualität aufrufe testmenge" }],
    },
    {
      title: "Administration",
      items: [
        { href: "/admin/comparison", label: "Modellvergleich", icon: <ListChecks {...ic} />, keywords: "benchmark schattenbetrieb dubletten" },
        { href: "/admin", label: "KI-Steuerung", icon: <SlidersHorizontal {...ic} />, keywords: "admin modellzuordnung decisions llm entscheidungen ki schattenbetrieb modell openai gemini ollama" },
      ],
    },
    {
      title: "Einstellungen",
      items: [
        { href: "/settings#allgemein", section: "allgemein", label: "Allgemein", icon: <Monitor {...ic} />, keywords: "darstellung design hell dunkel schwarz warm transkriptbreite bewegung" },
        {
          href: "/settings#claude",
          section: "claude",
          label: "Claude-Zugang",
          icon: <Sparkles {...ic} />,
          keywords: "abo api anthropic key modus ausweichweg",
          problem: status.claude ? status.login : "Nicht eingerichtet",
        },
        { href: "/settings#openai", section: "openai", label: "OpenAI", icon: <KeyRound {...ic} />, keywords: "openai key decisions gpt luna" },
        {
          href: "/settings#transkription",
          section: "transkription",
          label: "Transkription",
          icon: <AudioLines {...ic} />,
          keywords: "deepgram key sprechererkennung",
          problem: status.deepgram ? undefined : "Key fehlt",
        },
        { href: "/settings#pruefen", section: "pruefen", label: "Prüfen", icon: <ListChecks {...ic} />, keywords: "prüfstufe prüfqualität gründlich sonnet opus automatisch" },
        { href: "/settings#tastatur", section: "tastatur", label: "Tastenkürzel", icon: <Keyboard {...ic} />, keywords: "tasten kürzel shortcuts" },
      ],
    },
  ];
}

/** Schwebende, leicht getönte Seitenleiste für Folgen, Anleitung, Auswertung und Einstellungen. */
export function Sidebar({ status }: { status: SidebarStatus }) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);
  return (
    <>
      {/* Schmale Fenster: Leiste oben, Seitenleiste als Schublade */}
      <div className="toolbar sticky top-0 z-30 flex h-12 items-center gap-2 px-3 md:hidden">
        <button className="tool" onClick={() => setOpen(true)} aria-label="Seitenleiste öffnen" aria-expanded={open}>
          <PanelLeft size={18} strokeWidth={1.75} />
        </button>
        <span className="flex items-center gap-2 text-[13px] font-semibold">
          <Image src="/logo.svg" alt="" width={24} height={24} />
          Faktencheck
        </span>
      </div>
      {open && (
        <div className="fixed inset-0 z-50 bg-black/25 md:hidden" onClick={() => setOpen(false)}>
          <div className="h-full w-[min(300px,86vw)] p-2" onClick={(e) => e.stopPropagation()}>
            <Panel status={status} onClose={() => setOpen(false)} />
          </div>
        </div>
      )}
      <div className="sticky top-0 hidden h-screen w-[264px] shrink-0 p-2.5 md:block">
        <Panel status={status} />
      </div>
    </>
  );
}

function Panel({ status, onClose }: { status: SidebarStatus; onClose?: () => void }) {
  const pathname = usePathname();
  const section = useSettingsSection();
  const router = useRouter();
  const [q, setQ] = useState("");
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const all = groups(status);
  const shown = all
    .map((g) => ({ ...g, items: g.items.filter((it) => terms.every((t) => `${it.label} ${it.keywords}`.toLowerCase().includes(t))) }))
    .filter((g) => g.items.length);
  const first = shown[0]?.items[0];

  // Erst nach dem Klick schließen, sonst folgt der Browser dem entfernten Link nicht mehr
  const chosen = () => {
    setQ("");
    if (onClose) setTimeout(onClose, 0);
  };

  const isActive = (it: Item) => (it.section ? pathname === "/settings" && section === it.section : pathname === it.href);

  return (
    <nav aria-label="Navigation" className="flex h-full flex-col overflow-hidden rounded-[14px] border border-line/70 bg-sidebar shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
      <div className="flex items-center gap-2 p-2.5 pb-1">
        <form
          role="search"
          className="search-field flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            // Enter: erster passender Eintrag, sonst Folgen nach dem Begriff durchsuchen
            if (first && terms.length) window.location.assign(first.href);
            else router.push(q.trim() ? `/?q=${encodeURIComponent(q.trim())}` : "/");
            chosen();
          }}
        >
          <Search size={14} className="shrink-0" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Suchen" aria-label="Seiten, Einstellungen und Folgen suchen" />
        </form>
        {onClose && (
          <button className="tool" onClick={onClose} aria-label="Seitenleiste schließen">
            <X size={16} />
          </button>
        )}
      </div>

      <div className="flex items-center gap-2.5 px-4 pt-3 pb-2">
        <Image src="/logo.svg" alt="" width={36} height={36} className="shrink-0" />
        <span className="min-w-0 leading-tight">
          <span className="block text-[14px] font-semibold">Faktencheck</span>
          <span className="block text-[12px] text-ink-3">Lokal auf diesem Mac</span>
        </span>
      </div>

      <div className="scrollbar-thin flex-1 overflow-y-auto px-2.5 pb-3">
        {shown.map((g, gi) => (
          <div key={gi} className="mt-3">
            {g.title && <div className="px-2.5 pb-1 text-[12px] font-medium text-ink-3">{g.title}</div>}
            <ul className="space-y-0.5">
              {g.items.map((it) => {
                const active = isActive(it);
                const cls = `flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-[13.5px] ${active ? "bg-ink/[0.08] font-medium text-ink" : "text-ink hover:bg-ink/[0.04]"}`;
                const body = (
                  <>
                    <span className={active ? "text-ink" : "text-ink-2"}>{it.icon}</span>
                    <span className="min-w-0 flex-1 leading-tight">
                      <span className="block truncate">{it.label}</span>
                      {it.problem && <span className="block text-[11.5px] font-normal text-warn">{it.problem}</span>}
                    </span>
                    {it.problem && <Attention title={it.problem} />}
                  </>
                );
                return (
                  <li key={it.href}>
                    {/* Einstellungsabschnitte per Hash: normaler Link, damit hashchange feuert */}
                    {it.section ? (
                      <a href={it.href} aria-current={active ? "page" : undefined} className={cls} onClick={chosen}>
                        {body}
                      </a>
                    ) : (
                      <Link href={it.href} aria-current={active ? "page" : undefined} className={cls} onClick={chosen}>
                        {body}
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        {terms.length > 0 && (
          <button className="mt-3 w-full rounded-lg px-2.5 py-2 text-left text-[13px] text-accent hover:bg-ink/[0.04]" onClick={() => (router.push(`/?q=${encodeURIComponent(q.trim())}`), chosen())}>
            Folgen nach „{q.trim()}“ durchsuchen
          </button>
        )}
      </div>
      {process.env.APP_VERSION && (
        <div className="shrink-0 truncate px-5 py-2 font-mono text-[11px] text-ink-3"
          title={`Version ${process.env.APP_VERSION} · + steht für lokale Änderungen`}>
          {process.env.APP_VERSION}
        </div>
      )}
    </nav>
  );
}
