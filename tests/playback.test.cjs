const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../scripts/typescript.cjs');
const requirePure = require('../scripts/pure-modules.cjs');
function load(file, mocks = {}, extra = {}, suffix = '') {
  const context = { exports: {}, require: name => mocks[name] ?? requirePure(name), ...extra };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText + suffix, context);
  return context.exports;
}
const { playbackAt, spokenText } = load('lib/playback.ts');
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
      '@/lib/subscription-limit': { PAUSED: 'Claude-Abo pausiert', pauseText: () => '' },
      react: { useRef: () => refs++ === 0 ? { current: { currentTime: 42 } } : { current: -1 }, useEffect() {} },
      './Overlays': {}, '@/lib/tabRemote': {}, '@/lib/store': { useStore }, '@/lib/checklevels': {}, './CheckLevel': {}, '@/lib/tree': {},
    }, { fetch: (...args) => { requests.push(args); return Promise.resolve(); } }, '\nexports.Player = Player;');
    const node = Player({ s: { session: { id: 's', mode, audioUrl: 'test.mp3' } } });
    const audio = node.props.children[0];
    audio.props.onTimeUpdate();
    assert.deepEqual(positions, [42]);
    assert.equal(requests.length, mode === 'follow' ? 1 : 0);
  });
}

test('both ticker views render the same scoped card and link the marked original to its claim', () => {
  const { createElement } = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const tree = load('lib/tree.ts');
  const rows = require('./fixtures/amazon-ergo.json');
  const s = {
    session: { id: 's', source: 'episode', title: 'KI', summary: '', throttle: '', status: 'done' },
    speakers: [], segments: [], contexts: [], topics: [{ id: 't', title: 'KI', summary: 'Chips' }],
    aspects: [{ id: rows[0].aspectId, title: 'Modelle', topicId: 't' }],
    claims: rows.map((c, i) => ({ ...c, position: i, sources: [], finding: '', reasoning: '' })),
  };
  const central = s.claims.find(c => c.id === 'c_owclkaav');
  central.finding = 'Befund zur Veröffentlichung.';
  central.segmentId = 'opening';
  s.segments.push({ id: 'opening', text: central.quote });
  s.contexts.push({ ownerId: central.aspectId, researchGroup: central.researchGroup, at: 7460,
    centralClaimId: central.id, current: true, text: 'Im Gespräch geht es um die Modellvorstellung.' });
  s.assessments = [{
    ownerId: central.aspectId, researchGroup: central.researchGroup, through: 7500,
    thesis: 'Die Modelle unterscheiden sich.', support: 'partial', basis: {},
    keyClaimIds: [], points: ['Die Modellvorstellung liefert einen Vergleich.'],
  }];
  const state = { snap: s, filter: { mode: 'all', speakerId: null }, sort: 'time', playbackTime: 7600, fresh: {} };
  const useStore = select => select ? select(state) : state;
  const verdict = load('components/Verdict.tsx', { '@/lib/tree': tree });
  const paths = { claim: (_s, id) => '/c/' + id, aspect: (_s, id) => '/a/' + id, topic: (_s, id) => '/t/' + id };
  const { view } = load('components/Levels.tsx', {
    '@/lib/tree': tree, '@/lib/store': { useStore }, 'next/navigation': { useParams: () => ({ id: 's' }) },
    '@/lib/nav': { paths, useGo: () => () => {} }, './Verdict': verdict, './Runtime': {},
    './CheckLevel': { CheckLevelPicker: () => null }, './Overview': {}, './ui/Disclosure': load('components/ui/Disclosure.tsx'), './ui/Menu': { Menu: () => null }, './RefreshRing': { RefreshRing: () => null, useSchedule: () => null },
    './ui/ContentMotion': load('components/ui/ContentMotion.tsx'),
    './ui/LitSurface': load('components/ui/LitSurface.tsx'),
  }, {}, '\nexports.view = ConversationTicker;');
  function currentCard(playback) {
    return renderToStaticMarkup(createElement(view, { s, playback })).match(/<article\b[^>]*>([\s\S]*?)<\/article>/)?.[1];
  }
  for (const playback of [false, true]) {
    const html = currentCard(playback);
    assert.ok(html.includes(central.researchGroup));
    assert.match(html, /Kontext aus dem Gespräch/);
    const header = html.match(/<header\b[^>]*>[\s\S]*?<\/header>/)[0];
    assert.match(header, /\bsticky\b/);
    assert.doesNotMatch(header, /overflow-y-auto|Kontext aus dem Gespräch|Einordnung des Gesprächsstrangs/);
    assert.match(html.slice(header.length), /Einordnung des Gesprächsstrangs.*Argumentation/);
    assert.match(html, /Aussagen prüfen <span[^>]*>\(3\)<\/span>/);
    assert.match(html, /4 von 7 Aussagen geprüft/);
    assert.equal((html.match(/data-claim-id=/g) || []).length, 7);
    assert.doesNotMatch(html, /DeepSeek|Gruppe prüfen/);
    const row = html.match(/<li[^>]*data-claim-id="c_owclkaav"[^>]*>([\s\S]*?)<\/li>/)[1];
    for (const text of ['Zentrale Aussage', '/c/' + central.id, central.quote, tree.fmtTime(central.start), central.finding]) {
      assert.ok(row.includes(text), text);
    }
  }
  state.playbackTime = 7473;
  const past = currentCard(true);
  assert.match(past, /2 von 2 Aussagen geprüft/);
  assert.doesNotMatch(past, /c_531ipkan/);
  assert.match(past, /<button[^>]*disabled[^>]*>(?:<svg.*?<\/svg>)?Aussagen prüfen <span[^>]*>\(0\)<\/span><\/button>/);
});

test('transcript reveals a paragraph word by word while it is being played', () => {
  const seg = { text: 'Eins zwei drei vier', start: 10, end: 14, words: [10, 10.5, 12, 13.5] };
  assert.equal(spokenText(seg, 10.2), 'Eins');
  assert.equal(spokenText(seg, 12.1), 'Eins zwei drei');
  assert.equal(spokenText(seg, 14), 'Eins zwei drei vier');
  // Ohne Wortzeiten gleichmäßig über die Dauer verteilt
  assert.equal(spokenText({ text: 'a b c d', start: 0, end: 4 }, 2.5), 'a b c');
});
