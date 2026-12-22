// Messlauf für die Decisions API (docs/sanierungsplan.md, Paket 4) an gespeicherten Aussagen.
//   node scripts/evaluate-decisions.cjs [--db data/app.db] [--out data/messung] [--limit 0.25] [--only themensprung] [--run]
// Ohne --run geht keine Anfrage hinaus: Es werden nur Testmengen und Kosten geschätzt. Die Datenbank wird nur gelesen.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { DatabaseSync } = require('node:sqlite');
const ts = require('./typescript.cjs');

Module._extensions['.ts'] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, resolveJsonModule: true },
}).outputText, file);
const Q = require('../lib/decision-questions.ts');
const { ruleScore } = require('../lib/check-rule.ts');

const PROBLEM = ['partly', 'misleading', 'false'];
const CHECKED = [...PROBLEM, 'true'];
const BUNDLE = 10;
const PARALLEL = 5;

// ---------------------------------------------------------------- Auswertung (rein, getestet)

/** Reproduzierbarer Zufall, damit ein zweiter Lauf dieselben Fälle zieht. */
function random(seed) {
  let x = seed;
  return () => (x = (x * 16807) % 2147483647) / 2147483647;
}
function shuffle(items, seed) {
  const next = random(seed), out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
/** Wahrscheinlichkeit, dass ein Problemfall höher liegt als ein anderer Fall derselben Folge (0,5 = Zufall). */
function aucOf(groups, score) {
  let wins = 0, pairs = 0;
  for (const rows of groups) {
    const yes = rows.filter(r => r.problem).map(score), no = rows.filter(r => !r.problem).map(score);
    for (const a of yes) for (const b of no) wins += a > b ? 1 : a === b ? 0.5 : 0;
    pairs += yes.length * no.length;
  }
  return pairs ? wins / pairs : null;
}
const bySession = rows => [...Map.groupBy(rows, r => r.sid).values()];
const auc = (rows, score) => aucOf(bySession(rows), score);
/** Anteil der Zufallsziehungen ganzer Folgen, in denen a treffsicherer ist als b. */
function bootstrap(rows, a, b, rounds = 1000) {
  const groups = bySession(rows), next = random(7);
  let better = 0, valid = 0;
  for (let i = 0; i < rounds; i++) {
    const drawn = groups.map(() => groups[Math.floor(next() * groups.length)]);
    const x = aucOf(drawn, a), y = aucOf(drawn, b);
    if (x === null) continue;
    valid++;
    if (x > y) better++;
  }
  return valid ? better / valid : null;
}
/** Höchste Schwelle mit höchstens `maxAlarm` Fehlalarm; Fälle mit p unter der Schwelle gelten als falsch. */
function thresholdFor(rows, maxAlarm = 0.1) {
  const good = rows.filter(r => r.ok);
  let best = 0;
  for (let i = 5; i < 100; i++) if (good.filter(r => r.p < i / 100).length / good.length <= maxAlarm) best = i / 100;
  return best;
}
const quantile = (values, share) => values.length ? [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))] : null;
const mean = values => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

module.exports = { auc, bootstrap, thresholdFor, shuffle, quantile, shiftScore };

// ---------------------------------------------------------------- Testmengen

function load(file) {
  const d = new DatabaseSync(file, { readOnly: true });
  try {
    return d.prepare(`SELECT c.id, c.session_id sid, c.text, c.quote, c.type, c.verdict, c.finding, c.sources, c.checkworthiness worth, c.aspect_id aspect, c.start,
      s.profile, s.focus FROM claims c JOIN sessions s ON s.id = c.session_id WHERE s.source <> 'demo' ORDER BY s.created_at, c.start`).all()
      .map(r => ({ ...r, sources: JSON.parse(r.sources), problem: PROBLEM.includes(r.verdict) }));
  } finally { d.close(); }
}

/** Folgen abwechselnd zum Einstellen und zur Kontrolle, größte zuerst. */
function split(rows) {
  const sizes = [...Map.groupBy(rows, r => r.sid)].sort((a, b) => b[1].length - a[1].length);
  return new Map(sizes.map(([sid], i) => [sid, i % 2 ? 'kontrolle' : 'einstellen']));
}

function selectionBundles(rows, size, options) {
  return [...Map.groupBy(rows, r => r.sid).values()].flatMap(own => Array.from({ length: Math.ceil(own.length / size) }, (_, i) => {
    const claims = own.slice(i * size, (i + 1) * size);
    const context = [claims[0].profile, claims[0].focus].filter(Boolean).join(' Schwerpunkt: ');
    return { claims, request: Q.selectionRequest({ context, claims, earlier: [], pairs: [] }, options) };
  }));
}

const FLIP = { true: 'false', false: 'true', partly: 'true', misleading: 'true' };
/** Echte Prüfergebnisse und absichtlich falsche: Belege einer Nachbaraussage oder umgedrehtes Urteil. */
function verdictCases(rows) {
  const usable = rows.filter(r => CHECKED.includes(r.verdict) && r.sources.some(s => s.snippet?.trim()));
  const real = [...shuffle(usable.filter(r => r.problem), 11).slice(0, 150), ...shuffle(usable.filter(r => !r.problem), 12).slice(0, 150)];
  const wrong = shuffle(real, 13).slice(0, 150).flatMap((r, i) => {
    if (i % 2) return [{ ...r, verdict: FLIP[r.verdict] }];
    const other = usable.find(x => x.sid === r.sid && x.aspect !== r.aspect);
    return other ? [{ ...r, sources: other.sources }] : [];
  });
  return [...real.map(claim => ({ claim, ok: true })), ...wrong.map(claim => ({ claim, ok: false }))];
}

/** Ähnliche und unähnliche Paare desselben Unterthemas. Die Soll-Antworten trägt ein Mensch nach. */
function pairCases(rows) {
  const pairs = [...Map.groupBy(rows.filter(r => !['opinion', 'forecast'].includes(r.type)), r => r.aspect).values()]
    .flatMap(own => own.flatMap((a, i) => own.slice(i + 1).map(b => ({ a, b, overlap: Q.overlap(a.text, b.text) }))));
  return [...shuffle(pairs.filter(p => p.overlap >= 0.35), 21).slice(0, 67), ...shuffle(pairs.filter(p => p.overlap < 0.35), 22).slice(0, 60)]
    .map(({ a, b, overlap }) => ({ a: a.id, b: b.id, textA: a.text, textB: b.text, overlap: Math.round(overlap * 100) / 100, gemeinsam: null }));
}

// ---------------------------------------------------------------- Themensprung

const WINDOW = 60;
/** Gesprächsfenster vergangener Folgen. Als richtig gilt, ob die fertige (kontrollierte) Gliederung den Gesprächsstrang wechselt. */
function shiftCases(file) {
  const d = new DatabaseSync(file, { readOnly: true });
  try {
    const all = sql => d.prepare(sql).all();
    const names = new Map(all('SELECT a.id, a.title aspect, t.title topic FROM aspects a JOIN topics t ON t.id = a.topic_id').map(r => [r.id, r]));
    const claims = Map.groupBy(all('SELECT session_id sid, start, aspect_id aspect, research_group grp FROM claims WHERE by_user = 0 ORDER BY start'), r => r.sid);
    const segments = Map.groupBy(all("SELECT g.session_id sid, g.start, g.text, s.profile FROM segments g JOIN sessions s ON s.id = g.session_id WHERE s.source <> 'demo' ORDER BY g.start"), r => r.sid);
    const key = c => JSON.stringify([c.aspect, c.grp || null]);
    return [...segments].flatMap(([sid, own]) => {
      const facts = claims.get(sid) ?? [], out = [];
      for (let from = own[0].start + WINDOW; from < own.at(-1).start; from += WINDOW) {
        const inside = x => x.start >= from && x.start < from + WINDOW;
        const last = facts.findLast(c => c.start < from), fresh = facts.filter(inside), segs = own.filter(inside), name = last && names.get(last.aspect);
        if (!name || !fresh.length || !segs.length) continue;
        out.push({ sid, from, jumped: fresh.some(c => key(c) !== key(last)), request: Q.shiftRequest({ profile: own[0].profile, before: own.filter(x => x.start < from).slice(-4), segs,
          thread: { topic: name.topic, aspect: name.aspect, group: last.grp || null, text: '' } }) });
      }
      return out;
    });
  } finally { d.close(); }
}
/** Nur eindeutige Antworten zählen: ab `t` Sprung, bis 1 − t Fortsetzung. */
function shiftScore(rows, t) {
  const clear = rows.filter(r => r.p >= t || r.p <= 1 - t);
  const part = own => ({ anzahl: own.length, richtig: own.length ? own.filter(r => (r.p >= t) === r.jumped).length / own.length : null });
  return { faelle: rows.length, spruenge: rows.filter(r => r.jumped).length, eindeutig: rows.length ? clear.length / rows.length : null,
    sprung: part(clear.filter(r => r.p >= t)), fortsetzung: part(clear.filter(r => r.p < t)), auc: auc(rows.map(r => ({ ...r, problem: r.jumped })), r => r.p) };
}

// ---------------------------------------------------------------- Ablauf

const tokens = j => JSON.stringify(j.request).length / 3;
function announce(jobs, limit) {
  console.table(Object.fromEntries([...Map.groupBy(jobs, j => j.name)].map(([name, own]) => [name, { anfragen: own.length, tokens: Math.round(own.reduce((n, j) => n + tokens(j), 0)) }])));
  console.log(`Geschätzte Kosten: ${(jobs.reduce((n, j) => n + tokens(j), 0) * 0.1 / 1e4).toFixed(1)} US-Cent, Stopp bei ${(limit * 100).toFixed(0)} US-Cent.`);
}

/** Stellt die Anfragen und bleibt dabei unter der Kostengrenze. */
async function runJobs(jobs, limit, root) {
  for (const env of ['.env.local', '.env']) if (fs.existsSync(path.join(root, env))) process.loadEnvFile(path.join(root, env));
  const { decide } = require('../lib/openai-decisions.ts');
  let usd = 0, failed = 0, next = 0, stopped = '', inFlight = 0;
  const times = [];
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (next < jobs.length && !stopped) {
      const job = jobs[next++];
      const reserve = tokens(job) * 0.2 / 1e6;
      if (usd + inFlight + reserve > limit) { stopped = 'Kostengrenze erreicht'; break; }
      inFlight += reserve;
      try {
        const { answers, spend, ms } = await decide(job.request, { timeoutMs: 15_000 });
        usd += spend.tokensUsd;
        times.push(ms);
        job.keep(answers);
      } catch (e) {
        // Ohne Kontofreischaltung scheitert schon die erste Anfrage: nicht weiter anfragen.
        if (++failed >= 5 && !times.length) stopped = e.message;
      } finally { inFlight -= reserve; }
    }
  }));
  return { usd, failed, stopped, times };
}

async function measureShift({ file, out, limit, root, run }) {
  const cases = shuffle(shiftCases(file), 51).slice(0, 300), rows = [];
  const jobs = cases.map(({ request, ...c }) => ({ name: 'Themensprung', request, keep: a => { const p = Q.yes(a, 'themensprung'); if (p !== undefined) rows.push({ ...c, p }); } }));
  announce(jobs, limit);
  console.log(`${cases.filter(c => c.jumped).length} von ${cases.length} Fenstern mit Themenwechsel aus ${new Set(cases.map(c => c.sid)).size} Folgen.`);
  if (!run) return console.log('Keine Anfrage gestellt. Mit --run startet der kostenpflichtige Messlauf.');
  const { usd, failed, stopped, times } = await runJobs(jobs, limit, root);
  const { THRESHOLDS } = require('../lib/decisions.ts');
  const result = { version: Q.QUESTIONS_VERSION, at: new Date().toISOString(), stopped, usd, requests: times.length, failed, ms: { median: quantile(times, 0.5), slow: quantile(times, 0.95) },
    themensprung: shiftScore(rows, THRESHOLDS.shift) };
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, `themensprung-${result.at.slice(0, 16).replace(/[:T]/g, '-')}.json`), JSON.stringify({ ...result, roh: rows }, null, 1));
  console.log(JSON.stringify(result, null, 2));
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
  const root = path.join(__dirname, '..');
  const file = path.resolve(opt('--db', path.join(root, 'data/app.db')));
  const out = path.resolve(opt('--out', path.join(root, 'data/messung')));
  const limit = Math.min(0.25, Number(opt('--limit', '0.25')) || 0);
  if (opt('--only') === 'themensprung') return measureShift({ file, out, limit, root, run: args.includes('--run') });
  const all = load(file);
  const checked = all.filter(r => CHECKED.includes(r.verdict) || r.verdict === 'unsupported');
  const half = split(checked);
  let evidence = [];
  try { evidence = require('./evaluate-evidence.cjs').corpus(file); } catch (e) { console.log('Quellenabdeckung übersprungen:', e.message); }

  fs.mkdirSync(out, { recursive: true });
  const pairFile = path.join(out, 'paare.json');
  if (!fs.existsSync(pairFile)) fs.writeFileSync(pairFile, JSON.stringify(pairCases(all), null, 2));
  const pairs = JSON.parse(fs.readFileSync(pairFile, 'utf8')).filter(p => typeof p.gemeinsam === 'boolean');
  const verdicts = verdictCases(checked);
  const single = shuffle(checked, 31).slice(0, 50);

  /** Alle Anfragen: `keep` liest die Antworten in die Rohdaten ein. */
  const jobs = [];
  const add = (name, request, keep, meta) => jobs.push({ name, request, keep, meta });
  const selection = { de: new Map(), en: new Map(), einzeln: new Map() };
  const keepSelection = (target, claims) => answers => claims.forEach((c, i) => {
    const risk = Q.yes(answers, `risiko_${i + 1}`), core = Q.yes(answers, `kern_${i + 1}`);
    if (risk !== undefined && core !== undefined) target.set(c.id, { risk, core, raw: Q.selectionScore(risk, core) });
  });
  for (const lang of ['de', 'en']) for (const b of selectionBundles(checked, BUNDLE, { lang })) add('Prüfauswahl ' + lang, b.request, keepSelection(selection[lang], b.claims));
  for (const b of selectionBundles(single, 1, {})) add('Prüfauswahl einzeln', b.request, keepSelection(selection.einzeln, b.claims));
  const raw = { verdict: [], coverage: [], together: [] };
  for (const form of ['predicate', 'choice']) {
    for (const c of verdicts) {
      const request = Q.verdictRequest(c.claim, form);
      add('Zweitmeinung ' + form, request, a => raw.verdict.push({ form, id: c.claim.id, sid: c.claim.sid, ok: c.ok, p: Q.yes(a, 'gestuetzt'), request }));
    }
    for (const c of evidence) {
      const request = Q.coverageRequest([{ text: c.claim, excerpts: [c] }], form);
      add('Quellenabdeckung ' + form, request, a => raw.coverage.push({ form, id: c.id, ok: c.expected !== 'weiter', p: Q.yes(a, 'reicht_1'), request }));
    }
    for (const c of pairs) {
      const claim = text => ({ text, quote: '', type: 'historical' });
      const request = Q.selectionRequest({ context: '', claims: [claim(c.textA)], earlier: [claim(c.textB)], pairs: [[1, Q.EARLIER_FROM]] }, { form, select: false });
      add('Gemeinsam ' + form, request, a => raw.together.push({ form, id: `${c.a}|${c.b}`, ok: c.gemeinsam, p: Q.yes(a, `gemeinsam_1_${Q.EARLIER_FROM}`), request }));
    }
  }

  announce(jobs, limit);
  console.log(`${checked.length} geprüfte Aussagen, davon ${checked.filter(r => r.problem).length} Problemfälle aus ${half.size} Folgen.`);
  console.log(`Paare mit Soll-Antwort: ${pairs.length} (einzutragen in ${pairFile}).`);
  if (!args.includes('--run')) return console.log('Keine Anfrage gestellt. Mit --run startet der kostenpflichtige Messlauf.');

  const { usd, failed, stopped, times } = await runJobs(jobs, limit, root);

  const rows = checked.filter(r => selection.de.has(r.id)).map(r => ({ ...r, d: selection.de.get(r.id), en: selection.en.get(r.id), rule: ruleScore(r), half: half.get(r.sid) }));
  const tune = rows.filter(r => r.half === 'einstellen'), test = rows.filter(r => r.half === 'kontrolle');
  const mix = w => r => w * r.d.raw + (1 - w) * r.rule / 2;
  const weight = tune.length ? Array.from({ length: 11 }, (_, i) => i / 10).sort((a, b) => auc(tune, mix(b)) - auc(tune, mix(a)))[0] : 0.5;
  const judge = (own, form) => {
    const have = own.filter(r => r.form === form && r.p !== undefined);
    return have.length ? have : null;
  };
  const forms = (own, evaluate) => Object.fromEntries(['predicate', 'choice'].flatMap(form => { const have = judge(own, form); return have ? [[form, evaluate(have)]] : []; }));
  const delta = single.filter(r => selection.einzeln.has(r.id) && selection.de.has(r.id)).map(r => Math.abs(selection.einzeln.get(r.id).risk - selection.de.get(r.id).risk));
  const result = {
    version: Q.QUESTIONS_VERSION, at: new Date().toISOString(), stopped, usd, requests: times.length, failed,
    ms: { median: quantile(times, 0.5), slow: quantile(times, 0.95) },
    pruefauswahl: { einstellen: tune.length, kontrolle: test.length,
      heute: auc(test, r => r.worth), regel: auc(test, r => r.rule), decisions: auc(test, r => r.d.raw), englisch: auc(test.filter(r => r.en), r => r.en.raw),
      kombination: { gewicht: weight, auc: auc(test, mix(weight)) }, besserAlsRegel: bootstrap(test, r => r.d.raw, r => r.rule), abweichungEinzeln: mean(delta) },
    zweitmeinung: forms(raw.verdict, have => {
      const a = have.filter(r => half.get(r.sid) === 'einstellen'), b = have.filter(r => half.get(r.sid) === 'kontrolle');
      const t = thresholdFor(a);
      return { schwelle: t, erkannt: b.filter(r => !r.ok && r.p < t).length / b.filter(r => !r.ok).length, fehlalarm: b.filter(r => r.ok && r.p < t).length / b.filter(r => r.ok).length };
    }),
    quellenabdeckung: forms(raw.coverage, have => ({ durchgelassen: have.filter(r => !r.ok && r.p >= 0.9).length, erkannt: have.filter(r => r.ok && r.p >= 0.9).length })),
    gemeinsam: forms(raw.together, have => { const hit = have.filter(r => r.p >= 0.8);
      return { richtig: hit.length ? hit.filter(r => r.ok).length / hit.length : null, gefunden: hit.filter(r => r.ok).length / have.filter(r => r.ok).length }; }),
  };
  const stamp = result.at.slice(0, 16).replace(/[:T]/g, '-');
  fs.writeFileSync(path.join(out, `decisions-${stamp}.json`), JSON.stringify({ ...result, roh: { selection: Object.fromEntries(Object.entries(selection).map(([k, m]) => [k, Object.fromEntries(m)])), ...raw } }, null, 1));

  // Feste Fälle für den monatlichen Kontrolltest, mit der heutigen Trefferquote als Maßstab.
  const fixed = (task, own, threshold, name, count) => {
    const have = shuffle(own.filter(r => r.form === 'predicate' && r.p !== undefined), 41).slice(0, count);
    return { cases: have.map(r => ({ task, request: r.request, expected: { [name]: r.ok }, threshold })), hit: have.length ? have.filter(r => (r.p >= threshold) === r.ok).length / have.length : undefined };
  };
  const { THRESHOLDS } = require('../lib/decisions.ts');
  const parts = { verdict: fixed('verdict', raw.verdict, THRESHOLDS.verdict, 'gestuetzt', 50), coverage: fixed('coverage', raw.coverage, THRESHOLDS.coverage, 'reicht_1', 25),
    together: fixed('together', raw.together, THRESHOLDS.together, `gemeinsam_1_${Q.EARLIER_FROM}`, 25) };
  if (!stopped) fs.writeFileSync(path.join(out, 'kontrolle.json'), JSON.stringify({ version: Q.QUESTIONS_VERSION,
    baseline: Object.fromEntries(Object.entries(parts).filter(([, p]) => p.cases.length).map(([k, p]) => [k, p.hit])), cases: Object.values(parts).flatMap(p => p.cases) }));
  console.log(JSON.stringify(result, null, 2));
}
if (require.main === module) main().catch(e => { console.error('Messlauf abgebrochen:', e.message); process.exitCode = 1; });
