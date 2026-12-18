const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { z } = require('zod');
const ts = require('../scripts/typescript.cjs');

// Use a temporary executable so these tests never touch a real subscription.
function setup(t, login, script) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, '.local', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh
if [ "$1" = login ]; then echo "${login}" >&2; exit 0; fi
[ -z "$OPENAI_API_KEY$CODEX_API_KEY" ] || exit 1
[ -f schema.json ] || exit 2
grep -q transcript || exit 3
${script}
`, { mode: 0o700 });
  const { outputText } = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../lib/codex-cli.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const api = {};
  new Function('exports', 'require', 'process', outputText)(api,
    id => id === 'node:os' ? { ...os, homedir: () => home, tmpdir: () => home } : require(id),
    { env: { PATH: process.env.PATH, HOME: home, OPENAI_API_KEY: 'secret', CODEX_API_KEY: 'secret' } });
  return () => api.runCodex(z.object({ ok: z.boolean() }), 'task', 'transcript', { effort: 'medium' });
}

const chat = 'Logged in using ChatGPT';
function reply(ok) {
  return [ { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify({ ok }) } },
    { type: 'turn.completed', usage: { input_tokens: 80, cached_input_tokens: 30, output_tokens: 10 } },
  ].map(event => "echo '" + JSON.stringify(event) + "'").join('\n');
}

test('Codex uses stdin, strips keys and counts cached tokens once', async t => {
  const result = await setup(t, chat, reply(true))();
  assert.equal(result.analysis.ok, true);
  const [usage] = result.cost;
  assert.equal(usage.via, 'Abo');
  assert.equal(usage.tokensUsd, 0);
  assert.equal(usage.tokens, 90);
  assert.equal(usage.input, 50);
});

test('Codex rejects API login, reports limits and validates the response', async t => {
  await assert.rejects(setup(t, 'Logged in using an API key', reply(true)), /codex login/);
  await assert.rejects(setup(t, chat, 'echo "usage limit" >&2; exit 1'), /ChatGPT-Limit/);
  await assert.rejects(setup(t, chat, reply('yes')), error => error.cost[0].tokens === 90);
});
