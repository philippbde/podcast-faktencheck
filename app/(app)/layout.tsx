import { Sidebar } from "@/components/ui/Sidebar";
import { claudeReady, getSettings } from "@/lib/settings";

// Status der Zugänge kommt bei jedem Aufruf frisch aus den Einstellungen.
export const dynamic = "force-dynamic";

/** Rahmen für Folgen, Anleitung, Auswertung und Einstellungen: schwebende Seitenleiste links, Inhalt rechts. */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  const st = getSettings();
  return (
    <div className="min-h-screen md:flex">
      <Sidebar status={{ claude: !!claudeReady(st), deepgram: !!st.deepgramKey }} />
      <main className="min-w-0 flex-1 px-4 pt-6 pb-16 sm:px-8 md:pt-10 lg:px-12">{children}</main>
    </div>
  );
}
