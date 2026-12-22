// Offline-Benchmark der Prompt-Größen: baut mit den echten Prompt-Bauern aus lib/claude.ts die Eingaben aller
// Stufen für gespeicherte Folgen nach und zählt die Eingabetokens vorher (Git-Stand, Standard: main) und nachher
// (Arbeitskopie). Es gehen keine Anfragen an Claude oder Deepgram; die Datenbank wird nur als Kopie gelesen.
//
//   node scripts/token-benchmark.cjs [--db data/app.db] [--before main] [--session s_a,s_b] [--sessions]
//                                    [--json out.json] [--dump calls.json] [--chars-per-token 1.9]
//                                    [--cli-prefix 150] [--cli-message 650]
//
// Tokenizer: Näherung, siehe estimateTokens(). Gezählt wird, was das Modell als Eingabe sieht, aufgeteilt in
// „aus dem Cache gelesen“ und „neu“ (ungecacht oder Cache-Schreiben). Grundlage ist der Abo-Weg (claude -p),
// der Standard der App. Das Cache-Modell ist unten bei CacheModel beschrieben.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const ts = require('../scripts/typescript.cjs');
const requirePure = require('./pure-modules.cjs');

const root = path.join(__dirname, '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};

// ---------------------------------------------------------------- Tokenizer-Näherung
// Kalibriert an echten Abo-Läufen (Gliederung mit Haiku, gemeldete Cache- und Eingabetokens gegen Zeichenzahl):
// Die Prompts der App (Deutsch mit vielen IDs, Zeitmarken und JSON-Schema) liegen bei etwa 1,9 Zeichen pro Token.
// Abweichungen hängen unter anderem von Sprache, IDs und Schema ab.
const CHARS_PER_TOKEN = Number(opt('--chars-per-token', '1.9'));
function estimateTokens(text) {
  return Math.ceil(String(text ?? '').length / CHARS_PER_TOKEN);
}

// Fester Aufschlag von Claude Code je Aufruf, gemessen an echten Läufen: rund 150 Tokens im Präfix (Kennung,
// StructuredOutput-Werkzeug ohne Schema) und rund 650 Tokens in der Nachricht (Umgebungshinweise, die Claude Code
// jedes Mal mitschickt). Das JSON-Schema wird zusätzlich gezählt. Beide Stände zahlen ihn gleich.
const CLI_PREFIX = Number(opt('--cli-prefix', '150'));
const CLI_MESSAGE = Number(opt('--cli-message', '650'));
// Mindestlänge, ab der Claude einen Präfix zwischenspeichert (Tokens). Konservativ für alle Modelle.
const MIN_CACHE = { 'claude-haiku-5-5': 4096, 'claude-sonnet-5-5': 1024, 'claude-sonnet-5-6': 1024, 'claude-opus-5-5': 4096, 'claude-opus-5-6': 4096 };
const CACHE_TTL = 3600; // Abo: 1 Stunde

// ---------------------------------------------------------------- Module laden (echter Code, isoliert)
function sourceOf(ref, rel) {
  if (!ref) return fs.readFileSync(path.join(root, rel), 'utf8');
  return execFileSync('git', ['show', `${ref}:${rel}`], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 });
}
function evaluate(code, file, mocks, extra = {}) {
  const context = {
    exports: {}, module: undefined, Error, AbortController, URL, URLSearchParams, console, process,
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval: () => {}, structuredClone,
    require: (name) => (Object.hasOwn(mocks, name) ? mocks[name] : requirePure(name)),
    ...extra,
  };
  context.module = { exports: context.exports };
  vm.runInNewContext(ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, resolveJsonModule: true },
  }).outputText, context, { filename: file });
  return context.module.exports;
}

/** Lädt tree.ts und claude.ts eines Stands. Der Abo-Aufruf wird abgefangen und protokolliert. */
function loadVersion(ref) {
  const calls = [];
  const tree = evaluate(sourceOf(ref, 'lib/tree.ts'), 'lib/tree.ts', {});
  let answer = () => ({});
  const cli = {
    CliError: class CliError extends Error { constructor(m, cost = []) { super(m); this.cost = cost; } },
    runClaudeCli: async (o) => {
      calls.push(o);
      return { text: 'Dossier', structured: answer(o), toolUses: ['WebSearch'], sourceUrls: [], cost: [] };
    },
  };
  const claude = evaluate(sourceOf(ref, 'lib/claude.ts'), 'lib/claude.ts', {
    '@anthropic-ai/sdk': class {},
    '@anthropic-ai/sdk/helpers/beta/zod': { betaZodOutputFormat: () => ({}) },
    './settings': { getSettings: () => ({ anthropicKey: '', checkQuality: 'fast', useSubscription: true, subscriptionApiFallback: false }) },
    './limits': { recordingFetch: undefined },
    './claude-cli': cli,
    './tree': tree,
  });
  return { ref: ref ?? 'Arbeitskopie', claude, tree, calls, setAnswer: (fn) => { answer = fn; } };
}

/** Liest Snapshots aus einer Kopie der Datenbank mit dem echten db.ts der Arbeitskopie. */
function openSnapshots(dbPath) {
  fs.accessSync(dbPath, fs.constants.R_OK);
  if (fs.existsSync(dbPath + '-wal') && fs.statSync(dbPath + '-wal').size > 0) {
    throw new Error('Bitte eine konsistente Offline-Kopie der Datenbank übergeben (SQLite-Backup).');
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'token-benchmark-'));
  fs.mkdirSync(path.join(dir, 'data'));
  fs.copyFileSync(dbPath, path.join(dir, 'data', 'app.db'));
  const tree = evaluate(sourceOf(null, 'lib/tree.ts'), 'lib/tree.ts', {});
  const db = evaluate(sourceOf(null, 'lib/db.ts'), 'lib/db.ts', {
    './tree': tree,
    './bus': { publish() {}, publishResync() {} },
    './seed': { DEMO_ID: 'demo', seedDemo() {} },
    './episodefile': { removeEpisodeFile() {} },
  }, { process: { ...process, cwd: () => dir } });
  const ids = db.db().prepare('SELECT id FROM sessions ORDER BY created_at').all().map((r) => r.id);
  const history = db.db().prepare(`SELECT purpose, SUM(quantity) AS tokens,
    SUM(CASE WHEN model LIKE '% (Abo)' THEN quantity ELSE 0 END) AS abo
    FROM usage WHERE unit = 'Tokens' GROUP BY purpose ORDER BY tokens DESC`).all();
  return { getSnapshot: db.getSnapshot, savedTranscript: db.savedTranscript, history, ids, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// ---------------------------------------------------------------- Zustand der Folge zu einem Zeitpunkt
/**
 * Näherung an den Stand, den die Gliederung beim Fenster ab `t` sah: Fakten, Abschnitte und Gesprächskontexte bis t,
 * Themen und Unterthemen, die bis dahin Fakten hatten, Sprecher, die bis dahin gesprochen hatten.
 * Titel und Zusammenfassungen sind die endgültigen. Damit sich Zusammenfassungen wie im echten Betrieb ändern,
 * bekommen sie eine Fassungsnummer, die mit jedem neuen Fakt des Themas bzw. Unterthemas steigt. Sprecher haben
 * ihren Namen erst eine Minute nach ihrem ersten Abschnitt (vorher sind sie unbenannt).
 */
function stateAt(full, t, { profileFrom = 120 } = {}) {
  const claims = full.claims.filter((c) => c.start < t);
  const aspectIds = new Set(claims.map((c) => c.aspectId));
  const count = (pred) => claims.filter(pred).length;
  const aspects = full.aspects.filter((a) => aspectIds.has(a.id)).map((a) => ({ ...a, summary: `${a.summary} [${count((c) => c.aspectId === a.id)}]` }));
  const topicIds = new Set(aspects.map((a) => a.topicId));
  const topicCount = (id) => count((c) => aspects.some((a) => a.id === c.aspectId && a.topicId === id));
  const segments = full.segments.filter((x) => x.start < t);
  const firstSaid = new Map();
  for (const x of segments) if (!firstSaid.has(x.speakerId)) firstSaid.set(x.speakerId, x.start);
  return {
    ...full,
    session: { ...full.session, status: 'running', profile: t >= profileFrom ? full.session.profile : '', overview: undefined },
    claims, aspects, segments,
    topics: full.topics.filter((x) => topicIds.has(x.id)).map((x) => ({ ...x, summary: `${x.summary} [${topicCount(x.id)}]` })),
    speakers: full.speakers.filter((x) => firstSaid.has(x.id)).map((x) => (t >= firstSaid.get(x.id) + 60 ? x : { ...x, name: null })),
    contexts: (full.contexts ?? []).filter((c) => c.at < t),
    assessments: [],
  };
}

/** Fenster wie pump() in lib/pipeline.ts: erst ab voller Fensterlänge, höchstens 1,25 Fenster auf einmal. */
function windowsOf(full, sizes) {
  const segs = full.segments;
  const out = [];
  let i = 0;
  while (i < segs.length) {
    const win = out.length === 0 && full.session.mode !== 'complete' ? sizes.first : sizes[full.session.mode];
    const take = [segs[i++]];
    while (i < segs.length && take[take.length - 1].end - take[0].start < win && segs[i].end - take[0].start <= win * 1.25) take.push(segs[i++]);
    out.push(take);
  }
  return out;
}

// ---------------------------------------------------------------- Cache-Modell (Abo-Weg, claude -p)
// Claude Code setzt Cache-Marken ans Ende des Systemtexts und an die letzte Nachricht. Über mehrere Aufrufe hinweg
// wird daher nur ein gleichbleibender Präfix aus Werkzeugen und Systemtext wiederverwendet, sofern er lang genug ist
// und innerhalb der Haltezeit erneut gesendet wird. Die Nachricht selbst ist jedes Mal neu.
class CacheModel {
  constructor() { this.seen = new Map(); }
  account(call, now) {
    const model = call.model;
    const schema = call.schema ? JSON.stringify(call.schema) : '';
    const prefix = CLI_PREFIX + estimateTokens(schema) + estimateTokens(call.system);
    const message = CLI_MESSAGE + estimateTokens(call.prompt);
    const key = model + '\u0000' + schema + '\u0000' + call.system;
    const cacheable = prefix >= (MIN_CACHE[model] ?? 4096);
    const last = this.seen.get(key);
    const hit = cacheable && last !== undefined && now - last <= CACHE_TTL;
    if (cacheable) this.seen.set(key, now);
    return { cached: hit ? prefix : 0, fresh: (hit ? 0 : prefix) + message, prefix, message };
  }
}

// ---------------------------------------------------------------- Stufen
const STAGES = ['Gliederung', 'Kontrollgang', 'Faktencheck (Startprompt)', 'Recherche (Startprompt)', 'Einordnung', 'Übersicht', 'Sprecherzuordnung'];
const SIZES = { first: 12, complete: 240, follow: 60, live: 25 };
const REVIEW_EVERY = 480;
const REVIEW_SPAN = 600;
const PROFILE_AFTER = 120;
const ASSESS_GAP = 180;
const CHECKED = new Set(['true', 'partly', 'misleading', 'false', 'unsupported']);

const emptyAnalysis = {
  new_topics: [], new_aspects: [], claims: [], claim_updates: [], renames: [], conversation_contexts: [], summaries: [],
  merge_topics: [], move_aspects: [], segment_kinds: [], speaker_names: [], speaker_matches: [], episode_summary: null, episode_title: null,
};
const emptyReview = { new_topics: [], new_aspects: [], claims: [], renames: [], summaries: [], move_aspects: [], merge_topics: [], move_claims: [], merge_claims: [], group_contexts: [], profile: 'Profil', weights: [] };
const emptyOverview = { lead: 'x', shape: 'x', sections: [] };
const emptyAssessment = { thesis: 'x', points: [], kind: 'thesis', who: 'x', thesis_note: '', support: 'open', support_note: '', key_claims: [] };

/** Spielt eine Folge mit einem Stand durch und gibt alle abgefangenen Aufrufe mit Zeitstempel (Gesprächssekunde) zurück. */
async function replay(version, full) {
  const { claude, tree } = version;
  const out = [];
  const record = async (stage, at, fn) => {
    const from = version.calls.length;
    await fn();
    for (const call of version.calls.slice(from)) out.push({ stage, at, call });
  };
  version.setAnswer((o) => {
    const keys = Object.keys(o.schema?.properties ?? {});
    if (keys.includes('verdict')) return { verdict: 'unsupported', finding: 'Kein Beleg.', reasoning: 'Offline-Rekonstruktion.', confidence: 0, sources: [] };
    if (keys.includes('thesis')) return emptyAssessment;
    if (keys.includes('lead')) return emptyOverview;
    if (keys.includes('move_claims') || keys.includes('weights')) return Object.fromEntries(keys.map((k) => [k, k in emptyReview ? emptyReview[k] : []]));
    return Object.fromEntries(keys.map((k) => [k, k in emptyAnalysis ? emptyAnalysis[k] : []]));
  });

  if (full.session.contextNotes?.trim()) {
    await record('Recherche (Startprompt)', 0, () => claude.researchContext(full, full.session.contextNotes));
  }
  const windows = windowsOf(full, SIZES);
  let reviewedUntil = 0;
  const lastAssessed = new Map();
  const assessedInput = new Map();
  let analyzedUntil = 0;
  for (const segs of windows) {
    const t = segs[0].start;
    const s = stateAt(full, t);
    const before = s.segments.slice(-4);
    await record('Gliederung', t, () => claude.analyzeChunk(s, segs, before, false));
    analyzedUntil = segs[segs.length - 1].end;
    // Kontrolldurchgang wie reviewDue(): Profil nach 2 Minuten, dann alle 8 Minuten über höchstens 10 Minuten.
    const due = reviewedUntil === 0 ? PROFILE_AFTER : REVIEW_EVERY;
    if (analyzedUntil - reviewedUntil >= due) {
      const at = analyzedUntil;
      const state = stateAt(full, at);
      const part = [];
      for (const seg of state.segments) {
        if (seg.end <= reviewedUntil || seg.end > at) continue;
        if (part.length && seg.end - part[0].start > REVIEW_SPAN) break;
        part.push(seg);
      }
      if (part.length && state.topics.length) {
        await record('Kontrollgang', at, () => claude.reviewOutline(state, part));
        reviewedUntil = part[part.length - 1].end;
      }
    }
    // Einordnung: je Gesprächsthema mit mindestens zwei Fakten, wenn sich die Fakten geändert haben, höchstens alle 3 Minuten.
    const state = stateAt(full, analyzedUntil);
    for (const topic of assessable(tree, state)) {
      const key = tree.subjectKey(topic.subject);
      const input = JSON.stringify(topic.members.map((c) => c.id));
      if (assessedInput.get(key) === input || analyzedUntil - (lastAssessed.get(key) ?? -Infinity) < ASSESS_GAP) continue;
      assessedInput.set(key, input);
      lastAssessed.set(key, analyzedUntil);
      await record('Einordnung', analyzedUntil, () => claude.assessTopic(state, topic.subject, topic.title, topic.members, undefined, undefined));
    }
  }
  const end = analyzedUntil + 1;
  const done = { ...full, session: { ...full.session, status: 'done' } };
  if (done.topics.length) await record('Gliederung', end, () => claude.analyzeChunk(done, [], [], true));
  // Faktencheck: Startprompt jeder tatsächlich geprüften Aussage mit dem Stand kurz nach der Stelle.
  for (const c of full.claims.filter((x) => CHECKED.has(x.verdict))) {
    const at = c.start + 60;
    const state = stateAt(full, at);
    if (!state.claims.some((x) => x.id === c.id)) state.claims = [...state.claims, c];
    state.topics = state.topics.map((x) => ({ ...x, summary: '' }));
    await record('Faktencheck (Startprompt)', at, () => claude.checkClaim(state, c.id));
  }
  if (full.session.overview) await record('Übersicht', end, () => claude.writeOverview(done));
  if (full.speakers.length > 1) await record('Sprecherzuordnung', end, () => claude.analyzeSpeakers(done));
  return out;
}

function assessable(tree, s) {
  const seen = new Map();
  for (const c of s.claims) {
    const subject = tree.subjectOf(s, c);
    if (subject) seen.set(tree.subjectKey(subject), subject);
  }
  return [...seen.values()].flatMap((subject) => {
    const card = tree.conversationTopic(s, subject, s.claims);
    if (!card) return [];
    const members = tree.assessedMembers(card.members);
    return members.length >= 2 ? [{ subject, title: card.title, members }] : [];
  });
}

function tally(records) {
  const cache = new CacheModel();
  const byStage = new Map(STAGES.map((x) => [x, { calls: 0, fresh: 0, cached: 0 }]));
  for (const { stage, at, call } of [...records].sort((a, b) => a.at - b.at)) {
    const row = byStage.get(stage);
    const r = cache.account(call, at);
    row.calls++;
    row.fresh += r.fresh;
    row.cached += r.cached;
  }
  return byStage;
}

const fmt = (n) => Math.round(n).toLocaleString('de-DE');
const pct = (a, b) => (a ? `${b - a > 0 ? '+' : ''}${(((b - a) / a) * 100).toFixed(2)} %` : '–');

async function main() {
  const dbPath = path.resolve(opt('--db', path.join(root, 'data/app.db')));
  const beforeRef = opt('--before', 'main');
  const only = opt('--session', '')?.split(',').filter(Boolean);
  const { getSnapshot, savedTranscript, history, ids, cleanup } = openSnapshots(dbPath);
  try {
    const before = loadVersion(beforeRef);
    const after = loadVersion(null);
    const sessions = ids.filter((id) => (only.length ? only.includes(id) : id !== 'demo'));
    const totals = { before: [], after: [] };
    const perSession = [];
    for (const id of sessions) {
      const full = getSnapshot(id);
      if (!full?.segments.length) continue;
      // Nur bereits gehörte Abschnitte nachspielen. Die IDs und Sprecherkorrekturen stammen aus segments.
      // Bei deckungsgleichen Zeitgrenzen kommt der Wortlaut aus dem gespeicherten Rohtranskript.
      const raw = new Map((savedTranscript(id) ?? []).map((r) => [`${r.start}/${r.end}`, r.text]));
      full.segments = full.segments.map((seg) => ({ ...seg, text: raw.get(`${seg.start}/${seg.end}`) ?? seg.text }));
      const a = await replay(before, full);
      const b = await replay(after, full);
      totals.before.push(...a.map((x) => ({ ...x, session: id })));
      totals.after.push(...b.map((x) => ({ ...x, session: id })));
      const sum = (recs) => [...tally(recs).values()].reduce((n, r) => n + r.fresh + r.cached, 0);
      perSession.push({ id, title: full.session.title.slice(0, 48), mode: full.session.mode, minutes: Math.round((full.segments.at(-1).end - full.segments[0].start) / 60), vorher: sum(a), nachher: sum(b) });
    }
    // Pro Folge eigenes Cache-Modell (Haltezeit gilt je Folge, die Folgen liefen zu verschiedenen Zeiten).
    const bySession = (recs) => {
      const m = new Map(STAGES.map((x) => [x, { calls: 0, fresh: 0, cached: 0 }]));
      const groups = new Map();
      for (const r of recs) {
        if (!groups.has(r.session)) groups.set(r.session, []);
        groups.get(r.session).push(r);
      }
      for (const g of groups.values()) for (const [stage, row] of tally(g)) {
        const t = m.get(stage);
        t.calls += row.calls; t.fresh += row.fresh; t.cached += row.cached;
      }
      return m;
    };
    const A = bySession(totals.before);
    const B = bySession(totals.after);
    const lines = [];
    // Gewichtet: Cache-Lesen kostet ein Zehntel einer neu verarbeiteten Eingabe (rein hypothetisches Kostenmodell).
    const weighted = (r) => r.fresh + 0.1 * r.cached;
    lines.push(`Vorher: ${before.ref} · Nachher: ${after.ref} · ${perSession.length} Folgen · ${CHARS_PER_TOKEN} Zeichen/Token · nur Eingabetokens`);
    lines.push('');
    lines.push('| Stufe | Aufrufe | neu vorher | neu nachher | Cache vorher | Cache nachher | Summe vorher | Summe nachher | Δ neu | Δ Summe | Δ gewichtet |');
    lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
    const all = { a: { calls: 0, fresh: 0, cached: 0 }, b: { calls: 0, fresh: 0, cached: 0 } };
    const row = (name, a, b) => `| ${name} | ${a.calls === b.calls ? fmt(a.calls) : `${fmt(a.calls)} → ${fmt(b.calls)}`} | ${fmt(a.fresh)} | ${fmt(b.fresh)} | ${fmt(a.cached)} | ${fmt(b.cached)} | ${fmt(a.fresh + a.cached)} | ${fmt(b.fresh + b.cached)} | ${pct(a.fresh, b.fresh)} | ${pct(a.fresh + a.cached, b.fresh + b.cached)} | ${pct(weighted(a), weighted(b))} |`;
    for (const stage of STAGES) {
      const a = A.get(stage);
      const b = B.get(stage);
      for (const [k, v] of [['a', a], ['b', b]]) { all[k].calls += v.calls; all[k].fresh += v.fresh; all[k].cached += v.cached; }
      lines.push(row(stage, a, b));
    }
    lines.push(row('**Gesamt**', all.a, all.b));
    if (args.includes('--sessions')) {
      lines.push('', '| Folge | Modus | Minuten | Summe vorher | Summe nachher | Änderung |', '|---|---|---:|---:|---:|---:|');
      for (const r of perSession) lines.push(`| ${r.title} | ${r.mode} | ${r.minutes} | ${fmt(r.vorher)} | ${fmt(r.nachher)} | ${pct(r.vorher, r.nachher)} |`);
    }
    lines.push('', 'Historische Buchungen aller Folgen (alle Modelle, Eingabe, Ausgabe und Cache jeweils voll gezählt):',
      '| Stufe | Tokens | davon Abo |', '|---|---:|---:|');
    for (const r of history) lines.push(`| ${r.purpose} | ${fmt(r.tokens)} | ${fmt(r.abo)} |`);
    lines.push(`| **Gesamt** | ${fmt(history.reduce((n, r) => n + r.tokens, 0))} | ${fmt(history.reduce((n, r) => n + r.abo, 0))} |`);
    console.log(lines.join('\n'));
    const json = opt('--json');
    if (json) fs.writeFileSync(json, JSON.stringify({ history, before: Object.fromEntries(A), after: Object.fromEntries(B), perSession }, null, 2));
    const dump = opt('--dump');
    if (dump) fs.writeFileSync(dump, JSON.stringify({ before: totals.before.map(slim), after: totals.after.map(slim) }));
  } finally {
    cleanup();
  }
}
const slim = ({ stage, at, session, call }) => ({ stage, at, session, model: call.model, system: call.system, prompt: call.prompt });

if (require.main === module) main().catch((e) => { console.error(e); process.exitCode = 1; });
module.exports = { estimateTokens, loadVersion, openSnapshots, stateAt, windowsOf, replay };
