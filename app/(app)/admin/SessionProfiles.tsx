"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Card, SectionTitle } from "@/components/ui/controls";

export default function SessionProfiles({ sessions, profiles }: {
  sessions: { id: string; title: string; profile: string | null }[]; profiles: string[];
}) {
  const [id, select] = useState(sessions[0]?.id);
  const [name, choose] = useState("");
  const [status, show] = useState("");
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  if (!sessions.length || (!profiles.length && !sessions.some(s => s.profile))) return null;
  async function apply() {
    setBusy(true);
    try {
      const res = await fetch("/api/sessions/" + encodeURIComponent(id) + "/profile", {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }),
      });
      if (!res.ok) throw Error();
      show("Für neue Aufträge dieser Folge übernommen.");
      router.refresh();
    } catch { show("Profilwechsel fehlgeschlagen."); }
    finally { setBusy(false); }
  }
  return <section>
    <SectionTitle>Profil einer bestehenden Folge wechseln</SectionTitle>
    <Card className="space-y-2 p-4 text-[13px]">
      <select aria-label="Bestehende Folge" className="field" disabled={busy} value={id} onChange={e => { select(e.target.value); show(""); }}>
        {sessions.map(s => <option key={s.id} value={s.id}>{s.title} · {s.profile || "Globale Auswahl"}</option>)}
      </select>
      <div className="flex flex-wrap gap-2">
        <select className="field min-w-0 flex-1" aria-label="Neues Profil" disabled={busy} value={name} onChange={e => { choose(e.target.value); show(""); }}>
          <option value="">Globale Auswahl</option>{profiles.map(p => <option key={p}>{p}</option>)}
        </select>
        <button className="btn" disabled={busy} onClick={apply}>Profil wechseln</button>
      </div>
      <p role="status">{status}</p>
    </Card>
  </section>;
}
