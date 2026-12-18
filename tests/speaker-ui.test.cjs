const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../scripts/typescript.cjs');

test('deselecting the chosen merge target submits the target still displayed', async () => {
  const requests = [];
  const snapshot = {
    session: { id: 'test' }, speakers: ['a', 'b', 'c'].map(id => ({ id, label: id, name: null, color: 0 })),
    segments: [], claims: [],
  };
  // State after selecting A/B/C, choosing C as target, then deselecting C.
  const states = [['a', 'b'], 'c', {}];
  const state = { snap: snapshot, notify() {}, filter: { speakerId: null }, setFilter() {} };
  const mocks = {
    react: { ...require('react'), useState: () => [states.shift(), () => {}] },
    './ui/Disclosure': {}, 'next/navigation': {}, './Studio': { useStudio: () => false, VoiceBlobs() {}, QuotaRings() {} },
    './VoiceSamples': { useVoicePreview: () => ({}) }, '@/lib/voice-samples': { voiceSamples: () => new Map() }, '@/lib/tree': {}, '@/lib/analytics-labels': {}, '@/lib/store': { useStore: select => select(state) },
  };
  const context = {
    exports: {}, require: name => mocks[name] ?? require(name),
    fetch: async (_url, init) => { requests.push(JSON.parse(init.body)); return { ok: true }; },
  };
  const source = fs.readFileSync(path.join(__dirname, '../components/Overlays.tsx'), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText + '\nexports.view = SpeakersView;', context);
  const elements = [];
  function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node?.props) return;
    elements.push(node);
    walk(node.props.children);
  }
  walk(context.exports.view());
  const select = elements.find(node => node.type === 'select');
  assert.equal(select.props.value, 'a');
  const submit = elements.find(node => node.type === 'button' && node.props.children === 'Zusammenlegen');
  submit.props.onClick();
  await new Promise(setImmediate);
  assert.deepEqual(requests, [{ action: 'merge', from: ['b'], into: select.props.value }]);
});
