const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('../scripts/typescript.cjs');

function notices(contextStatus) {
  const opened = [];
  const useStore = { getState: () => ({ setOverlay: name => opened.push(name) }) };
  let dismissed = false, timeout;
  const mocks = {
    react: { useState: () => [dismissed, value => { dismissed = value; }], useEffect: fn => fn() },
    '@/lib/store': { useStore }, '@/lib/tabRemote': {}, '@/lib/checklevels': {},
    '@/lib/subscription-limit': { PAUSED: 'Claude-Abo pausiert', pauseText: () => '' }, './CheckLevel': {}, '@/lib/tree': {},
  };
  const context = { exports: {}, setTimeout: fn => { timeout = fn; }, require: name => mocks[name] ?? require(name) };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('components/Runtime.tsx', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, context);
  const elements = [];
  function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node?.props) return;
    if (node.type.name === 'ContextNotice') return walk(node.type(node.props));
    elements.push(node);
    walk(node.props.children);
  }
  function render() {
    elements.length = 0;
    walk(context.exports.SessionNotices({ s: {
    session: { source: 'live', status: 'running', progress: '', title: 'Sendung: Folge 42', contextStatus }, claims: [],
  } }));
  }
  render();
  return { elements, opened, render, timeout };
}

test('an ambiguous episode leaves a visible request with an action opening the context input', () => {
  const { elements, opened } = notices('needs_link');
  assert.ok(elements.some(el => el.props.role === 'status'));
  elements.find(el => el.props.children === 'Link zur Folge ergänzen').props.onClick();
  assert.deepEqual(opened, ['context']);
});

test('success opens saved context and disappears automatically', () => {
  const { elements, opened, timeout, render } = notices('done');
  elements.find(el => el.props.children === 'Kontext gefunden').props.onClick();
  assert.deepEqual(opened, ['context']);
  timeout();
  render();
  assert.ok(!elements.some(el => el.props.role === 'status'));
});

test('all research notices can be dismissed and only success times out', () => {
  for (const status of ['running', 'needs_link', 'done']) {
    const { elements, render, timeout } = notices(status);
    if (status !== 'done') assert.equal(timeout, undefined);
    if (status === 'running') assert.ok(elements.some(el => el.props.children === 'Kontext wird recherchiert …'));
    elements.find(el => el.props['aria-label'] === 'Kontexthinweis schließen').props.onClick();
    render();
    assert.ok(!elements.some(el => el.props.role === 'status'));
  }
});

test('live capture forwards the playing tab title once per recording and ignores idle players', async () => {
  for (const [recording, playing, expected] of [[true, true, 1], [false, true, 0], [true, false, 0]]) {
    const effects = [], requests = [];
    const state = { notify() {} };
    const media = { title: 'The Vergecast: A quantum breakthrough?', site: 'youtube.com', url: 'https://www.youtube.com/watch?v=test', playing };
    const mocks = {
      react: { ...require('react'), useEffect: fn => effects.push(fn), useState: () => [false, () => {}], useRef: current => ({ current }) },
      '@/lib/store': { useStore: select => select(state) },
      '@/lib/tabRemote': { useRecorder: () => ({ recording, since: 123, at: 124 }), useTabRemote: () => ({ media }) },
      '@/lib/checklevels': {}, '@/lib/subscription-limit': { PAUSED: 'Claude-Abo pausiert', pauseText: () => '' }, './CheckLevel': {}, '@/lib/tree': { fmtTime: () => '0:01' },
    };
    const context = { exports: {}, AbortSignal, require: name => mocks[name] ?? require(name),
      fetch: async (url, init) => { requests.push({ url, body: JSON.parse(init.body) }); return { ok: true }; },
    };
    vm.runInNewContext(ts.transpileModule(fs.readFileSync('components/Runtime.tsx', 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText + '\nexports.LiveCapture = LiveCapture;', context);
    context.exports.LiveCapture({ s: { session: { id: 's', status: 'running' }, segments: [] } });
    const send = effects.at(-1);
    send();
    await new Promise(setImmediate);
    send();
    assert.equal(requests.length, expected);
    if (expected) {
      assert.equal(requests[0].url, '/api/sessions/s/tab-context');
      assert.equal(requests[0].body.title, media.title);
      assert.deepEqual(requests[0].body, { title: media.title, site: media.site });
    }
  }
});
