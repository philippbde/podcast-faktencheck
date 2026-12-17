const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../scripts/typescript.cjs');

const context = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', 'lib/tree.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, context);
const { restructure } = context.exports;

const claim = (id, aspectId, extra = {}) => ({ id, aspectId, verdict: 'true', start: 1, segmentId: 'g', ...extra });
const snap = () => ({
  session: { currentTopicId: 't1' },
  segments: [{ id: 'g', start: 0, end: 9 }],
  topics: [{ id: 't1' }, { id: 't2' }],
  aspects: [{ id: 'a1', topicId: 't1' }, { id: 'a2', topicId: 't2' }],
  claims: [claim('x', 'a1', { researchGroup: 'Alt' }), claim('open', 'a1', { verdict: 'pending' })],
  contexts: [{ ownerId: 'a1', researchGroup: 'Alt', at: 9, text: 'Worum es geht', centralClaimId: 'x', current: true }],
});

test('review moves facts with their check and context and removes only what it emptied', () => {
  const s = snap();
  const next = restructure(s, { moves: [
    { claimId: 'x', aspectId: 'a2', researchGroup: 'Neu' },
    { claimId: 'open', aspectId: 'a2', researchGroup: null },
    { claimId: 'gone', aspectId: 'a2', researchGroup: null },
    { claimId: 'x', aspectId: 'unknown', researchGroup: null },
  ], merges: [], contexts: [] });
  assert.equal(next.claims.find(c => c.id === 'x').aspectId, 'a2');
  assert.equal(next.claims.find(c => c.id === 'x').verdict, 'true');
  assert.deepEqual(Array.from(next.aspects, a => a.id), ['a2']);
  assert.deepEqual(Array.from(next.topics, t => t.id), ['t2']);
  assert.equal(next.session.currentTopicId, undefined);
  assert.equal(next.contexts.length, 1);
  assert.equal(next.contexts[0].ownerId, 'a2');
  assert.equal(next.contexts[0].researchGroup, 'Neu');
});

test('merging duplicates keeps the finished check and never drops the user’s own or contradicting facts', () => {
  const swapped = restructure(snap(), { moves: [], merges: [{ from: 'x', into: 'open' }], contexts: [] });
  assert.deepEqual(Array.from(swapped.claims, c => c.id), ['x']);
  const s = snap();
  s.claims.push(claim('mine', 'a1', { byUser: true }), claim('false', 'a1', { verdict: 'false' }));
  const kept = restructure(s, { moves: [], merges: [{ from: 'mine', into: 'x' }, { from: 'false', into: 'x' }, { from: 'x', into: 'x' }], contexts: [] });
  assert.equal(kept.claims.length, 4);
});

test('reweighing marks side details, never the user’s own facts, and merging keeps what is essential', () => {
  const s = snap();
  s.claims.push(claim('mine', 'a1', { byUser: true }));
  const next = restructure(s, { moves: [], merges: [], contexts: [], weights: [{ claimId: 'x', aside: true }, { claimId: 'mine', aside: true }] });
  assert.equal(next.claims.find(c => c.id === 'x').aside, true);
  assert.equal(next.claims.find(c => c.id === 'mine').aside, undefined);
  next.claims.push(claim('essential', 'a1'));
  const merged = restructure(next, { moves: [], merges: [{ from: 'essential', into: 'x' }], contexts: [] });
  assert.equal(merged.claims.find(c => c.id === 'x').aside, undefined);
});

test('the overview reports only what really changed since it was written', () => {
  const s = snap();
  s.session.overview = { lead: '', topics: [], basis: { x: 'true', open: 'pending' } };
  assert.deepEqual({ ...context.exports.overviewDrift(s) }, { claims: 0, results: 0 });
  s.claims[1] = { ...s.claims[1], verdict: 'false' };
  s.claims.push(claim('new', 'a1'), claim('side', 'a1', { aside: true }));
  assert.deepEqual({ ...context.exports.overviewDrift(s) }, { claims: 1, results: 1 });
});
