const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../scripts/typescript.cjs');
const { DatabaseSync } = require('node:sqlite');

const root = path.join(__dirname, '..');
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const context = { exports: {}, console, process, Date, Math, JSON, setTimeout, clearTimeout };
  context.globalThis = context;
  context.require = (n) => n === './db' ? {} : n.startsWith('./') ? load(`lib/${n.slice(2)}.ts`) : require(n);
  cache.set(file, context.exports);
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  return context.exports;
}
const A = load('lib/analytics.ts');
const prices = load('lib/prices.ts');
const { spendsOf } = load('lib/claude-cli.ts');

/** Leere App-DB mit dem echten Schema aus lib/db.ts (ohne Server). */
function freshDb() {
  const d = new DatabaseSync(':memory:');
  const src = fs.readFileSync(path.join(root, 'lib/db.ts'), 'utf8');
  d.exec(/const SCHEMA = `([\s\S]*?)`;/.exec(src)[1]);
  for (const sql of [
    "ALTER TABLE claims ADD COLUMN finding TEXT NOT NULL DEFAULT ''",
    'ALTER TABLE claims ADD COLUMN research_group TEXT',
    'ALTER TABLE claims ADD COLUMN aside INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE claims ADD COLUMN by_user INTEGER NOT NULL DEFAULT 0',
    "ALTER TABLE claims ADD COLUMN user_note TEXT NOT NULL DEFAULT ''",
    'ALTER TABLE segments ADD COLUMN manual_speaker_id TEXT',
    "ALTER TABLE segments ADD COLUMN kind TEXT NOT NULL DEFAULT 'conversation'",
    'ALTER TABLE segments ADD COLUMN quoted TEXT',
    'ALTER TABLE speakers ADD COLUMN alias_of TEXT',
    "ALTER TABLE sessions ADD COLUMN focus TEXT NOT NULL DEFAULT ''",
  ]) d.exec(sql);
  d.prepare("INSERT INTO sessions (id,title,source,status,created_at,mode,analyzed_until) VALUES ('s1','Folge Eins','episode','done','2026-12-01T10:00:00Z','complete',3600)").run();
  d.prepare("INSERT INTO sessions (id,title,source,status,created_at,mode,analyzed_until) VALUES ('s2','Folge Zwei','live','done','2026-12-02T10:00:00Z','live',1800)").run();
  A.migrateAnalytics(d);
  return d;
}

const claim = (d, id, extra = {}) => {
  const c = { verdict: 'unchecked', sources: '[]', aspect: 'a1', group: null, aside: 0, checked_at: null, ...extra };
  d.prepare(`INSERT INTO claims (id,session_id,aspect_id,text,quote,speaker_id,start,segment_id,type,checkworthiness,verdict,confidence,reasoning,sources,checked_at,position,research_group,aside)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, c.session ?? 's1', c.aspect, `Text ${id}`, 'Zitat', 'sp', c.start ?? 10, 'g1', 'statistic', 0.8, c.verdict, null, '', c.sources, c.checked_at, 0, c.group, c.aside);
};
const events = (d, kind) => d.prepare('SELECT * FROM quality_events WHERE kind = ? ORDER BY id').all(kind).map((e) => ({ ...e, before: JSON.parse(e.before ?? 'null'), after: JSON.parse(e.after ?? 'null') }));

test('migrates old usage rows losslessly, groups them into calls and marks the CLI helper model', () => {
  const d = freshDb();
  const ins = d.prepare('INSERT INTO usage (session_id,session_title,at,purpose,service,model,quantity,unit,usd) VALUES (?,?,?,?,?,?,?,?,?)');
  // API-Faktencheck mit Websuche
  ins.run('s1', 'Folge Eins', '2026-12-01T10:00:00.000Z', 'Faktencheck', 'Claude', 'claude-sonnet-5-5', 30000, 'Tokens', 0.04);
  ins.run('s1', 'Folge Eins', '2026-12-01T10:00:00.000Z', 'Faktencheck', 'Websuche', 'Claude-Websuche', 2, 'Suchen', 0.02);
  // Abo-Faktencheck: Opus plus Haiku-Hilfsmodell, Suche damals noch ohne „(Abo)“
  ins.run('s1', 'Folge Eins', '2026-12-01T10:05:00.000Z', 'Faktencheck', 'Claude', 'claude-opus-5-5 (Abo)', 20000, 'Tokens', 0);
  ins.run('s1', 'Folge Eins', '2026-12-01T10:05:00.000Z', 'Faktencheck', 'Claude', 'claude-haiku-5-5 (Abo)', 40000, 'Tokens', 0);
  ins.run('s1', 'Folge Eins', '2026-12-01T10:05:00.000Z', 'Faktencheck', 'Websuche', 'Claude-Websuche', 1, 'Suchen', 0);
  // Gliederung über das Abo mit Haiku als Hauptmodell, Deepgram, gelöschte Folge
  ins.run('s1', 'Folge Eins', '2026-12-01T10:06:00.000Z', 'Gliederung', 'Claude', 'claude-haiku-5-5 (Abo)', 9000, 'Tokens', 0);
  ins.run('s1', 'Folge Eins', '2026-12-01T10:07:00.000Z', 'Transkription', 'Deepgram', 'Nova-3 Datei', 60, 'Minuten', 0.312);
  ins.run('gone', 'Gelöscht', '2026-12-02T09:00:00.000Z', 'Gliederung', 'Claude', 'claude-haiku-5-5', 5000, 'Tokens', 0.001);

  const sums = (table) => d.prepare(`SELECT purpose, session_id, substr(at,1,10) day, ROUND(SUM(usd),9) usd FROM ${table} GROUP BY 1,2,3 ORDER BY 1,2,3`).all();
  const before = JSON.stringify(sums('usage'));
  assert.equal(A.migrateLegacyUsage(d), 8);
  assert.equal(A.migrateLegacyUsage(d), 0, 'idempotent');
  assert.equal(JSON.stringify(sums('usage_rows')), before);
  assert.equal(d.prepare('SELECT COUNT(*) n FROM ai_calls').get().n, 5);

  const parts = d.prepare("SELECT p.* FROM ai_call_parts p WHERE call_id = (SELECT id FROM ai_calls WHERE at = '2026-12-01T10:05:00.000Z')").all();
  assert.equal(parts.find((p) => p.model === 'claude-haiku-5-5').role, 'helper');
  assert.equal(parts.find((p) => p.model === 'claude-opus-5-5').role, 'main');
  assert.equal(parts.find((p) => p.searches === 1).via, 'Abo', 'Suche mit 0 $ im Abo-Aufruf gehört zum Abo');
  const call = d.prepare("SELECT * FROM ai_calls WHERE at = '2026-12-01T10:05:00.000Z'").get();
  assert.equal(call.route, 'Abo');
  assert.equal(call.main_model, 'claude-opus-5-5');
  assert.equal(call.helper_tokens, 40000);
  assert.equal(call.list_usd, null, 'Altbestand im Abo: Tokenarten unbekannt, also kein erfundener Listenpreis');
  const glied = d.prepare("SELECT p.role FROM ai_call_parts p JOIN ai_calls c ON c.id = p.call_id WHERE c.stage = 'Gliederung' AND c.session_id = 's1'").get();
  assert.equal(glied.role, 'main', 'Haiku allein ist das Hauptmodell');
  const api = d.prepare("SELECT * FROM ai_calls WHERE at = '2026-12-01T10:00:00.000Z'").get();
  assert.equal(api.list_usd, 0.06);
  assert.equal(api.paid_usd, 0.06);

  // Später neu hinzugekommene Zeilen (z. B. von einer älteren App-Version) werden nachgezogen.
  ins.run('s2', 'Folge Zwei', '2026-12-03T09:00:00.000Z', 'Gliederung', 'Claude', 'claude-haiku-5-5', 100, 'Tokens', 0.0001);
  assert.equal(A.migrateLegacyUsage(d), 1);
});

test('subscription calls get a list price from separate token types; the CLI helper model is its own part', () => {
  const d = freshDb();
  const result = require('./fixtures/cli-result.json');
  const spends = spendsOf(result, { model: 'claude-sonnet-5-5', effort: 'low', maxTurns: 6, tools: ['WebSearch', 'WebFetch'], systemChars: 900, promptChars: 3000, systemHash: 'abc', fetches: 3, runId: 'run1', sourceCacheOffered: 2, sourceCacheHits: 1, observedMaxPromptTokens: 85_000 });
  assert.equal(spends.length, 2);
  const main = spends.find((s) => !s.helper);
  const helper = spends.find((s) => s.helper);
  assert.equal(main.model, 'claude-sonnet-5-5 (Abo)');
  assert.equal(helper.model, 'claude-haiku-5-5 (Abo)');
  assert.equal(main.tokensUsd + main.searchUsd + helper.tokensUsd, 0, 'Abo zahlt: bezahlt bleibt 0 $');
  assert.equal(main.fetches, 3);
  assert.equal(helper.fetches, 0);

  const id = A.recordCall(d, { sessionId: 's1', stage: 'Faktencheck', spends, startedAt: Date.now() - 42000, refs: { claimIds: ['c1', 'c2'] }, configKey: 'Standard', version: 'abc123' });
  const call = d.prepare('SELECT * FROM ai_calls WHERE id = ?').get(id);
  const expectMain = prices.listCost('claude-sonnet-5-5', { input: 1200, output: 2100, cacheRead: 30000, cacheWrite: 8000 }, 2);
  const expectHelper = prices.listCost('claude-haiku-5-5', { input: 24000, output: 900, cacheRead: 0, cacheWrite: 0 });
  assert.ok(Math.abs(call.list_usd - (expectMain + expectHelper)) < 1e-12);
  // 1200·2 + 8000·2,5 + 2100·10 + 30000·0,1 = 46 400 → 0,0464 $ plus 2 Suchen
  assert.ok(Math.abs(expectMain - (0.0464 + 0.02)) < 1e-12);
  assert.equal(call.paid_usd, 0);
  assert.equal(call.cli_cost_usd, 0.1834);
  assert.equal(call.route, 'Abo');
  assert.equal(call.main_model, 'claude-sonnet-5-5');
  assert.deepEqual(JSON.parse(call.helper_models), ['claude-haiku-5-5']);
  assert.equal(call.input_tokens, 25200);
  assert.equal(call.cache_read_tokens, 30000);
  assert.equal(call.cache_write_tokens, 8000);
  assert.equal(call.turns, 5);
  assert.equal(call.duration_api_ms, 38110);
  assert.equal(call.prompt_chars, 3000);
  const config = JSON.parse(A.exportRows(d, 'calls')[0].config);
  assert.equal(config.effort, 'low');
  assert.equal(config.sourceCacheOffered, 2, 'counts the two model rows of one CLI run once');
  assert.equal(config.sourceCacheHits, 1);
  assert.equal(config.observedMaxPromptTokens, 85_000);
  assert.deepEqual(JSON.parse(call.claim_ids), ['c1', 'c2']);
  const parts = d.prepare('SELECT * FROM ai_call_parts WHERE call_id = ? ORDER BY seq').all(id);
  assert.equal(parts.find((p) => p.role === 'helper').cli_cost_usd, 0.0322);
  // Die Verbrauchsansicht zählt den Aufruf einmal, Haiku bleibt als Zeile sichtbar.
  assert.equal(d.prepare('SELECT COUNT(DISTINCT call_id) n FROM usage_rows').get().n, 1);
});

test('API calls keep input, output, cache read and cache write apart; paid equals list; fallback is its own route', () => {
  const d = freshDb();
  const split = { input: 1000, output: 500, cacheRead: 20000, cacheWrite: 4000 };
  const apiSpend = { model: 'claude-sonnet-5-5', tokens: 25500, tokensUsd: prices.tokenCost('claude-sonnet-5-5', split), searches: 1, searchUsd: 0.01, via: 'API', ...split, fetches: 1, turns: 1, request: { model: 'claude-sonnet-5-5', effort: 'medium', maxTokens: 2450, durationMs: 1200 } };
  const failedAbo = { model: 'claude-sonnet-5-5 (Abo)', tokens: 300, tokensUsd: 0, searches: 0, searchUsd: 0 };
  const id = A.recordCall(d, { sessionId: 's1', stage: 'Faktencheck', spends: [failedAbo, apiSpend] });
  const c = d.prepare('SELECT * FROM ai_calls WHERE id = ?').get(id);
  assert.equal(c.route, 'Fallback');
  const p = d.prepare('SELECT * FROM ai_call_parts WHERE call_id = ? AND via = ?').get(id, 'API');
  assert.deepEqual([p.input_tokens, p.output_tokens, p.cache_read_tokens, p.cache_write_tokens, p.fetches], [1000, 500, 20000, 4000, 1]);
  assert.ok(Math.abs(p.list_usd - p.paid_usd) < 1e-12);
  assert.equal(c.input_tokens, null, 'ältere Spends ohne Aufteilung machen die Summe unbekannt statt falsch');
  assert.equal(c.list_usd, null);
  assert.equal(c.duration_ms, 1200);
  assert.equal(JSON.parse(c.config).maxTokens, 2450);
});

test('a recheck logs the old verdict, a changed verdict and failures; a restored old result is no new verdict', () => {
  const d = freshDb();
  claim(d, 'c1', { verdict: 'true', sources: '[{"url":"https://a"}]', checked_at: '2026-12-01T10:00:00Z' });
  const set = (op) => { A.opEvents(d, 's1', op); d.prepare('UPDATE claims SET verdict=?, checked_at=?, sources=? WHERE id=?').run(op.verdict, op.checkedAt, JSON.stringify(op.sources), op.claimId); };
  const check = (verdict, extra = {}) => ({ type: 'set_check', claimId: 'c1', verdict, confidence: 0.7, reasoning: 'Begründung', finding: 'Befund', sources: [{ url: 'https://b', title: 'B', snippet: 's' }], checkedAt: '2026-12-02T10:00:00Z', ...extra });

  set(check('pending', { checkedAt: '2026-12-01T10:00:00Z' }));
  assert.equal(events(d, 'recheck_started')[0].before.verdict, 'true');
  set(check('false'));
  const v = events(d, 'verdict')[0];
  assert.equal(v.before.verdict, 'true');
  assert.equal(v.after.verdict, 'false');
  assert.equal(v.after.sources, 1);

  // Neuprüfung schlägt fehl: Der alte Befund kommt zurück, das ist ein Fehlschlag, kein Urteil.
  set(check('pending', { checkedAt: '2026-12-02T10:00:00Z' }));
  set(check('false', { reasoning: 'Begründung\n\n⚠ Die erneute Prüfung ist fehlgeschlagen (Zeitüberschreitung). Oben steht …', checkedAt: '2026-12-02T10:00:00Z' }));
  const failed = events(d, 'check_failed')[0];
  assert.equal(failed.after.message, 'Zeitüberschreitung');
  assert.equal(failed.before.verdict, 'false');
  assert.equal(events(d, 'verdict').length, 1);

  // Ein abgebrochener Auftrag legt den vorigen Befund unverändert zurück.
  set(check('pending', { checkedAt: '2026-12-02T10:00:00Z' }));
  set(check('false', { checkedAt: '2026-12-02T10:00:00Z' }));
  assert.equal(events(d, 'verdict').length, 1);

  claim(d, 'c2');
  A.opEvents(d, 's1', { type: 'set_check', claimId: 'c2', verdict: 'unchecked', confidence: null, reasoning: 'Prüfung fehlgeschlagen: Kein Guthaben', finding: '', sources: [], checkedAt: null });
  assert.equal(events(d, 'check_failed')[1].after.message, 'Kein Guthaben');
});

test('the verdict event points to the check call that produced it, also in a batch', () => {
  const d = freshDb();
  claim(d, 'c1', { verdict: 'pending' });
  claim(d, 'c2', { verdict: 'pending' });
  const id = A.recordCall(d, { sessionId: 's1', stage: 'Faktencheck', spends: [], refs: { claimIds: ['c1', 'c2'] } });
  for (const c of ['c1', 'c2']) A.opEvents(d, 's1', { type: 'set_check', claimId: c, verdict: 'true', confidence: 0.9, reasoning: 'r', finding: 'f', sources: [], checkedAt: '2026-12-02T10:00:00Z' });
  assert.deepEqual(events(d, 'verdict').map((e) => e.call_id), [id, id]);
  assert.equal(events(d, 'verdict')[0].before, null);
});

test('rewording, objections, own facts and speaker fixes are logged with time and before/after values', () => {
  const d = freshDb();
  claim(d, 'c1');
  d.prepare("INSERT INTO segments (id,session_id,speaker_id,start,end,text) VALUES ('g1','s1','sp1',0,5,'Hallo')").run();
  A.opEvents(d, 's1', { type: 'update_claim', claimId: 'c1', text: 'Neuer Text', quote: 'Zitat', checkworthiness: 0.9 });
  const t = events(d, 'claim_text')[0];
  assert.equal(t.before.text, 'Text c1');
  assert.equal(t.after.text, 'Neuer Text');
  assert.match(t.at, /^\d{4}-\d{2}-\d{2}T/);
  A.opEvents(d, 's1', { type: 'claim_note', claimId: 'c1', note: 'Stimmt nicht, es waren 2019 nicht 2020' });
  assert.equal(events(d, 'user_note')[0].actor, 'user');
  A.opEvents(d, 's1', { type: 'add_claim', claim: { id: 'u1', aspectId: 'a1', text: 'Eigener Fakt', segmentId: 'g1', start: 1, byUser: true } });
  assert.equal(events(d, 'user_claim')[0].after.text, 'Eigener Fakt');
  A.opEvents(d, 's1', { type: 'set_segment_speaker', segmentId: 'g1', speakerId: 'sp2' });
  assert.deepEqual(events(d, 'user_speaker')[0].before, { speakerId: 'sp1', manual: null });
  // Umbenennung durch die KI ist kein Nutzerereignis, durch den Nutzer schon.
  A.opEvents(d, 's1', { type: 'rename_speaker', id: 'sp1', name: 'Anna' });
  A.withCause({ actor: 'user' }, () => A.opEvents(d, 's1', { type: 'rename_speaker', id: 'sp1', name: 'Anna' }));
  assert.equal(events(d, 'user_rename_speaker').length, 1);
  // Live-Gliederung: neue Fakten sind normal, im Kontrollgang nachgetragene werden gezählt.
  A.opEvents(d, 's1', { type: 'add_claim', claim: { id: 'n1', aspectId: 'a1', text: 'Live', start: 1 } });
  A.withCause({ stage: 'Kontrollgang', callId: 'call_x' }, () => A.opEvents(d, 's1', { type: 'add_claim', claim: { id: 'n2', aspectId: 'a1', text: 'Nachgetragen', start: 1 } }));
  const added = events(d, 'review_added');
  assert.equal(added.length, 1);
  assert.equal(added[0].call_id, 'call_x');
});

test('the review diff logs moved, merged and reweighed facts with the cause; user corrections stay out', () => {
  const d = freshDb();
  claim(d, 'x', { group: 'Alt' });
  claim(d, 'y');
  claim(d, 'z');
  claim(d, 'w');
  A.withCause({ stage: 'Kontrollgang', callId: 'call_r' }, () => A.structureEvents(d, 's1', [
    { id: 'x', aspectId: 'a2', researchGroup: 'Neu' },
    { id: 'y', aspectId: 'a1', aside: true },
    { id: 'z', aspectId: 'a1' },
  ], [{ from: 'z', into: 'w' }]));
  const moved = events(d, 'review_moved');
  assert.equal(moved.length, 1);
  assert.deepEqual(moved[0].before, { aspectId: 'a1', researchGroup: 'Alt' });
  assert.equal(moved[0].call_id, 'call_r');
  assert.equal(moved[0].stage, 'Kontrollgang');
  assert.deepEqual(events(d, 'review_aside')[0].after, { aside: true });
  // restructure tauscht from/into, wenn die Quelle schon geprüft war: w verschwindet in z.
  assert.equal(events(d, 'review_merged')[0].claim_id, 'w');
  assert.equal(events(d, 'review_merged')[0].after.into, 'z');
});

test('assessment versions are logged instead of silently replaced', () => {
  const d = freshDb();
  const a = (thesis) => ({ type: 'topic_assessment', assessment: { ownerId: 't1', researchGroup: null, thesis, points: ['a', 'b'], support: 'partial', keyClaimIds: ['c1'] } });
  A.opEvents(d, 's1', a('Erste These'));
  d.prepare("INSERT INTO topic_assessments (session_id,owner_id,research_group,data) VALUES ('s1','t1','',?)").run(JSON.stringify({ thesis: 'Erste These', points: ['a'], support: 'weak' }));
  A.opEvents(d, 's1', a('Zweite These'));
  const e = events(d, 'assessment');
  assert.equal(e[0].before, null);
  assert.equal(e[1].before.thesis, 'Erste These');
  assert.equal(e[1].after.thesis, 'Zweite These');
});

test('outline retries and validation failures become events', () => {
  const d = freshDb();
  const s = (n) => ({ model: 'claude-haiku-5-5', tokens: n, tokensUsd: 0.001, searches: 0, searchUsd: 0, via: 'API', input: n, output: 0, cacheRead: 0, cacheWrite: 0, turns: 1 });
  A.recordCall(d, { sessionId: 's1', stage: 'Gliederung', spends: [s(10), s(20)] });
  A.recordCall(d, { sessionId: 's1', stage: 'Gliederung', spends: [s(10), s(20)], error: new Error('Gliederung unvollständig (Tokenlimit erreicht).') });
  assert.equal(events(d, 'outline_retry').length, 2);
  assert.equal(events(d, 'outline_retry')[0].after.attempts, 2);
  assert.match(events(d, 'outline_invalid')[0].after.message, /Tokenlimit/);
  assert.equal(d.prepare('SELECT ok FROM ai_calls WHERE error IS NOT NULL').get().ok, 0);
});

test('metrics are normalized per conversation hour and per checked fact and can be filtered', () => {
  const d = freshDb();
  const split = (input, output) => ({ input, output, cacheRead: 0, cacheWrite: 0 });
  const sp = (model, via, input, output, extra = {}) => {
    const t = split(input, output);
    const list = prices.tokenCost(model, t);
    return { model: via === 'Abo' ? `${model} (Abo)` : model, tokens: input + output, tokensUsd: via === 'Abo' ? 0 : list, searches: 0, searchUsd: 0, via, ...t, turns: 1, ...extra };
  };
  // Zwei halbe Stunden Gliederung (überlappend gebucht) = 1 Gesprächsstunde
  A.recordCall(d, { sessionId: 's1', sessionMode: 'complete', stage: 'Gliederung', spends: [sp('claude-haiku-5-5', 'API', 1_000_000, 0)], refs: { spanFrom: 0, spanTo: 1800 }, configKey: 'A' });
  A.recordCall(d, { sessionId: 's1', sessionMode: 'complete', stage: 'Gliederung', spends: [sp('claude-haiku-5-5', 'API', 1_000_000, 0)], refs: { spanFrom: 1700, spanTo: 3600 }, configKey: 'A' });
  // Faktencheck über das Abo: 1 $ Listenpreis (500 000 Input-Tokens Sonnet), bezahlt 0 $
  A.recordCall(d, { sessionId: 's1', sessionMode: 'complete', stage: 'Faktencheck', spends: [sp('claude-sonnet-5-5', 'Abo', 500_000, 0)], configKey: 'A', startedAt: Date.now() - 4000 });
  A.recordCall(d, { sessionId: 's1', sessionMode: 'complete', stage: 'Faktencheck', spends: [], error: new Error('Zeitüberschreitung'), configKey: 'A' });
  claim(d, 'c1', { verdict: 'true', sources: '[{"url":"x"}]', checked_at: new Date().toISOString() });
  claim(d, 'c2', { verdict: 'false', sources: '[]', checked_at: new Date().toISOString() });
  claim(d, 'c3', { verdict: 'unsupported', checked_at: new Date().toISOString() });
  claim(d, 'c4', { verdict: 'unchecked' });
  A.recordEvent(d, { sessionId: 's1', kind: 'review_moved' });
  A.recordEvent(d, { sessionId: 's1', kind: 'review_added' });
  A.recordEvent(d, { sessionId: 's1', kind: 'verdict', claimId: 'c2', before: { verdict: 'true' }, after: { verdict: 'false' } });
  A.recordEvent(d, { sessionId: 's1', kind: 'verdict', claimId: 'c1', before: { verdict: 'true' }, after: { verdict: 'true' } });

  const r = A.analyticsReport(d, {});
  assert.equal(r.hours, 1);
  const glied = r.byStage.find((s) => s.stage === 'Gliederung');
  assert.ok(Math.abs(glied.listPerHour - 0.2) < 1e-9);
  const check = r.byStage.find((s) => s.stage === 'Faktencheck');
  assert.ok(Math.abs(check.listUsd - 1) < 1e-9);
  assert.equal(check.paidUsd, 0);
  assert.equal(check.errorRate, 0.5);
  assert.equal(r.totals.checkedFacts, 3);
  assert.ok(Math.abs(r.totals.listPerCheckedFact - 1 / 3) < 1e-9);
  assert.equal(r.totals.paidPerCheckedFact, 0);
  assert.ok(Math.abs(r.totals.claudeListPerHour - 1.2) < 1e-9);
  assert.equal(r.totals.aboShareCalls, 0.25);
  assert.equal(r.quality.reviewCorrections, 2);
  assert.equal(r.quality.reviewCorrectionsPerHour, 2);
  assert.equal(r.quality.verdictChanges, 1);
  assert.equal(r.quality.verdictChangeRate, 0.5);
  assert.equal(r.quality.factsWithoutSource, 1);
  assert.equal(r.quality.factsUnsupported, 1);
  assert.equal(r.bySession[0].checkedFacts, 3);

  // Filter: Modus, Konfiguration, Modell
  assert.equal(A.analyticsReport(d, { mode: 'live' }).totals.calls, 0);
  assert.equal(A.analyticsReport(d, { model: 'claude-sonnet-5-5' }).totals.calls, 1);
  const byConfig = A.analyticsReport(d, { config: 'A' });
  assert.equal(byConfig.quality.attributable, false);
  assert.equal(byConfig.quality.reviewCorrections, 0, 'Ereignisse ohne Aufruf lassen sich keiner Konfiguration zuordnen');
  assert.equal(A.analyticsReport(d, { to: '2000-01-01' }).totals.calls, 0);
  const opts = A.analyticsOptions(d);
  assert.deepEqual(opts.configs.map((c) => c.value), ['A']);
  // Export als CSV
  const csv = A.toCsv(A.exportRows(d, 'calls', {}));
  assert.match(csv.split('\n')[0], /^id,session_id,/);
  assert.equal(csv.trim().split('\n').length, 5);
});

test('a frozen test set is reproducible, independent of later edits, and takes validated gold labels', () => {
  const d = freshDb();
  d.prepare("INSERT INTO speakers (id,session_id,label,name,color) VALUES ('sp','s1','A','Anna',1)").run();
  for (let i = 0; i < 40; i++) d.prepare('INSERT INTO segments (id,session_id,speaker_id,start,end,text) VALUES (?,?,?,?,?,?)').run(`g${i}`, 's1', 'sp', i * 60, i * 60 + 55, `Satz ${i}`);
  d.prepare("INSERT INTO episode_transcripts (session_id, segments) VALUES ('s2', ?)").run(JSON.stringify([{ speaker: 0, start: 0, end: 4, text: 'Roh' }]));
  claim(d, 'c1', { start: 600, verdict: 'true' });
  const one = A.freezeTestSet(d, { name: 'Basis', windowMinutes: 10, seed: 'x' });
  const two = A.freezeTestSet(d, { name: 'Basis 2', windowMinutes: 10, seed: 'x' });
  assert.deepEqual(one.items.map((i) => [i.sessionId, i.start]), two.items.map((i) => [i.sessionId, i.start]));
  assert.throws(() => A.freezeTestSet(d, { name: 'Basis' }), /gibt es schon/);
  const item = d.prepare("SELECT * FROM test_set_items WHERE set_id = ? AND session_id = 's1'").get(one.id);
  assert.ok(item.end - item.start <= 600);
  assert.equal(JSON.parse(item.segments)[0].speaker, 'Anna');
  d.prepare("UPDATE segments SET text = 'geändert' WHERE session_id = 's1'").run();
  d.prepare("DELETE FROM claims").run();
  const again = d.prepare("SELECT segments FROM test_set_items WHERE set_id = ? AND session_id = 's1'").get(one.id);
  assert.ok(!again.segments.includes('geändert'));
  const raw = d.prepare("SELECT segments FROM test_set_items WHERE set_id = ? AND session_id = 's2'").get(one.id);
  assert.match(raw.segments, /Roh/);

  A.addGoldLabel(d, { setId: one.id, itemId: item.item_id, claimId: 'c1', kind: 'verdict', value: 'false' });
  A.addGoldLabel(d, { setId: one.id, itemId: item.item_id, kind: 'missed', value: 'Übersehene Zahl', start: 620 });
  assert.throws(() => A.addGoldLabel(d, { setId: one.id, itemId: item.item_id, kind: 'verdict', value: 'vielleicht' }), /Ungültiges Urteil/);
  assert.throws(() => A.addGoldLabel(d, { setId: one.id, itemId: 'nope', kind: 'aside', value: 'yes' }), /nicht in der Testmenge/);
  assert.equal(A.goldLabels(d, one.id).length, 2);
  assert.equal(A.listTestSets(d).find((s) => s.id === one.id).labels, 2);
});

test('logging never throws into the pipeline', () => {
  const broken = { prepare() { throw new Error('DB weg'); } };
  const before = A.analyticsErrors().count;
  assert.equal(A.safely(() => A.recordCall(broken, { sessionId: 's1', stage: 'Gliederung', spends: [] }), undefined), undefined);
  assert.equal(A.analyticsErrors().count, before + 1);
});

test('model charges keep provider identity, unknown prices and the selected routing plan separate', () => {
  const d = freshDb();
  const routing = { requested: 'test-primary', targets: [{ via: 'API', model: 'test-primary' }] };
  A.recordCall(d, { sessionId: 's1', stage: 'Übersicht', config: { routing },
    spends: [{ service: 'Example', model: 'test-replacement', via: 'API', input: 5, output: 5,
      tokens: 10, tokensUsd: 0.02, searches: 0, searchUsd: 0, attempt: 1 }] });
  const call = d.prepare('SELECT * FROM ai_calls').get();
  assert.equal(call.list_usd, null);
  assert.equal(call.paid_usd, 0.02);
  assert.equal(call.main_model, 'test-replacement');
  assert.equal(JSON.parse(call.config).attempt, 1);
  assert.deepEqual(JSON.parse(call.config).routing, routing);
  assert.equal(d.prepare('SELECT service FROM usage_rows').get().service, 'Example');
  d.close();
});
