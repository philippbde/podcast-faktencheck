const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('../scripts/typescript.cjs');
const requirePure = require('../scripts/pure-modules.cjs');

function sandbox(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'decisions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const modules = {};
  function load(file) {
    const { outputText } = ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    });
    const exports = {};
    new Function('exports', 'require', 'process', outputText)(exports, id => modules[id] ?? requirePure(id), { cwd: () => dir, env: {} });
    return exports;
  }
  return { modules, load };
}

test('Decisions sind ab Werk aus, brauchen zum Einschalten einen Key und lassen andere Einstellungen unverändert', async t => {
  const { modules, load } = sandbox(t);
  modules['./model-router'] = load('lib/model-router.ts');
  const settings = modules['@/lib/settings'] = load('lib/settings.ts');
  const { defaults, readDecisionConfig, taskIds } = requirePure('@/lib/decisions');
  const { PUT } = load('app/api/settings/decisions/route.ts');
  const save = body => PUT(new Request('http://localhost/api/settings/decisions', { method: 'PUT', body: JSON.stringify(body) }));
  assert.equal(taskIds.length, 7);
  assert.ok(Object.values(defaults).every(mode => mode === 'off'));
  assert.deepEqual(readDecisionConfig({ mode: 'shadow', assignments: {} }), defaults, 'der alte Entwurf gilt als aus');
  settings.saveSettings({ anthropicKey: 'secret', autoCheckThreshold: 0.6 });
  const config = { ...defaults, selection: 'observe' };
  assert.equal((await save(config)).status, 400, 'ohne OpenAI-Key');
  settings.saveSettings({ openaiKey: 'sk-test-1234' });
  assert.equal((await save(config)).status, 200);
  for (const bad of [{ ...config, selection: 'live' }, { ...config, unknown: 'on' }, null]) assert.equal((await save(bad)).status, 400);
  const saved = settings.getSettings();
  assert.deepEqual(saved.decisions, config);
  assert.equal(saved.anthropicKey, 'secret');
  assert.equal(saved.autoCheckThreshold, 0.6);
  assert.equal(settings.publicSettings().openai, '…1234');
  assert.ok(!JSON.stringify(settings.publicSettings()).includes('sk-test'));
});

test('weggefallene Modellnamen in Regeln und Profilen werden beim Lesen übersetzt', t => {
  const { modules, load } = sandbox(t);
  modules['./model-router'] = load('lib/model-router.ts');
  const settings = load('lib/settings.ts');
  const routing = { version: 1, routes: { Übersicht: { model: 'gpt-4.1-mini', via: 'API', effort: 'auto' } } };
  settings.saveSettings({ routing, profiles: [{ name: 'Alt', routing, useSubscription: true, useSubscriptionAux: true, subscriptionApiFallback: false, checkQuality: 'fast' }] });
  assert.equal(settings.getSettings().routing.routes.Übersicht.model, 'gpt-6-luna');
  assert.equal(settings.getSettings().profiles[0].routing.routes.Übersicht.model, 'gpt-6-luna');
});

test('Routing API validates access, version and explicit payment before saving', async t => {
  const { modules, load } = sandbox(t);
  modules['@/lib/model-router'] = modules['./model-router'] = load('lib/model-router.ts');
  const settings = modules['@/lib/settings'] = load('lib/settings.ts');
  let authorized = false;
  modules['@/lib/claude-cli'] = { cliAuthStatus: async () => ({ ok: authorized }) };
  const { PUT } = load('app/api/settings/routing/route.ts');
  const save = body => PUT(new Request('http://localhost/api/settings/routing', { method: 'PUT', body: JSON.stringify(body) }));
  const rule = { model: 'claude-haiku-5-5', via: 'Abo', effort: 'low', timeout: 60 };
  const config = { version: 1, routes: { Gliederung: rule } };
  assert.equal((await save(config)).status, 400);
  authorized = true;
  rule.fallback = { model: 'claude-sonnet-5-5', via: 'API' };
  rule.allowPaidFallback = true;
  assert.equal((await save(config)).status, 400);
  settings.saveSettings({ anthropicKey: 'secret', decisions: { selection: 'off' } });
  const result = await save(config);
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), config);
  assert.deepEqual(settings.getSettings().routing, config);
  assert.equal(settings.getSettings().decisions.selection, 'off');
  assert.equal((await save({ ...config, version: 2 })).status, 400);
  assert.equal((await save({ ...config, routes: { unknown: rule } })).status, 400);
  delete rule.allowPaidFallback;
  assert.equal((await save(config)).status, 400);
  assert.equal(settings.getSettings().routing.routes.Gliederung.allowPaidFallback, true);
  assert.equal((await save({ version: 1, routes: {} })).status, 200);
  assert.deepEqual(settings.getSettings().routing.routes, {});
});

test('Profile bleiben von der globalen Zuordnung getrennt und enthalten keine Schlüssel', async t => {
  const { modules, load } = sandbox(t);
  const router = modules['@/lib/model-router'] = modules['./model-router'] = load('lib/model-router.ts');
  const settings = modules['@/lib/settings'] = load('lib/settings.ts');
  modules['@/lib/claude-cli'] = { cliAuthStatus: async () => ({ ok: true }) };
  const handlers = load('app/api/settings/routing/route.ts');
  const local = { model: 'ollama', via: 'Lokal', effort: 'auto' };
  const routing = { version: 1, localModel: 'test:3b', routes: { Übersicht: local }, specialist: true, specialistModel: "claude-opus-5-5" };
  settings.saveSettings({ anthropicKey: 'secret', checkQuality: 'fast', useSubscription: false });
  const url = 'http://localhost/api/settings/routing?profile=Live';
  const save = () => handlers.PUT(new Request(url, { method: 'PUT', body: JSON.stringify(routing) }));
  assert.equal((await save()).status, 200);
  assert.equal((await save()).status, 400);
  const st = settings.getSettings();
  const profile = st.profiles[0];
  assert.ok(!JSON.stringify(profile).includes('secret'));
  assert.equal(st.routing, undefined);
  const elevated = router.resolveRoute('Faktencheck', { ...st, ...profile }, false, true, true);
  assert.equal(elevated.thorough, true);
  assert.equal(elevated.targets[0].model, 'claude-opus-5-5');
  assert.equal(router.resolveRoute('Faktencheck', { ...st, ...profile }, true, true, true).thorough, false);
  assert.equal(router.routingSchema.safeParse({ ...routing, routes: { Recherche: local } }).success, false);
  assert.equal(router.routingSchema.safeParse({ ...routing, routes: { Übersicht: { ...local, via: 'API' } } }).success, false);
  assert.equal((await handlers.DELETE(new Request(url, { method: 'DELETE' }))).status, 200);
  assert.deepEqual(settings.getSettings().profiles, []);
  assert.equal(profile.routing.localModel, 'test:3b');
});

test('Codex braucht nur den ChatGPT-Login und erlaubt API-Ersatz nur mit Freigabe', async t => {
  const { modules, load } = sandbox(t);
  const router = modules['@/lib/model-router'] = modules['./model-router'] = load('lib/model-router.ts');
  modules['@/lib/settings'] = load('lib/settings.ts');
  modules['@/lib/claude-cli'] = { cliAuthStatus: async () => ({ ok: false }) };
  let loggedIn = false;
  modules['@/lib/codex-cli'] = { checkCodexLogin: async () => { if (!loggedIn) throw Error('Login fehlt'); } };
  const { PUT } = load('app/api/settings/routing/route.ts');
  const rule = { model: 'codex', via: 'Abo', effort: 'medium' };
  const config = { version: 1, routes: { Gliederung: rule } };
  const save = () => PUT(new Request('http://localhost/api/settings/routing', { method: 'PUT', body: JSON.stringify(config) }));
  assert.equal((await save()).status, 400);
  loggedIn = true;
  assert.equal((await save()).status, 200);
  assert.deepEqual(router.resolveRoute('Gliederung', { routing: config, subscriptionApiFallback: true, anthropicKey: 'key' }).targets,
    [{ model: 'codex', via: 'Abo' }]);
  for (const stage of router.stageIds) {
    assert.equal(router.supported(stage, 'codex'), !['Faktencheck', 'Recherche'].includes(stage));
  }
  rule.via = 'API';
  assert.equal(router.routingSchema.safeParse(config).success, false);
  rule.via = 'Abo';
  rule.fallback = { model: 'claude-haiku-5-5', via: 'API' };
  assert.equal(router.routingSchema.safeParse(config).success, false);
  rule.allowPaidFallback = true;
  assert.equal(router.routingSchema.safeParse(config).success, true);
});

test('der Messlauf zum Themensprung zählt nur eindeutige Antworten', () => {
  const { shiftScore } = require('../scripts/evaluate-decisions.cjs');
  const rows = [[0.9, true], [0.9, false], [0.5, true], [0.1, false]].map(([p, jumped]) => ({ sid: 's', p, jumped }));
  const { eindeutig, sprung, fortsetzung } = shiftScore(rows, 0.8);
  assert.equal(eindeutig, 0.75);
  assert.deepEqual([sprung, fortsetzung], [{ anzahl: 2, richtig: 0.5 }, { anzahl: 1, richtig: 1 }]);
});
