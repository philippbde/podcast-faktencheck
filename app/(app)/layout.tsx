import { Sidebar } from "@/components/ui/Sidebar";
import { loginWarning } from "@/lib/claude-cli";
import { resumePaused } from "@/lib/pipeline";
import { claudeReady, getSettings } from "@/lib/settings";

// Status der Zugänge kommt bei jedem Aufruf frisch aus den Einstellungen.
export const dynamic = "force-dynamic";

/** Rahmen für Folgen, Anleitung, Auswertung und Einstellungen: schwebende Seitenleiste links, Inhalt rechts. */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const st = getSettings();
  resumePaused();
  const subscription = st.useSubscription || (st.useSubscriptionAux ?? st.useSubscription);
  return (
    <div className="min-h-screen md:flex">
      <Sidebar status={{ claude: !!claudeReady(st), deepgram: !!st.deepgramKey, login: subscription ? await loginWarning() : undefined }} />
      <main className="min-w-0 flex-1 px-4 pt-6 pb-16 sm:px-8 md:pt-10 lg:px-12">{children}</main>
    </div>
  );
}
