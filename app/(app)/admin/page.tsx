import { getSettings } from "@/lib/settings";
import { db } from "@/lib/db";
import { models, type Model } from "@/lib/model-router";
import { Card, SectionTitle } from "@/components/ui/controls";
import SessionProfiles from "./SessionProfiles";
import ModelPanel from "./ModelPanel";

export default function AdminPage() {
  const { profiles, routing, anthropicKey, useSubscription, useSubscriptionAux, checkQuality, subscriptionApiFallback } = getSettings();
  const sessions = db().prepare("SELECT id,title,json_extract(ai_profile,'$.name') profile FROM sessions WHERE source <> 'demo' ORDER BY created_at DESC")
    .all() as { id: string; title: string; profile: string | null }[];
  const recent = db().prepare(`
    SELECT stage, main_model, route, ok, at, paid_usd,
      json_extract(config, '$.routing.requested') requested,
      json_extract(config, '$.routing.brake') brake, json_extract(config, '$.attempt') attempt
    FROM ai_calls WHERE json_extract(config, '$.routing.requested') IS NOT NULL ORDER BY at DESC LIMIT 8
  `).all() as { stage: string; main_model: string; route: string; ok: number; at: string; paid_usd: number; requested: Model; brake: number; attempt: number }[];
  return <>
    <ModelPanel profiles={profiles ?? []} initial={routing ?? { version: 1, routes: {} }} hasKey={!!anthropicKey}
    defaults={{ useSubscription, useSubscriptionAux, checkQuality, subscriptionApiFallback }} />
    <section className="mx-auto max-w-[920px]">
      <SessionProfiles sessions={sessions.map(s => ({ ...s }))} profiles={profiles?.map(p => p.name) ?? []} />
      <SectionTitle aside="Seit Einführung der KI-Steuerung">Letzte Aufträge</SectionTitle>
      <Card className="overflow-x-auto">
        {!recent.length ? <p className="px-4 py-4 text-sm text-ink-2">Hier erscheinen Modellwahl, tatsächlich verwendetes Modell und Kosten nach dem ersten Auftrag.</p> :
          <table className="w-full whitespace-nowrap text-left text-xs">
            <thead className="text-ink-2"><tr>{["Zeit", "Aufgabe", "Gewählt", "Verwendet", "Zugang", "Bezahlt"].map(h => <th className="px-3 py-3" key={h}>{h}</th>)}</tr></thead>
            <tbody>{recent.map((row, i) => <tr key={i} className="border-t border-line">
              <td className="px-3 py-3">{new Date(row.at).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" })}</td>
              <td className="px-3">{row.stage}{!row.ok && <span className="text-bad"> · Fehler</span>}</td>
              <td className="px-3">{models[row.requested]}</td>
              <td className="px-3">{models[row.main_model as Model] || row.main_model || "–"}{row.brake ? " · Bremse" : ""}{row.attempt ? " · Ersatz" : ""}</td>
              <td className="px-3">{row.route}</td>
              <td className="px-3">{row.paid_usd.toFixed(4)} $</td>
            </tr>)}</tbody>
          </table>}
      </Card>
    </section>
  </>;
}
