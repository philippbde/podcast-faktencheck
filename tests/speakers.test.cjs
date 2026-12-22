const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../scripts/typescript.cjs');
const requirePure = require('../scripts/pure-modules.cjs');
function load(file, mocks = {}, extra = {}) {
  const context = { exports: {}, require: name => mocks[name] ?? requirePure(name), console, process, ...extra };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, context);
  return context.exports;
}
const tree = load('lib/tree.ts');
const sp = id => ({ id, label: id, name: null, color: 0 });
const segment = (id, speakerId) => ({ id, speakerId, start: 0, end: 1, text: id });

test('merging and undo preserve independent voices, subsequent speech and chained matches', () => {
  let s = { speakers: ['a','b','c'].map(sp), segments: [segment('a1','a'), segment('b1','b'), segment('c1','c')], claims: [], session: {} };
  s = tree.applyOp(s, { type: 'merge_speakers', from: ['c'], into: 'b' });
  s = tree.applyOp(s, { type: 'merge_speakers', from: ['b'], into: 'a' });
  s = tree.applyOp(s, { type: 'add_segment', segment: segment('c2','c') });
  s = tree.applyOp(s, { type: 'add_claim', claim: { id: 'claim', speakerId: 'a', sourceSpeakerId: 'c' } });
  assert.equal(s.segments.at(-1).speakerId, 'a');
  s = tree.applyOp(s, { type: 'unmerge_speaker', id: 'b' });
  assert.equal(s.segments[0].speakerId, 'a');
  assert.equal(s.segments.at(-1).speakerId, 'b');
  assert.equal(s.claims[0].speakerId, 'b');
  s = tree.applyOp(s, { type: 'unmerge_speaker', id: 'c' });
  assert.equal(s.segments.at(-1).speakerId, 'c');
  assert.equal(s.claims[0].speakerId, 'c');
  assert.equal(s.speakers.find(x => x.id === 'c').guess, '');
});

test('SQLite persists provenance and reversible links across snapshots', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'speaker-test-'));
  const analytics = load('lib/analytics.ts', { './prices': load('lib/prices.ts'), './analytics-labels': load('lib/analytics-labels.ts') });
  const db = load('lib/db.ts', { './tree': tree, './bus': { publish() {} }, './seed': { DEMO_ID: 'demo', seedDemo() {} }, './episodefile': { removeEpisodeFile() {} }, './analytics': analytics, './settings': { getSettings: () => ({}) } }, { process: { cwd: () => dir } });
  try {
    db.db().exec("INSERT INTO sessions (id,title,source,created_at) VALUES ('s','Test','live','2026-12-09')");
    for (const id of ['a','b']) db.persistOp('s', { type: 'add_speaker', speaker: sp(id) });
    db.persistOp('s', { type: 'add_segment', segment: segment('b1','b') });
    db.persistOp('s', { type: 'segment_kind', id: 'b1', kind: 'advertisement' });
    db.persistOp('s', { type: 'merge_speakers', from: ['b'], into: 'a' });
    db.persistOp('s', { type: 'add_segment', segment: segment('b2','b') });
    db.persistOp('s', { type: 'add_claim', claim: { id: 'c', aspectId: 't', text: 'T', quote: 'T', speakerId: 'a', sourceSpeakerId: 'b', start: 0, segmentId: 'b2', type: 'statistic', checkworthiness: .8, verdict: 'unchecked', confidence: null, reasoning: '', sources: [], checkedAt: null, position: 0, finding: '' } });
    let s = db.getSnapshot('s');
    assert.equal(s.segments[0].kind, 'advertisement');
    assert.equal(s.segments[1].kind, 'conversation');
    assert.equal(s.segments[1].sourceSpeakerId, 'b');
    assert.equal(s.segments[1].speakerId, 'a');
    assert.equal(s.mergedSpeakers[0].id, 'b');
    db.persistOp('s', { type: 'unmerge_speaker', id: 'b' });
    s = db.getSnapshot('s');
    assert.ok(s.segments.every(x => x.speakerId === 'b'));
    assert.equal(s.segments[0].kind, 'advertisement');
    assert.equal(s.claims[0].speakerId, 'b');
    assert.equal(s.speakers.find(x => x.id === 'b').guess, '');
  } finally {
    db.db().close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('content labels preserve the person and can be corrected independently', () => {
  const original = { session: {}, speakers: [{ ...sp('host'), name: 'Paul Ronzheimer' }], segments: [segment('intro','host')], claims: [] };
  let s = tree.applyOp(original, { type: 'segment_kind', id: 'intro', kind: 'disclaimer' });
  assert.equal(s.speakers[0].name, 'Paul Ronzheimer');
  assert.equal(s.segments[0].kind, 'disclaimer');
  assert.equal(original.segments[0].kind, undefined);
  s = tree.applyOp(s, { type: 'segment_kind', id: 'intro', kind: 'conversation' });
  assert.equal(s.segments[0].kind, 'conversation');
  assert.equal(s.segments[0].speakerId, 'host');
});
