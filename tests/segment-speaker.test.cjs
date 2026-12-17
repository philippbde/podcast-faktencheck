const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../scripts/typescript.cjs');
const context = { exports: {}, require, console, process };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', 'lib/tree.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, context);
const { applyOp } = context.exports;
const sp = (id, name) => ({ id, label: id, name, color: 0 });

test('ein Absatz wechselt samt Fakt die Person und übersteht Zusammenlegen und Trennen', () => {
  let s = {
    session: {}, speakers: [sp('a', 'Glöckler'), sp('b', 'Klöckner'), sp('c', null)], interim: null,
    segments: [{ id: 'q', speakerId: 'b', start: 0, end: 1, text: 'Schließfach?' }, { id: 'x', speakerId: 'b', start: 2, end: 3, text: 'Erklärung' }],
    claims: [{ id: 'k', segmentId: 'q', speakerId: 'b', start: 0 }],
  };
  s = applyOp(s, { type: 'set_segment_speaker', segmentId: 'q', speakerId: 'a' });
  assert.equal(s.segments[0].speakerId, 'a');
  assert.equal(s.segments[1].speakerId, 'b');
  assert.equal(s.claims[0].speakerId, 'a');
  // Zusammenlegen anderer Stimmen ändert die feste Zuordnung nicht
  s = applyOp(s, { type: 'merge_speakers', from: ['b'], into: 'c' });
  assert.equal(s.segments[0].speakerId, 'a');
  assert.equal(s.segments[1].speakerId, 'c');
  // Die Person selbst zusammenlegen: der Absatz folgt ihr
  s = applyOp(s, { type: 'merge_speakers', from: ['a'], into: 'c' });
  assert.equal(s.segments[0].speakerId, 'c');
  s = applyOp(s, { type: 'unmerge_speaker', id: 'a' });
  assert.equal(s.segments[0].speakerId, 'a');
  // Zurück zur Erkennung
  s = applyOp(s, { type: 'set_segment_speaker', segmentId: 'q', speakerId: null });
  assert.equal(s.segments[0].speakerId, 'c');
  assert.equal(s.claims[0].speakerId, 'c');
  assert.equal(s.segments[0].manualSpeakerId, undefined);
});
