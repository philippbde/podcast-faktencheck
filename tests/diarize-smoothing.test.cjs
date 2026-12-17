const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../scripts/typescript.cjs');
function load(extra = {}) {
  const context = { exports: {}, require: (n) => (n === './settings' ? { getSettings: () => ({ deepgramKey: 'mock' }) } : require(n)), console, process, ...extra };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', 'lib/deepgram.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  return context.exports;
}
const { wordsToSegments, groupLiveWords } = load();
const plain = (x) => JSON.parse(JSON.stringify(x));
const w = (word, start, speaker, end = start + 0.3) => ({ word, start, end, speaker });

test('eingeklemmtes Satzende-Wort bleibt beim Sprecher davor', () => {
  const segs = wordsToSegments([w('das', 0, 0), w('wird', 0.4, 0), w('werden.', 0.7, 1), w('Und', 1.2, 0), w('dann', 1.6, 0)]);
  assert.deepEqual(plain(segs.map((s) => [s.speaker, s.text])), [[0, 'das wird werden. Und dann']]);
});

test('direkt anschließende Zwischenfrage, nach der die andere Person weiterspricht, bleibt erhalten', () => {
  const segs = wordsToSegments([w('stimmt', 0, 0), w('so.', 0.4, 0), w('Warum?', 0.7, 1), w('Weil', 1.2, 1), w('ja', 1.5, 1), w('eben', 1.8, 1)]);
  assert.deepEqual(plain(segs.map((s) => s.speaker)), [0, 1]);
});

test('kurzer Beitrag am Ende bleibt eigene Stimme', () => {
  const segs = wordsToSegments([w('Das', 0, 0), w('stimmt', 0.4, 0), w('Meinst du?', 0.7, 1)]);
  assert.deepEqual(plain(segs.map((s) => s.speaker)), [0, 1]);
});

test('Wortmeldung mit Abstand bleibt eigene Stimme, auch wenn danach der Erste weiterredet', () => {
  const segs = wordsToSegments([w('Das', 0, 0), w('stimmt', 0.4, 0), w('Ja.', 0.8, 1), w('Also', 1.3, 0)]);
  assert.deepEqual(plain(segs.map((s) => s.speaker)), [0, 1, 0]);
});

test('live: der Abschnitt vor einem möglichen Ausreißer wartet auf das nächste Wort', () => {
  const first = groupLiveWords([w('das', 0, 0), w('wird', 0.4, 0)], undefined, false);
  const blip = groupLiveWords([...first.pending, w('werden.', 0.7, 1)], first.before, false);
  assert.equal(blip.segments.length, 0);
  const next = groupLiveWords([...blip.pending, w('Neu', 2, 0), w('hier', 2.4, 0)], blip.before, false);
  assert.deepEqual(plain(next.segments.map((s) => [s.speaker, s.text])), [[0, 'das wird werden.']]);
});

test('kurze Anläufe derselben Person werden nicht zu eigenen Abschnitten', () => {
  const segs = wordsToSegments([w('er', 0, 2), w('hat', 0.3, 2), w('durchgescholzt.', 0.6, 2), w('Viel', 1.8, 2), w('dann', 3.3, 2), w('muss', 3.6, 2), w('ich', 3.9, 2)]);
  assert.deepEqual(plain(segs.map((s) => s.text)), ['er hat durchgescholzt.', 'Viel dann muss ich']);
});

test('Der letzte bestätigte Satz wird beim Abschluss freigegeben', () => {
  const current = groupLiveWords([w('Ein', 0, 0), w('Satz.', .4, 0)], undefined, false);
  assert.equal(current.segments.length, 0);
  const finished = groupLiveWords(current.pending, current.before, true);
  assert.equal(finished.segments[0].text, 'Ein Satz.');
  assert.equal(finished.pending.length, 0);
});

test('ein Wechsel in eine andere Sprache beginnt einen neuen Abschnitt, einzelne Fremdwörter nicht', () => {
  const de = (word, t) => ({ ...w(word, t, 0), language: 'de' });
  const en = (word, t) => ({ ...w(word, t, 0), language: 'en' });
  const segs = wordsToSegments([de('Hör', 0), de('mal', 0.3), en('Late', 0.6), en('Stage', 0.9), de('Firmen', 1.2), de('dazu', 1.5),
    en('Not', 1.8), en('that', 2.1), en('I', 2.4), en('recall,', 2.7), en('sir.', 3.0)]);
  assert.deepEqual(plain(segs.map((s) => s.text)), ['Hör mal Late Stage Firmen dazu', 'Not that I recall, sir.']);
});

test('Live-Zugang verwendet Nova-3 und den Streaming-Diarisierer mit einem temporären Token', async () => {
  const { grantLiveToken } = load({
    URLSearchParams,
    fetch: async (url, options) => {
      assert.equal(url, 'https://api.deepgram.com/v1/auth/grant');
      assert.equal(options.headers.Authorization, 'Token mock');
      return { ok: true, json: async () => ({ access_token: 'temporary' }) };
    },
  });
  const result = await grantLiveToken();
  assert.equal(result.token, 'temporary');
  const params = new URL(result.url).searchParams;
  assert.equal(params.get('model'), 'nova-3');
  assert.equal(params.get('language'), 'multi');
  assert.equal(params.get('diarize_model'), 'v1');
  assert.equal(params.has('diarize'), false);
});
