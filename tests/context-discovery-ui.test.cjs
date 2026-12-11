const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function notices(contextStatus) {
  const opened = [];
  const useStore = { getState: () => ({ setOverlay: name => opened.push(name) }) };
  const mocks = {
    '@/lib/store': { useStore }, '@/lib/tabRemote': {}, '@/lib/checklevels': {},
    './CheckLevel': {}, './Studio': { StudioBand: () => null, useStudio: () => false }, '@/lib/tree': {},
  };
  const context = { exports: {}, require: name => mocks[name] ?? require(name) };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('components/Runtime.tsx', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, context);
  const elements = [];
  function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node?.props) return;
    elements.push(node);
    walk(node.props.children);
  }
  walk(context.exports.SessionNotices({ s: {
    session: { source: 'live', status: 'running', progress: '', title: 'Sendung: Folge 42', contextStatus }, claims: [],
  } }));
  return { elements, opened };
}

test('an ambiguous episode leaves a visible request with an action opening the context input', () => {
  const { elements, opened } = notices('needs_link');
  assert.ok(elements.some(el => el.props.role === 'status'));
  assert.ok(elements.some(el => typeof el.props.children === 'string' && el.props.children.includes('nicht eindeutig erkennen')));
  const button = elements.find(el => el.type === 'button' && el.props.children === 'Link ergänzen');
  button.props.onClick();
  assert.deepEqual(opened, ['context']);
});

test('completed research shows the episode name and opens the saved context', () => {
  const { elements, opened } = notices('done');
  assert.ok(elements.some(el => el.props.children === 'Kontext recherchiert: Sendung: Folge 42.'));
  elements.find(el => el.type === 'button' && el.props.children === 'Kontext ansehen').props.onClick();
  assert.deepEqual(opened, ['context']);
});

test('running research explains that its result will appear in the app', () => {
  const { elements } = notices('running');
  assert.ok(elements.some(el => typeof el.props.children === 'string' && el.props.children.includes('Du bekommst hier Bescheid')));
  assert.ok(!elements.some(el => el.type === 'button'));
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
      '@/lib/checklevels': {}, './CheckLevel': {}, './Studio': { StudioBand: () => null, useStudio: () => false }, '@/lib/tree': { fmtTime: () => '0:01' },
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
