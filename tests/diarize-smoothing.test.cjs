const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
function load(extra = {}) {
  const context = { exports: {}, require: (n) => (n === './settings' ? { getSettings: () => ({ deepgramKey: 'mock' }) } : require(n)), console, process, ...extra };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', 'lib/deepgram.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  return context.exports;
}
const { wordsToSegments } = load();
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
  let socket;
  class Socket { constructor() { socket = this; } close() {} send() {} }
  const { DeepgramLive } = load({ WebSocket: Socket, setInterval, clearInterval, URLSearchParams });
  const out = [];
  const live = new DeepgramLive((s) => out.push(...s), assert.fail, () => {});
  const final = (words) => socket.onmessage({ data: JSON.stringify({ type: 'Results', is_final: true, channel: { alternatives: [{ words }] } }) });
  final([w('das', 0, 0), w('wird', 0.4, 0)]);
  final([w('werden.', 0.7, 1)]);
  assert.equal(out.length, 0);
  final([w('Neu', 2, 0), w('hier', 2.4, 0)]);
  assert.deepEqual(plain(out.map((s) => [s.speaker, s.text])), [[0, 'das wird werden.']]);
  live.cancel();
});

test('kurze Anläufe derselben Person werden nicht zu eigenen Abschnitten', () => {
  const segs = wordsToSegments([w('er', 0, 2), w('hat', 0.3, 2), w('durchgescholzt.', 0.6, 2), w('Viel', 1.8, 2), w('dann', 3.3, 2), w('muss', 3.6, 2), w('ich', 3.9, 2)]);
  assert.deepEqual(plain(segs.map((s) => s.text)), ['er hat durchgescholzt.', 'Viel dann muss ich']);
});

test('Verbindungswechsel behält bestätigte Wörter, Löschen verwirft sie', () => {
  for (const preserve of [true, false]) {
    let socket;
    class Socket { constructor() { socket = this; } close() {} send() {} }
    const { DeepgramLive } = load({ WebSocket: Socket, setInterval, clearInterval, URLSearchParams });
    const out = [];
    const live = new DeepgramLive(segs => out.push(...segs), assert.fail);
    socket.onmessage({ data: JSON.stringify({ type: 'Results', is_final: true,
      channel: { alternatives: [{ words: [w('Ein', 0, 0), w('Satz.', .4, 0)] }] } }) });
    assert.equal(out.length, 0);
    live.cancel(preserve);
    assert.equal(out.length, preserve ? 1 : 0);
    if (preserve) assert.equal(out[0].text, 'Ein Satz.');
    assert.equal(socket.onmessage, null);
    assert.equal(live.closed, true);
  }
});

test('ein Wechsel in eine andere Sprache beginnt einen neuen Abschnitt, einzelne Fremdwörter nicht', () => {
  const de = (word, t) => ({ ...w(word, t, 0), language: 'de' });
  const en = (word, t) => ({ ...w(word, t, 0), language: 'en' });
  const segs = wordsToSegments([de('Hör', 0), de('mal', 0.3), en('Late', 0.6), en('Stage', 0.9), de('Firmen', 1.2), de('dazu', 1.5),
    en('Not', 1.8), en('that', 2.1), en('I', 2.4), en('recall,', 2.7), en('sir.', 3.0)]);
  assert.deepEqual(plain(segs.map((s) => s.text)), ['Hör mal Late Stage Firmen dazu', 'Not that I recall, sir.']);
});
