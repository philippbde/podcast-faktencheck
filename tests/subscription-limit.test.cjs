const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const ts = require('../scripts/typescript.cjs');
const requirePure = require('../scripts/pure-modules.cjs');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
function load(file, mocks = {}, globals = {}) {
  const { outputText } = ts.transpileModule(read(file), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  const exports = {};
  const names = Object.keys(globals);
  new Function('exports', 'require', ...names, outputText)(exports, id => mocks[id] ?? requirePure(id), ...names.map(n => globals[n]));
  return exports;
}
const limits = load('lib/subscription-limit.ts');
const HIT = "You've hit your 5-hour limit · resets 8pm (Europe/Berlin) · out of usage credits";
const at = iso => Date.parse(iso);

test('the end of a limit comes from the event, then the text, then a default', () => {
  const now = at('2026-12-11T16:33:00Z');
  const event = { rateLimitType: 'five_hour', status: 'rejected', resetsAt: at('2026-12-11T19:10:00Z') / 1000 };
  assert.deepEqual(limits.limitFrom(HIT, event, now), { until: at('2026-12-11T19:10:00Z'), scope: 'all' });
  assert.equal(limits.limitFrom(HIT, { status: 'allowed', resetsAt: event.resetsAt }, now).until, at('2026-12-11T19:00:00Z'));
  assert.equal(limits.limitFrom("You've hit your limit", null, now).until, now + limits.DEFAULT_PAUSE);
  assert.equal(limits.limitFrom('error_max_turns', event, now), null);
  assert.equal(limits.limitFrom("You've hit your Opus limit · resets Dec 14, 9:30am (Europe/Berlin)", null, now).scope, 'opus');
});

test('reset times cross midnight, the year and daylight saving', () => {
  const reset = (text, now) => new Date(limits.resetFromText(text, at(now))).toISOString();
  assert.equal(reset('resets 1am (Europe/Berlin)', '2026-12-11T22:30:00Z'), '2026-12-12T00:00:00.000Z');
  assert.equal(reset('resets Jan 2, 8pm (Europe/Berlin)', '2026-12-30T12:00:00Z'), '2027-01-02T19:00:00.000Z');
  assert.equal(reset('resets Mar 29 at 12pm (Europe/Berlin)', '2026-03-28T12:00:00Z'), '2026-03-29T10:00:00.000Z');
  assert.equal(limits.resetFromText('resets soon', Date.now()), null);
});

function store() {
  const d = new DatabaseSync(':memory:');
  d.exec(/const SCHEMA = `([\s\S]*?)`;/.exec(read('lib/db.ts'))[1]);
  return { d, activity: load('lib/subscription-activity.ts', { './db': { db: () => d }, './subscription-limit': limits }) };
}

test('one rejected run stores the pause and the next one never starts the CLI', async () => {
  const { d, activity } = store();
  let started = 0;
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), exitCode: 0 });
  const cli = load('lib/claude-cli.ts', {
    './subscription-activity': activity, './subscription-limit': limits, './calltrace': load('lib/calltrace.ts'),
    'node:child_process': { spawn: () => { started++; return child; } },
  });
  const run = () => cli.runClaudeCli({ tools: [], model: 'claude-haiku-5-5', system: '', prompt: '', maxTurns: 1 });
  const first = run();
  const resetsAt = Math.ceil(Date.now() / 1000) + 3600;
  child.stdout.write(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { rateLimitType: 'five_hour', status: 'rejected', resetsAt } }) + '\n');
  child.stdout.write(JSON.stringify({ type: 'result', is_error: true, subtype: 'success', result: HIT }) + '\n');
  child.emit('close', 1);
  await assert.rejects(first, e => e.limitUntil === resetsAt * 1000 + limits.RESUME_GRACE && /Claude-Abo pausiert bis/.test(e.message));
  await assert.rejects(run(), e => !!e.limitUntil);
  assert.equal(started, 1);
  // Der Stand liegt in der Datenbank, ein neu geladenes Modul kennt ihn also auch.
  const again = load('lib/subscription-activity.ts', { './db': { db: () => d }, './subscription-limit': limits });
  assert.equal(again.subscriptionPause('claude-opus-5-5').until, resetsAt * 1000);
  assert.equal(again.subscriptionPause('claude-opus-5-5', resetsAt * 1000 + limits.RESUME_GRACE + 1), null);
  again.clearSubscriptionPause();
  assert.equal(again.subscriptionPause('claude-opus-5-5'), null);
});

test('only tasks without a usable replacement wait, and a model limit pauses only that model', () => {
  const { activity } = store();
  const router = load('lib/model-router.ts');
  let settings = { useSubscription: true, checkQuality: 'fast' };
  const pause = load('lib/pause.ts', { './model-router': router, './subscription-activity': activity, './settings': { getSettings: () => settings } });
  assert.equal(pause.stagePause('Gliederung'), null);
  activity.pauseSubscription({ until: Date.now() + 1e6, scope: 'opus' });
  assert.equal(pause.stagePause('Faktencheck'), null);
  settings = { ...settings, checkQuality: 'thorough' };
  assert.ok(pause.stagePause('Faktencheck'));
  activity.pauseSubscription({ until: Date.now() + 1e6, scope: 'all' });
  assert.ok(pause.stagePause('Gliederung'));
  settings = { ...settings, routing: { version: 1, routes: { Gliederung: { model: 'claude-haiku-5-5', via: 'Abo', effort: 'auto', fallback: { model: 'codex', via: 'Abo' } } } } };
  assert.equal(pause.stagePause('Gliederung'), null);
  assert.ok(pause.stagePause('Recherche'));
});

test('a failing replacement keeps the limit visible to the caller', async () => {
  const { executeRoute } = load('lib/model-router.ts');
  const plan = { targets: [{ model: 'claude-haiku-5-5', via: 'Abo' }, { model: 'codex', via: 'Abo' }] };
  await assert.rejects(executeRoute(plan, undefined, async t => {
    throw t.model === 'codex' ? Error('ChatGPT-Limit erreicht') : Object.assign(Error('pausiert'), { limitUntil: 42 });
  }), e => e.limitUntil === 42 && /ChatGPT/.test(e.message));
});

test('the start script removes only runtime folders without a living process', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'start-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.copyFileSync(path.join(__dirname, '../scripts/start.cjs'), path.join(root, 'scripts/start.cjs'));
  const dir = (name, pid) => {
    fs.mkdirSync(path.join(root, name));
    if (pid) fs.writeFileSync(path.join(root, name, 'pid'), String(pid));
  };
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  dir('.next-run-dead', dead);
  dir('.next-run-alive', process.pid);
  dir('.next-run-fresh');
  dir('.next-run-old');
  fs.utimesSync(path.join(root, '.next-run-old'), 1, 1);
  // Ohne Build bricht das Skript nach dem Aufräumen ab und entfernt auch seinen eigenen Ordner.
  assert.equal(spawnSync(process.execPath, [path.join(root, 'scripts/start.cjs')]).status, 1);
  assert.deepEqual(fs.readdirSync(root).filter(n => n.startsWith('.next-run-')).sort(), ['.next-run-alive', '.next-run-fresh']);
});
