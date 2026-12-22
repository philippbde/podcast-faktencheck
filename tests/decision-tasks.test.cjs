const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('../scripts/typescript.cjs');

/** Echte Module samt SQLite in einem eigenen Ordner; nur das Netz ist ersetzt. */
function world(t, config = {}, reply = () => 0.5) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'decision-tasks-'));
  const modules = { './bus': { publish() {}, publishResync() {} }, './seed': { DEMO_ID: 'demo', seedDemo() {} } };
  const global = {}, requests = [];
  const net = { fail: false };
  const fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ url, body });
    if (net.fail) return { ok: false, status: 429 };
    return { ok: true, json: async () => ({ usage: { input_tokens: net.tokens ?? 1000 },
      answers: body.questions.map(q => ({ type: 'predicate', name: q.name, probability: reply(q.name, body) })) }) };
  };
  function load(name) {
    if (modules[name]) return modules[name];
    const exports = modules[name] = {};
    const file = path.join(__dirname, '../lib', name.replace(/^(\.|@\/lib)\//, '') + '.ts');
    new Function('exports', 'require', 'process', 'fetch', 'globalThis', 'console', ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText)(exports, id => /^\.\/|^@\/lib\//.test(id) ? load(id) : require(id), { cwd: () => dir, env: {} }, fetch, global, { ...console, warn() {} });
    return exports;
  }
  load('./settings').saveSettings({ openaiKey: 'test', decisions: { ...load('./decisions').defaults, ...config } });
  const db = load('./db');
  db.createSession({ id: 's', title: 'Geheimer Titel', source: 'episode', sourceUrl: null, audioUrl: null, summary: '', status: 'running', createdAt: '2026-12-01', mode: 'complete', progress: '', costUsd: 0, analyzedUntil: 0, contextNotes: '' });
  t.after(() => { db.db().close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const rows = task => db.db().prepare('SELECT * FROM decisions WHERE task = ? ORDER BY id').all(task);
  return { dir, load, db, requests, net, rows, tasks: load('./decision-tasks') };
}
const claim = (text, extra = {}) => ({ text, quote: text, type: 'statistic', checkworthiness: 0.7, aside: false, ...extra });
const stored = (id, extra = {}) => ({ ...claim('Aussage ' + id), id, aspectId: 'a', start: 0, verdict: 'false', finding: 'Nein', sources: [{ title: 'T', url: 'u', snippet: 'Stelle' }], ...extra });

test('ausgeschaltete Aufgaben fragen nichts an', async t => {
  const w = world(t);
  assert.equal(await w.tasks.selectClaims('s', w.db.getSnapshot('s'), [claim('Eins')], 0.75), undefined);
  assert.equal(await w.tasks.doubtful('s', stored('c'), true), false);
  assert.equal(await w.tasks.covered('s', [{ id: 'c', text: 'x', excerpts: [] }]), false);
  assert.equal(await w.tasks.needsAssessment('s', { basis: {} }, []), true);
  assert.equal(w.tasks.drawSample('s', [{ id: 'c', start: 1799 }]), undefined);
  assert.equal(w.requests.length, 0);
});

test('Beobachten fragt gebündelt, protokolliert und ändert nichts', async t => {
  const w = world(t, { selection: 'observe', together: 'observe' }, name => name.startsWith('gemeinsam') ? 0.95 : 0.6);
  const claims = [claim('Die Miete stieg 2024 in Berlin um zehn Prozent.'), claim('Die Miete in Berlin stieg 2024 stark.'), claim('Meinung', { type: 'opinion' }), claim('Nebenbei', { aside: true }), claim('die miete stieg 2024 in Berlin um zehn Prozent')];
  const selection = await w.tasks.selectClaims('s', w.db.getSnapshot('s'), claims, 0.75);
  assert.equal(selection.scores.size, 0);
  assert.equal(selection.ids.size, claims.length);
  await selection.done;
  assert.equal(w.requests.length, 1);
  const { body } = w.requests[0];
  assert.deepEqual(body.questions.map(q => q.name), ['risiko_1', 'kern_1', 'risiko_2', 'kern_2', 'gemeinsam_2_1']);
  assert.deepEqual(body.prompt_cache_options, { mode: 'explicit' });
  assert.ok(!JSON.stringify(body).includes('Geheimer Titel'));
  assert.equal(w.rows('selection').length, 2);
  assert.equal(w.rows('together')[0].claim_id, selection.ids.get(claims[1]));
  assert.deepEqual(w.load('./decide').partnersOf('s', selection.ids.get(claims[1])), [], 'Beobachten verbindet nichts');
  const call = w.db.db().prepare("SELECT * FROM ai_calls WHERE stage = 'Decisions'").get();
  assert.equal(call.detail, 'selection+together');
  assert.ok(Math.abs(call.paid_usd - 0.0001) < 1e-9);
  assert.ok(Math.abs(w.db.getSnapshot('s').session.costUsd - 0.0001) < 1e-9);
  assert.equal(w.load('./decide').decisionReport().tasks.selection.answers, 2);
  const plain = value => {
    if (!value || typeof value !== 'object') return;
    assert.ok(Object.getPrototypeOf(value), 'Die Seite kann nur einfache Objekte an den Browser geben');
    Object.values(value).forEach(plain);
  };
  plain(w.load('./decide').decisionReport());
  w.db.deleteSession('s');
  assert.equal(w.rows('selection').length, 0);
});

test('aktive Prüfauswahl gilt erst mit genügend Vergleichswerten', async t => {
  const w = world(t, { selection: 'on' }, () => 0.9);
  const fresh = claim('Neu');
  assert.equal((await w.tasks.selectClaims('s', w.db.getSnapshot('s'), [fresh], 0.75)).scores.size, 0);
  w.load('./decide').record('s', Array.from({ length: 100 }, (_, i) => ({ task: 'selection', probability: i / 100, mode: 'on', would: false, detail: { worth: i < 80 ? 0.5 : 0.8 } })));
  const other = claim('Anders');
  const { ids, scores } = await w.tasks.selectClaims('s', w.db.getSnapshot('s'), [other], 0.75);
  const checkScore = scores.get(ids.get(other));
  assert.ok(checkScore >= 0.75);
  assert.equal(w.tasks.worthOf()({ checkworthiness: 0.1, checkScore }), checkScore);
  w.load('./settings').saveSettings({ decisions: { ...w.load('./decisions').defaults, selection: 'observe' } });
  assert.ok(w.tasks.worthOf()({ ...other, checkworthiness: 0.1, checkScore }) < 0.6);
});

test('die Prüfauswahl ohne KI verbindet Zweifel und Wichtigkeit', () => {
  const { checkValue } = require('../scripts/pure-modules.cjs')('./check-rule');
  const plain = claim('Berlin hat einen Bürgermeister.', { type: 'historical' });
  const doubtful = claim('Deutschland zahlt weltweit die höchsten Strompreise, weil mehr als die Hälfte des Preises aus Steuern und Abgaben besteht.');
  assert.ok(checkValue({ ...doubtful, checkworthiness: 0.7 }) >= 0.75);
  assert.ok(checkValue({ ...doubtful, checkworthiness: 0.1 }) < 0.75, 'Nebensächliches bleibt außen vor');
  assert.ok(checkValue({ ...plain, checkworthiness: 0.7 }) < 0.6);
  for (const c of [plain, doubtful]) {
    let last = -1;
    for (let w = 0; w <= 1; w += 0.05) {
      const v = checkValue({ ...c, checkworthiness: w });
      assert.ok(v >= last && v >= 0 && v <= 1);
      last = v;
    }
  }
});

test('die Umrechnung lässt gleich viele Aussagen über beide Schwellen', t => {
  const { calibrate } = world(t).load('./decisions');
  const samples = Array.from({ length: 200 }, (_, i) => ({ raw: ((i * 37) % 200) / 250, worth: ((i * 53) % 100) / 100 }));
  for (const limit of [0.75, 0.6]) {
    assert.equal(samples.filter(s => calibrate(s.raw, samples) >= limit).length, samples.filter(s => s.worth >= limit).length);
  }
  assert.equal(calibrate(0.5, samples.slice(0, 49)), undefined);
});

test('nach drei Fehlern pausieren die Anfragen, am Tageslimit gehen keine mehr hinaus', async t => {
  const w = world(t, { verdict: 'on' }, () => 0.1);
  w.net.fail = true;
  for (let i = 0; i < 5; i++) assert.equal(await w.tasks.doubtful('s', stored('c' + i), true), false);
  assert.equal(w.requests.length, 3);
  assert.equal(w.load('./decide').decisionReport().tasks.verdict.failed, 3);
  const v = world(t, { verdict: 'on' }, () => 0.1);
  v.net.tokens = 3e6; // 0,30 $
  assert.equal(await v.tasks.doubtful('s', stored('a'), true), true);
  assert.equal(await v.tasks.doubtful('s', stored('b'), true), false);
  assert.equal(v.requests.length, 1);
});

test('Zweitmeinung fragt nur zu kritischen Urteilen und wirkt höchstens einmal je Aussage', async t => {
  const w = world(t, { verdict: 'on' }, () => 0.1);
  assert.equal(await w.tasks.doubtful('s', stored('c', { verdict: 'true' }), true), false);
  assert.equal(await w.tasks.doubtful('s', stored('c'), false), false, 'nicht bei Kostenbremse');
  assert.equal(w.requests.length, 0);
  assert.equal(await w.tasks.doubtful('s', stored('c'), true), true);
  assert.equal(await w.tasks.doubtful('s', stored('c'), true), false);
  assert.equal(w.requests.length, 1);
});

test('Quellenabdeckung braucht Sicherheit für jede Aussage', async t => {
  const w = world(t, { coverage: 'on' }, name => name === 'reicht_1' ? 0.95 : 0.7);
  const one = { id: 'a', text: 'x', excerpts: [{ title: 'T', snippet: 'S' }] };
  assert.equal(await w.tasks.covered('s', [one]), true);
  assert.equal(await w.tasks.covered('s', [one, { ...one, id: 'b' }]), false);
});

test('Einordnung bei Bedarf übernimmt nur bei klarem Nein', async t => {
  let p = 0.1;
  const w = world(t, { assessment: 'on' }, () => p);
  const previous = { ownerId: 'a', researchGroup: 'g', thesis: 'These', points: [], support: 'strong', supportNote: '', basis: { a: 'true' } };
  assert.equal(await w.tasks.needsAssessment('s', previous, [stored('b')]), false);
  p = 0.5;
  assert.equal(await w.tasks.needsAssessment('s', previous, [stored('b')]), true);
  assert.deepEqual(w.rows('assessment').map(r => r.would), [1, 0]);
});

test('die Stichprobe zieht höchstens eine Aussage je halbe Stunde', t => {
  const w = world(t, { selection: 'observe' });
  const skipped = Array.from({ length: 60 }, (_, i) => ({ id: 'c' + i, start: i * 60 + 59 }));
  const drawn = [];
  for (let i = 0; i < 5; i++) drawn.push(w.tasks.drawSample('s', skipped));
  assert.equal(drawn.filter(Boolean).length, 2);
});

test('Antworten werden über den Namen zugeordnet, Verweigerungen fehlen', t => {
  const { readAnswers, decisionSpend } = world(t).load('./openai-decisions');
  const questions = ['a', 'b', 'c'].map(name => ({ type: 'predicate', name, instructions: '' }));
  const answers = readAnswers([{ type: 'predicate', name: 'c', probability: 0.3 }, { type: 'refusal', name: 'b' }, { type: 'predicate', name: 'a', probability: 2 }], questions);
  assert.deepEqual([...answers], [['c', { probability: 0.3 }]]);
  assert.equal(readAnswers([{ type: 'predicate', probability: 0.4 }], questions).size, 0, 'ohne Namen zählt die Reihenfolge nur bei voller Zahl');
  const spend = decisionSpend({ input_tokens: 3000, input_tokens_details: { cached_tokens: 1000, cache_write_tokens: 1000 } }, 5);
  assert.ok(Math.abs(spend.tokensUsd - (0.0001 + 0.00001 + 0.000125)) < 1e-12);
});

test('fällt der Kontrolltest ab, geht die Aufgabe zurück auf Beobachten', async t => {
  const w = world(t, { verdict: 'on', coverage: 'on' }, name => name === 'gestuetzt' ? 0.9 : 0.95);
  const { QUESTIONS_VERSION } = w.load('./decision-questions');
  const one = (task, name, want) => ({ task, threshold: 0.5, expected: { [name]: want }, request: { system: '', data: {}, questions: [{ type: 'predicate', name, instructions: '' }] } });
  fs.mkdirSync(path.join(w.dir, 'data/messung'), { recursive: true });
  fs.writeFileSync(path.join(w.dir, 'data/messung/kontrolle.json'), JSON.stringify({ version: QUESTIONS_VERSION, baseline: { verdict: 0.9, coverage: 0.9 },
    cases: [one('verdict', 'gestuetzt', true), one('verdict', 'gestuetzt', false), one('coverage', 'reicht_1', true)] }));
  const control = w.load('./decision-control');
  await control.runControlIfDue();
  const { decisions } = w.load('./settings').getSettings();
  assert.deepEqual([decisions.verdict, decisions.coverage], ['observe', 'on']);
  assert.deepEqual(control.controlState().lowered, ['verdict']);
  await control.runControlIfDue();
  assert.equal(w.requests.length, 3, 'erst nach einem Monat wieder');
});

test('Kennzahlen des Messlaufs', () => {
  const { auc, bootstrap, thresholdFor } = require('../scripts/evaluate-decisions.cjs');
  const rows = Array.from({ length: 40 }, (_, i) => ({ sid: 's' + (i % 4), problem: i % 5 === 0, good: i % 5 === 0 ? 1 : 0, bad: 0 }));
  assert.equal(auc(rows, r => r.good), 1);
  assert.equal(auc(rows, r => r.bad), 0.5);
  assert.equal(bootstrap(rows, r => r.good, r => r.bad, 50), 1);
  assert.equal(thresholdFor([{ ok: true, p: 0.8 }, { ok: true, p: 0.9 }]), 0.8);
});

const talk = (extra = {}) => ({
  session: { id: 's', title: 'Geheimer Titel', mode: 'live', profile: 'Nachrichtenrunde' }, speakers: [], segments: [],
  topics: [{ id: 't', title: 'Energie', position: 0 }], aspects: [{ id: 'a', topicId: 't', title: 'Strompreise', position: 0 }, { id: 'b', topicId: 't', title: 'Gas', position: 1 }],
  claims: [stored('c1', { aspectId: 'a', researchGroup: 'Netzentgelte', start: 10 })],
  contexts: [{ ownerId: 'a', researchGroup: 'Netzentgelte', at: 10, text: 'Es geht um Netzentgelte.', centralClaimId: null, current: true }], ...extra });
const spoken = [{ id: 'g1', text: 'Kommen wir zur nächsten Meldung.' }];
const settled = () => new Promise(resolve => setTimeout(resolve, 5));

test('Themensprung: Beobachten gibt keinen Hinweis und vergleicht mit der Gliederung', async t => {
  const w = world(t, { shift: 'observe' }, () => 0.9);
  const before = talk();
  const shift = await w.tasks.topicShift('s', before, [], spoken);
  assert.equal(shift.hint, undefined);
  shift.settle(talk({ claims: [...before.claims, stored('c2', { aspectId: 'a', researchGroup: 'Netzentgelte', start: 20 })] }));
  await settled();
  const [row] = w.rows('shift');
  assert.equal(row.would, 1, 'Hinweis „neues Thema“, die Gliederung blieb beim alten');
  assert.deepEqual(JSON.parse(row.detail), { hint: 'new', jumped: false, from: 'g1', to: 'g1' });
  assert.ok(!JSON.stringify(w.requests[0].body).includes('Geheimer Titel'));
  assert.match(w.load('./decide').decisionReport().tasks.shift.note, /Eindeutig waren 1 Antworten, bei 0/);
  assert.equal(await w.tasks.topicShift('s', talk({ session: { ...before.session, mode: 'complete' } }), [], spoken), undefined);
  assert.equal(await w.tasks.topicShift('s', talk({ topics: [], aspects: [], claims: [], contexts: [] }), [], spoken), undefined);
  assert.equal(w.requests.length, 1);
});

test('Themensprung: aktiv kommt nur bei eindeutiger Antwort ein Hinweis', async t => {
  for (const [p, hint] of [[0.85, 'new'], [0.5, undefined], [0.1, 'same']]) {
    const w = world(t, { shift: 'on' }, () => p);
    assert.equal((await w.tasks.topicShift('s', talk(), [], spoken)).hint, hint);
  }
  const w = world(t, { shift: 'on' });
  w.net.fail = true;
  assert.equal((await w.tasks.topicShift('s', talk(), [], spoken)).hint, undefined, 'ohne Antwort wie bisher');
});

test('Gliederungsprüfung: aktiv entfällt sie nur, wenn beide Fragen klar Nein ergeben und sie entfallen darf', async t => {
  const quiet = world(t, { outline: 'on' }, () => 0.1);
  assert.equal((await quiet.tasks.outlineCheck('s', talk(), spoken, true)).skip, true);
  await settled();
  assert.equal(quiet.rows('outline')[0].would, 1);
  assert.equal(await quiet.tasks.outlineCheck('s', talk(), spoken, false), undefined, 'muss laufen, also keine Frage');
  assert.equal(await quiet.tasks.outlineCheck('s', talk({ session: { mode: 'live', profile: '' } }), spoken, true), undefined);
  assert.equal(quiet.requests.length, 1);
  const missing = world(t, { outline: 'on' }, name => name === 'nachtrag' ? 0.6 : 0);
  assert.equal((await missing.tasks.outlineCheck('s', talk(), spoken, true)).skip, false);
  const down = world(t, { outline: 'on' });
  down.net.fail = true;
  assert.equal((await down.tasks.outlineCheck('s', talk(), spoken, true)).skip, false);
});

test('Gliederungsprüfung: Beobachten hält fest, ob eine entfallene Prüfung etwas geändert hätte', async t => {
  const w = world(t, { outline: 'observe' }, () => 0.1);
  const s = talk(), none = { claims: [], move_claims: [], merge_claims: [], move_aspects: [], merge_topics: [], weights: [] };
  const check = await w.tasks.outlineCheck('s', s, spoken, true);
  assert.equal(check.skip, false);
  assert.equal(w.tasks.outlineChanges(s, { ...none, move_claims: [{ claim: 'c1', aspect: 'a', research_group: 'Netzentgelte' }], weights: [{ claim: 'c1', aside: false }] }), 0, 'gleicher Platz ist keine Änderung');
  check.settle(w.tasks.outlineChanges(s, { ...none, move_claims: [{ claim: 'c1', aspect: 'b', research_group: null }] }));
  await settled();
  assert.equal(w.load('./decide').decisionReport().tasks.outline.note, '1 davon hätten etwas geändert');
});
