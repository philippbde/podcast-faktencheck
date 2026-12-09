const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
function load(file, mocks = {}, extra = {}, suffix = '') {
  const context = { exports: {}, require: name => mocks[name] ?? require(name), ...extra };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText + suffix, context);
  return context.exports;
}
const { playbackAt } = load('lib/playback.ts');
const snapshot = {
  segments: [{ id: 'later', start: 20, end: 30 }, { id: 'first', start: 0, end: 10 }],
  claims: [
    { id: 'future', start: 25, position: 0 },
    { id: 'first', start: 5, position: 1 },
    { id: 'opinion', start: 7, position: 2, verdict: 'not_checkable' },
    { id: 'second', start: 20, position: 3 },
  ],
};
test('playback respects segment boundaries and gaps instead of selecting future text', () => {
  assert.equal(playbackAt(snapshot, 0).segment.id, 'first');
  assert.equal(playbackAt(snapshot, 10).segment, undefined);
  assert.equal(playbackAt(snapshot, 19).segment, undefined);
  assert.equal(playbackAt(snapshot, 20).segment.id, 'later');
  assert.equal(playbackAt(snapshot, 30).segment, undefined);
});
test('facts follow audio time in both directions and ignore non-checkable speech', () => {
  const ids = time => Array.from(playbackAt(snapshot, time).claims, c => c.id);
  assert.deepEqual(ids(4), []);
  assert.deepEqual(ids(20), ['second', 'first']);
  assert.deepEqual(ids(25), ['future', 'second', 'first']);
  assert.deepEqual(ids(5), ['first']);
});
for (const mode of ['complete', 'follow']) {
  test(`RSS player publishes its position in ${mode} mode`, () => {
    const positions = [], requests = [];
    const store = { seek: null, setPlaybackTime: t => positions.push(t) };
    const useStore = select => select(store);
    useStore.getState = () => store;
    let refs = 0;
    const { Player } = load('components/Runtime.tsx', {
      react: { useRef: () => refs++ === 0 ? { current: { currentTime: 42 } } : { current: -1 }, useEffect() {} },
      './Overlays': {}, '@/lib/store': { useStore }, '@/lib/checklevels': {}, './CheckLevel': {}, '@/lib/tree': {},
    }, { fetch: (...args) => { requests.push(args); return Promise.resolve(); } }, '\nexports.Player = Player;');
    const node = Player({ s: { session: { id: 's', mode, audioUrl: 'test.mp3' } } });
    const audio = node.props.children[0];
    audio.props.onTimeUpdate();
    assert.deepEqual(positions, [42]);
    assert.equal(requests.length, mode === 'follow' ? 1 : 0);
  });
}
