import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { getSettings } from "./settings";
import { fmtTime, speakerRun } from "./tree";
import type { Snapshot, Source, Verdict } from "./types";

/** Gliederung: Haiku (sehr günstig, läuft oft). Faktencheck: Sonnet, wahlweise Opus. */
export const MODEL_STRUCTURE = "claude-haiku-5-5";
export const MODEL_CHECK_THOROUGH = "claude-opus-5-5";
export const MODEL_CHECK_FAST = "claude-sonnet-5-5";
const checkModel = () => (getSettings().checkQuality === "thorough" ? MODEL_CHECK_THOROUGH : MODEL_CHECK_FAST);

/** Bei einer Ablehnung durch Sicherheitsfilter springt die API selbst auf ein passendes Modell um. */
const FALLBACK = { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const };

const PRICES: Record<string, [number, number, number]> = {
  // input, output, cache read ($ pro 1M Tokens)
  "claude-haiku-5-5": [0.1, 0.5, 0.01],
  "claude-sonnet-5-5": [2, 10, 0.1],
  "claude-sonnet-5": [2, 10, 0.2],
  "claude-opus-5-5": [4, 20, 0.2],
  "claude-opus-5": [5, 25, 0.5],
  "claude-opus-4-8": [5, 25, 0.5],
};

export function client() {
  const key = getSettings().anthropicKey;
  if (!key) throw new Error("Kein Anthropic-API-Key hinterlegt (Einstellungen).");
  return new Anthropic({ apiKey: key, maxRetries: 3, timeout: 5 * 60_000 });
}

/** Verbrauch eines API-Aufrufs, aufgeteilt in Tokens (Claude) und Websuchen. */
export interface Spend {
  model: string;
  tokens: number;
  tokensUsd: number;
  searches: number;
  searchUsd: number;
}

function spendOf(model: string, u: Anthropic.Beta.BetaUsage): Spend {
  const [i, o, cr] = PRICES[model] ?? PRICES[MODEL_CHECK_THOROUGH];
  const cw = u.cache_creation_input_tokens ?? 0;
  const input = (u.input_tokens ?? 0) + cw * 1.25;
  const searches = u.server_tool_use?.web_search_requests ?? 0;
  return {
    model,
    tokens: (u.input_tokens ?? 0) + cw + (u.cache_read_input_tokens ?? 0) + (u.output_tokens ?? 0),
    tokensUsd: (input * i + (u.output_tokens ?? 0) * o + (u.cache_read_input_tokens ?? 0) * cr) / 1e6,
    searches,
    searchUsd: searches * 0.01,
  };
}

// ---------------------------------------------------------------- Gliederung

const ClaimTypeZ = z.enum(["statistic", "historical", "scientific", "quote", "legal", "opinion", "forecast"]);

const AnalysisZ = z.object({
  new_topics: z.array(z.object({ ref: z.string(), title: z.string(), summary: z.string() })),
  new_aspects: z.array(z.object({ ref: z.string(), topic: z.string(), title: z.string(), summary: z.string() })),
  claims: z.array(
    z.object({
      aspect: z.string(),
      segment_id: z.string(),
      text: z.string(),
      quote: z.string(),
      type: ClaimTypeZ,
      checkworthiness: z.number(),
    }),
  ),
  renames: z.array(z.object({ id: z.string(), title: z.string() })),
  summaries: z.array(z.object({ id: z.string(), summary: z.string() })),
  merge_topics: z.array(z.object({ from: z.string(), into: z.string() })),
  move_aspects: z.array(z.object({ aspect: z.string(), topic: z.string() })),
  speaker_names: z.array(z.object({ speaker_id: z.string(), name: z.string() })),
  speaker_matches: z.array(z.object({ speaker_id: z.string(), same_as: z.string() })),
  episode_summary: z.string().nullable(),
  episode_title: z.string().nullable(),
});
export type Analysis = z.infer<typeof AnalysisZ>;

const STRUCTURE_SYSTEM = `Du gliederst Podcast-Gespräche für einen Faktencheck. Die Hörer sehen eine Hierarchie: Thema → Aspekt → überprüfbare Aussage („Fakt“).

Du bekommst die bisherige Gliederung (mit festen IDs) und ein neues Stück Transkript. Du gibst nur Änderungen zurück; bestehende IDs bleiben gültig.

Regeln:
- Alles, was du schreibst, ist Deutsch, auch wenn der Podcast englisch ist. "quote" bleibt im Originalwortlaut.
- Themen sind breit (3–8 pro Folge, z. B. „Energie & Strompreise“), Aspekte sind konkrete Unterfragen (2–5 pro Thema). Ordne Neues bevorzugt bestehenden Themen und Aspekten zu; lege nur bei wirklich neuem Gegenstand etwas an.
- Neue Themen/Aspekte bekommen eine kurze Referenz (T1, A1, …), auf die du dich in derselben Antwort beziehen darfst. Sonst verweist du mit der bestehenden ID.
- Fakten: nur Aussagen, die man mit öffentlichen Quellen prüfen könnte oder die als Tatsache behauptet werden – Zahlen, Ereignisse, Studienergebnisse, Zitate, Rechtslage. Formuliere sie eigenständig verständlich (wer, was, wann), ein Satz. Meinungen und Prognosen nur aufnehmen, wenn sie als Tatsache auftreten, und dann als "opinion"/"forecast" markieren. Keine Doppelungen zu bereits erfassten Fakten.
- checkworthiness (0–1): wie relevant und überraschend/strittig die Aussage ist und ob sie sich lohnt zu prüfen. Allgemeinwissen und Nebensächliches niedrig.
- segment_id: die ID des Transkript-Abschnitts, in dem die Aussage fällt.
- Zusammenfassungen: 1–2 Sätze, aktualisiere sie (summaries) für Themen/Aspekte, die sich durch das neue Stück verändert haben.
- renames/merge_topics/move_aspects nur, wenn die Gliederung dadurch klar besser wird – sie sollte für Hörer stabil wirken.
- speaker_names: nur wenn sich jemand eindeutig vorstellt, namentlich angesprochen wird oder der <kontext_zur_folge> die Zuordnung klar macht (z. B. Moderator der Sendung).
- speaker_matches: Nach einer Pause in der Aufnahme vergibt die Spracherkennung neue Sprecher-IDs, auch für Personen, die vorher schon gesprochen haben. Gibt es einen Block <stimmen_nach_pause>, ordne jede dort genannte neue Stimme (speaker_id) einem früheren Sprecher (same_as) zu – aber nur, wenn es klar ist: gleicher Name oder gleiche Anrede, gleiche Rolle (Moderation stellt Fragen, Gast antwortet), direkte Fortsetzung desselben Gedankens. Im Zweifel weglassen. Ohne diesen Block ein leeres Array.
- Gibt es einen <kontext_zur_folge>, nutze ihn für die korrekte Schreibweise von Namen und Begriffen und zur Einordnung – Fakten stammen aber immer aus dem Transkript, nie aus dem Kontext.
- episode_summary: 2–3 Sätze über die ganze Folge bisher, nur wenn es sich spürbar geändert hat; sonst null. episode_title: nur wenn noch keiner gesetzt ist und das Thema klar ist; sonst null.`;

/** Neue Stimmen aus „Weiter mithören“, die noch keinem früheren Sprecher zugeordnet sind. */
function voicesBlock(s: Snapshot): string {
  const sid = s.session.id;
  const said = (id: string) => s.segments.filter((x) => x.speakerId === id);
  const open = s.speakers.filter((sp) => speakerRun(sid, sp.id) && sp.guess == null && said(sp.id).length);
  if (!open.length) return "";
  const sample = (id: string) =>
    [...said(id)]
      .sort((a, b) => b.text.length - a.text.length)
      .slice(0, 2)
      .map((x) => `„${x.text.slice(0, 160)}“`)
      .join(" ");
  const line = (sp: Snapshot["speakers"][number]) => `- ${sp.id}: ${sp.name ?? sp.label} – ${sample(sp.id) || "(noch nichts gesagt)"}`;
  const earlier = s.speakers.filter((sp) => !open.includes(sp));
  return [
    "\n<stimmen_nach_pause>",
    "Neue Stimmen nach der Pause:",
    ...open.map(line),
    "Frühere Sprecher:",
    ...(earlier.length ? earlier.map(line) : ["(keine)"]),
    "</stimmen_nach_pause>",
  ].join("\n");
}

function treeForPrompt(s: Snapshot): string {
  if (!s.topics.length) return "(noch leer)";
  const lines: string[] = [];
  for (const t of [...s.topics].sort((a, b) => a.position - b.position)) {
    lines.push(`Thema ${t.id}: ${t.title} — ${t.summary}`);
    for (const a of s.aspects.filter((x) => x.topicId === t.id)) {
      lines.push(`  Aspekt ${a.id}: ${a.title} — ${a.summary}`);
      for (const c of s.claims.filter((x) => x.aspectId === a.id)) lines.push(`    • ${c.text.slice(0, 140)}`);
    }
  }
  return lines.join("\n");
}

export async function analyzeChunk(
  s: Snapshot,
  segs: { id: string; speakerId: string; start: number; text: string }[],
  context: { id: string; speakerId: string; start: number; text: string }[],
  final: boolean,
): Promise<{ analysis: Analysis; cost: Spend[] }> {
  const sp = (id: string) => {
    const x = s.speakers.find((y) => y.id === id);
    return x ? `${x.name ?? x.label} [${x.id}]` : id;
  };
  const fmt = (x: (typeof segs)[number]) => `[${x.id} · ${fmtTime(x.start)}] ${sp(x.speakerId)}: ${x.text}`;
  const user = [
    `Folge: ${s.session.title}`,
    `Bisherige Folgen-Zusammenfassung: ${s.session.summary || "(keine)"}`,
    contextBlock(s),
    `\n<gliederung>\n${treeForPrompt(s)}\n</gliederung>`,
    voicesBlock(s),
    context.length ? `\n<vorher_zum_kontext>\n${context.map(fmt).join("\n")}\n</vorher_zum_kontext>` : "",
    segs.length ? `\n<neues_transkript>\n${segs.map(fmt).join("\n")}\n</neues_transkript>` : "",
    final
      ? "\nDie Folge ist zu Ende. Räume die Gliederung behutsam auf (offensichtliche Dubletten zusammenlegen, unklare Titel schärfen), aktualisiere alle Zusammenfassungen und schreibe die episode_summary."
      : "",
  ].join("\n");

  const res = await client().beta.messages.parse({
    model: MODEL_STRUCTURE,
    max_tokens: 16000,
    // Haiku hat keine serverseitige Ausweich-Option; eine Ablehnung wird unten als Fehler gemeldet.
    system: [{ type: "text", text: STRUCTURE_SYSTEM, cache_control: { type: "ephemeral" } }],
    output_config: { effort: "medium", format: betaZodOutputFormat(AnalysisZ) },
    messages: [{ role: "user", content: user }],
  });
  const cost = [spendOf(res.model, res.usage)];
  if (res.stop_reason === "refusal") throw Object.assign(new Error("Claude hat die Gliederung abgelehnt."), { cost });
  if (!res.parsed_output) throw Object.assign(new Error(`Gliederung unvollständig (${res.stop_reason}).`), { cost });
  return { analysis: res.parsed_output, cost };
}

// ---------------------------------------------------------------- Faktencheck

const VerdictZ = z.object({
  verdict: z.enum(["true", "partly", "misleading", "false", "unsupported"]),
  confidence: z.number(),
  finding: z.string(),
  reasoning: z.string(),
  sources: z.array(z.object({ title: z.string(), url: z.string(), snippet: z.string() })),
});

const SUBMIT: Anthropic.Beta.BetaTool = {
  name: "submit_verdict",
  description: "Gibt das Ergebnis des Faktenchecks ab. Genau einmal aufrufen, wenn die Recherche abgeschlossen ist.",
  strict: true,
  input_schema: {
    type: "object",
    additionalProperties: false,
    required: ["verdict", "finding", "confidence", "reasoning", "sources"],
    properties: {
      verdict: {
        type: "string",
        enum: ["true", "partly", "misleading", "false", "unsupported"],
        description: "true = stimmt; partly = teilweise richtig; misleading = formal richtig, aber irreführend; false = falsch; unsupported = mit öffentlichen Quellen nicht belegbar",
      },
      confidence: { type: "number", description: "Sicherheit 0–1" },
      finding: {
        type: "string",
        description:
          "Die Erkenntnis in EINEM kurzen Satz (max. ca. 20 Wörter), so formuliert, dass man sofort weiß, was stimmt – als Tatsachenaussage, nicht als Bewertung. Beispiele: „2025 starben 633 Menschen auf der Warteliste.“ / „Tatsächlich sind es rund 25 %, nicht 50 %.“ / „Dafür gibt es keinen öffentlichen Beleg.“",
      },
      reasoning: { type: "string", description: "2–4 Sätze auf Deutsch: was stimmt, was nicht, mit konkreten Zahlen/Daten aus den Quellen" },
      sources: {
        type: "array",
        description: "1–4 tatsächlich genutzte Quellen, verlässliche zuerst",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["title", "url", "snippet"],
          properties: { title: { type: "string" }, url: { type: "string" }, snippet: { type: "string", description: "kurzer relevanter Auszug" } },
        },
      },
    },
  },
};

const CHECK_SYSTEM = `Du bist eine sorgfältige Faktencheckerin. Prüfe eine einzelne Aussage aus einem Podcast mit der Websuche.
- Suche gezielt nach Primärquellen (Statistikämter, Behörden, Studien, Gesetzestexte, seriöse Medien). Achte auf das Datum der Aussage: Zahlen können sich seither geändert haben.
- Bewerte die Aussage so, wie sie gemeint war, nicht wortklauberisch. Runden und Größenordnungen sind ok, solange die Kernaussage stimmt.
- Sei sparsam: meist genügen 1–3 gezielte Suchen. Wenn du danach nichts Belastbares findest, lautet das Urteil "unsupported".
- Recherchiere immer mit der Websuche, auch wenn du die Antwort zu kennen glaubst – das Urteil muss auf Quellen beruhen, die du in sources angibst.
- Gib das Ergebnis am Ende ausschließlich über das Werkzeug submit_verdict ab. Begründung auf Deutsch.`;

export interface CheckResult {
  verdict: Verdict;
  confidence: number;
  finding: string;
  reasoning: string;
  sources: Source[];
}

export async function checkClaim(s: Snapshot, claimId: string, forceFast = false): Promise<{ result: CheckResult; cost: Spend[] }> {
  const c = s.claims.find((x) => x.id === claimId);
  if (!c) throw new Error("Fakt nicht gefunden");
  const a = s.aspects.find((x) => x.id === c.aspectId);
  const t = s.topics.find((x) => x.id === a?.topicId);
  const around = s.segments
    .filter((x) => x.start >= c.start - 40 && x.start <= c.start + 30)
    .map((x) => x.text)
    .join(" ");
  const user = `Aussage: ${c.text}
Originalwortlaut: „${c.quote}“
Thema: ${t?.title ?? "?"} › ${a?.title ?? "?"}
Kontext im Gespräch: ${around.slice(0, 1500)}
Podcast: ${s.session.title}, aufgenommen/analysiert am ${new Date(s.session.createdAt).toLocaleDateString("de-DE")}`;

  // Prompt-Caching: Werkzeuge, Systemtext und Kontext der Folge sind für alle Checks einer Folge gleich.
  // Der Kontext steht deshalb im Systemtext (nicht in der Nachricht), damit er zwischengespeichert wird.
  const ctx = contextBlock(s).trim();
  const system: Anthropic.Beta.BetaTextBlockParam[] = [{ type: "text", text: CHECK_SYSTEM }];
  if (ctx) system.push({ type: "text", text: ctx });
  system[system.length - 1].cache_control = { type: "ephemeral" };

  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: user }];
  const cost: Spend[] = [];
  let searches = 0;
  let nudged = false;
  for (let turn = 0; turn < 6; turn++) {
    const res = await client().beta.messages.create({
      model: forceFast ? MODEL_CHECK_FAST : checkModel(),
      max_tokens: 16000,
      ...FALLBACK,
      // Automatisches Caching: ab der zweiten Runde kommen bisherige Runden samt Suchergebnissen aus dem Cache.
      cache_control: { type: "ephemeral" },
      system,
      output_config: { effort: "medium" },
      tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 4 }, SUBMIT],
      messages,
    });
    cost.push(spendOf(res.model, res.usage));
    searches += res.usage.server_tool_use?.web_search_requests ?? 0;
    for (const b of res.content) {
      if (b.type === "web_search_tool_result" && !Array.isArray(b.content)) console.warn("[check] Websuche-Fehler", claimId, JSON.stringify(b.content));
    }
    if (res.stop_reason === "refusal") throw Object.assign(new Error("Claude hat die Prüfung abgelehnt."), { cost });
    const call = res.content.find((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use" && b.name === "submit_verdict");
    if (call && searches === 0 && !nudged) {
      // Ohne Recherche abgegeben: einmal zurückschicken, damit das Urteil belegt ist.
      nudged = true;
      messages.push({ role: "assistant", content: res.content });
      messages.push({
        role: "user",
        content: [{ type: "tool_result", tool_use_id: call.id, is_error: true, content: "Noch nicht angenommen: Bitte belege das Urteil zuerst mit mindestens einer Websuche und gib es dann erneut über submit_verdict ab." }],
      });
      continue;
    }
    if (call) {
      const parsed = VerdictZ.safeParse(call.input);
      if (!parsed.success) throw Object.assign(new Error("Ungültiges Prüfergebnis"), { cost });
      const r = parsed.data;
      return {
        result: { ...r, confidence: Math.max(0, Math.min(1, r.confidence)), sources: r.sources.filter((x) => /^https?:\/\//.test(x.url)) },
        cost,
      };
    }
    messages.push({ role: "assistant", content: res.content });
    if (res.stop_reason !== "pause_turn") {
      messages.push({ role: "user", content: "Bitte gib dein Ergebnis jetzt über submit_verdict ab." });
    }
  }
  throw Object.assign(new Error("Kein Prüfergebnis erhalten."), { cost });
}

export async function testAnthropic(key: string) {
  const c = new Anthropic({ apiKey: key, maxRetries: 0 });
  await c.models.retrieve(MODEL_CHECK_FAST);
}

/** Übersetzt typische API-Fehler in verständliche deutsche Hinweise. */
export function friendlyError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return "Der Anthropic-Key ist ungültig – bitte in den Einstellungen erneuern.";
  if (e instanceof Anthropic.RateLimitError) return "Anthropic meldet zu viele Anfragen – bitte kurz warten und erneut prüfen.";
  if (e instanceof Anthropic.BadRequestError && /credit balance/i.test(e.message))
    return "Das Anthropic-Guthaben ist aufgebraucht – unter console.anthropic.com → Plans & Billing aufladen, dann erneut prüfen.";
  if (e instanceof Anthropic.APIConnectionError) return "Keine Verbindung zu Anthropic – Internet prüfen.";
  return e instanceof Error ? e.message : String(e);
}

// ---------------------------------------------------------------- Rechercheauftrag (Kontext zur Folge)

const RESEARCH_SYSTEM = `Du bereitest Hintergrundwissen zu einer Podcast-Folge vor. Es hilft später dabei, das Transkript richtig zu gliedern, Namen korrekt zu schreiben, Sprecher zu erkennen und Aussagen einzuordnen.
- Lies die angegebenen Links mit web_fetch. Fehlen Links, suche mit web_search nach der Sendung bzw. Folge (Webseite, Shownotes, Episodenseite).
- Erfinde nichts. Was du nicht findest, lässt du weg.
- Schreibe das Ergebnis auf Deutsch als kompaktes Dossier (höchstens ca. 350 Wörter) mit diesen Abschnitten, soweit vorhanden:
  ## Sendung – Name, Format, Erscheinungsweise
  ## Personen – Moderation und Gäste mit exakter Schreibweise und Rolle
  ## Diese Folge – Titel, Datum, Themen laut Shownotes
  ## Quellen & Links aus den Shownotes – Titel + URL
  ## Begriffe & Schreibweisen – Eigennamen, Firmen, Fachbegriffe, die im Gespräch vorkommen dürften
- Antworte nur mit dem Dossier, ohne Einleitung.`;

export async function researchContext(s: Snapshot, notes: string): Promise<{ dossier: string; cost: Spend[] }> {
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    {
      role: "user",
      content: `Podcast/Folge in der App: ${s.session.title}${s.session.sourceUrl ? `\nFeed/Quelle: ${s.session.sourceUrl}` : ""}\nAufgenommen/angelegt am ${new Date(s.session.createdAt).toLocaleDateString("de-DE")}\n\nRechercheauftrag des Nutzers (Notizen, Titel, Links):\n${notes}`,
    },
  ];
  const cost: Spend[] = [];
  for (let turn = 0; turn < 5; turn++) {
    const res = await client().beta.messages.create({
      model: MODEL_CHECK_FAST,
      max_tokens: 8000,
      ...FALLBACK,
      system: RESEARCH_SYSTEM,
      output_config: { effort: "medium" },
      tools: [
        { type: "web_fetch_20260209", name: "web_fetch", max_uses: 4 },
        { type: "web_search_20260209", name: "web_search", max_uses: 3 },
      ],
      messages,
    });
    cost.push(spendOf(res.model, res.usage));
    if (res.stop_reason === "refusal") throw Object.assign(new Error("Claude hat die Recherche abgelehnt."), { cost });
    if (res.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: res.content });
      continue;
    }
    const text = res.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("")
      .trim();
    if (!text) throw Object.assign(new Error("Die Recherche hat kein Ergebnis geliefert."), { cost });
    return { dossier: text, cost };
  }
  throw Object.assign(new Error("Die Recherche hat zu lange gedauert."), { cost });
}

/** Kontext-Block für die Prompts von Gliederung und Faktencheck. */
export function contextBlock(s: Snapshot): string {
  const parts = [s.session.contextNotes && `Notizen des Nutzers:\n${s.session.contextNotes}`, s.session.contextDossier && `Recherchiertes Dossier:\n${s.session.contextDossier}`].filter(Boolean);
  return parts.length ? `\n<kontext_zur_folge>\n${parts.join("\n\n")}\n</kontext_zur_folge>\n` : "";
}
