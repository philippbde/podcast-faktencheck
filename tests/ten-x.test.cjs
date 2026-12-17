const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../scripts/typescript.cjs');
function load(file, mocks = {}) {
  const context = { exports: {}, Response, URL, require: name => mocks[name] ?? require(name) };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  return context.exports;
}
const levels = load('lib/checklevels.ts');
const tree = load('lib/tree.ts');

test('duration formats from feeds become minutes', () => {
  assert.equal(levels.durationMinutes('3600'), 60);
  assert.equal(levels.durationMinutes('59:30'), 59);
  assert.equal(levels.durationMinutes('1:02:10'), 62);
  assert.equal(levels.durationMinutes(null), null);
  assert.equal(levels.durationMinutes('abc'), null);
});

test('cost estimate scales with duration and level', () => {
  assert.equal(levels.estimateCheckCost(120, 1.01), '0 $');
  assert.match(levels.estimateCheckCost(60, 0.75), /^ca\. 0,\d\d.*\$$/);
  assert.equal(levels.estimateCheckCost(60, 0.6), 'ca. 3–6 $');
  assert.equal(levels.estimateCheckCost(120, 0), 'ca. 20–30 $');
});

test('"Offen" filter only holds claims without a finished verdict', () => {
  const f = { mode: 'open', speakerId: null };
  for (const v of ['unchecked', 'pending']) assert.equal(tree.matches({ verdict: v }, f), true);
  for (const v of ['unsupported', 'true', 'false']) assert.equal(tree.matches({ verdict: v }, f), false);
});

test('claim_note op sets and clears the user objection', () => {
  const s = { claims: [{ id: 'c1' }, { id: 'c2' }] };
  const set = tree.applyOp(s, { type: 'claim_note', claimId: 'c1', note: 'Quelle: X' });
  assert.equal(set.claims[0].userNote, 'Quelle: X');
  assert.equal(set.claims[1].userNote, undefined);
  assert.equal(tree.applyOp(set, { type: 'claim_note', claimId: 'c1', note: '' }).claims[0].userNote, undefined);
});

test('findingOf shows the old finding while a re-check runs, nothing for a first check', () => {
  assert.equal(tree.findingOf({ verdict: 'pending', finding: 'Alt', reasoning: 'Alt. Mehr.' }), 'Alt');
  assert.equal(tree.findingOf({ verdict: 'pending', finding: '', reasoning: '' }), '');
});


test('verdict totals separate uncheckable statements from open work', () => {
  const verdicts = ['true', 'false', 'partly', 'misleading', 'unsupported', 'unchecked', 'pending', 'not_checkable'];
  const st = tree.stats(verdicts);
  assert.deepEqual({ ...st }, { ok: 1, bad: 1, warn: 2, unsup: 1, open: 2, notCheckable: 1, total: 8 });
  const claims = verdicts.map(verdict => ({ verdict }));
  assert.equal(claims.filter(c => tree.matches(c, { mode: 'open', speakerId: null })).length, st.open);
  assert.equal(claims.filter(c => tree.matches(c, { mode: 'problems', speakerId: null })).length, st.bad + st.warn + st.unsup);
  assert.equal(tree.matches({ verdict: 'unsupported', speakerId: 'b' }, { mode: 'problems', speakerId: 'a' }), false);
});

test('problem export includes unsupported statements and excludes open or uncheckable ones', async () => {
  const s = {
    session: { title: 'Test', summary: '' }, speakers: [],
    topics: [{ id: 't', title: 'Thema', summary: '', position: 0 }],
    aspects: [{ id: 'a', topicId: 't', title: 'Unterthema', position: 0 }],
    claims: ['unsupported', 'false', 'misleading', 'partly', 'true', 'unchecked', 'pending', 'not_checkable'].map((verdict, i) => ({
      id: String(i), aspectId: 'a', text: `statement-${verdict}`, verdict, start: i,
      speakerId: '', quote: '', reasoning: '', sources: [],
    })),
  };
  const route = load('app/api/sessions/[id]/export/route.ts', { '@/lib/db': { getSnapshot: () => s }, '@/lib/tree': tree });
  const response = await route.GET(new Request('http://localhost/api/sessions/test/export?only=problems'), { params: Promise.resolve({ id: 'test' }) });
  const markdown = await response.text();
  for (const c of s.claims) {
    assert.equal(markdown.includes(`statement-${c.verdict}`), tree.matches(c, { mode: 'problems', speakerId: null }), c.verdict);
  }
});
