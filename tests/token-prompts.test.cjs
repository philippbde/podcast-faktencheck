const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../scripts/typescript.cjs');
const requirePure = require('../scripts/pure-modules.cjs');

// Prompt-Bauer für Gliederung und Faktencheck: echter Code, Abo-Aufruf abgefangen, keine Anfragen nach außen.
function load(file, mocks) {
  const context = {
    exports: {}, Error, AbortController, AbortSignal, URL, URLSearchParams, console, setTimeout, clearTimeout,
    require: (name) => (Object.hasOwn(mocks, name) ? mocks[name] : requirePure(name)),
  };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, context, { filename: file });
  return context.exports;
}
const discovery = load('lib/context-discovery.ts', {});
const tree = load('lib/tree.ts', {});
const prices = load('lib/prices.ts', {});
const calltrace = load('lib/calltrace.ts', {});
function claude(settings, answer) {
  const calls = [];
  const api = load('lib/claude.ts', {
    './model-router': load('lib/model-router.ts', {}, { AbortSignal }),
    '@anthropic-ai/sdk': class {},
    '@anthropic-ai/sdk/helpers/beta/zod': { betaZodOutputFormat: () => ({}) },
    './context-discovery': discovery,
    './settings': { getSettings: () => ({ anthropicKey: '', checkQuality: 'fast', useSubscription: true, ...settings }) },
    './limits': { recordingFetch: undefined },
    './tree': tree,
    './calltrace': calltrace,
    './prices': prices,
    './claude-cli': {
      CliError: Error,
      runClaudeCli: async (opts) => {
        calls.push(opts);
        return { structured: answer(opts), toolUses: ['WebSearch'], sourceUrls: [], cost: [], ...settings.run?.(opts) };
      },
    },
  });
  return { api, calls };
}

function session(sid = 's1') {
  return {
    session: { id: sid, title: 'Testfolge', source: 'live', mode: 'live', status: 'running', summary: 'Bisher.', createdAt: '2026-12-01',
      contextNotes: '', contextDossier: '## Personen\n- Anna Muster, Moderation', profile: 'Nachrichtenrunde', focus: '', throttle: '' },
    speakers: [{ id: 'sp1', label: 'Sprecher A', name: 'Anna Muster', color: 0 }, { id: 'sp2', label: 'Sprecher B', name: null, color: 1 }],
    speakerAliases: {},
    segments: [
      { id: 'g1', speakerId: 'sp1', start: 0, end: 10, text: 'Willkommen, ich bin Anna Muster.' },
      { id: 'g2', speakerId: 'sp2', start: 10, end: 20, text: 'Hallo, schön hier zu sein.' },
      { id: 'g3', speakerId: 'sp1', start: 20, end: 30, text: 'Die Inflation lag im November bei 2,1 Prozent.' },
    ],
    topics: [{ id: 't1', title: 'Wirtschaft', summary: 'Es geht um Preise.', position: 0 }],
    aspects: [{ id: 'a1', topicId: 't1', title: 'Inflation', summary: 'Teuerung im November.', position: 0 }],
    claims: [
      { id: 'c1', aspectId: 'a1', researchGroup: 'Preise im Herbst', text: 'Die Inflation lag im November bei 2,1 Prozent.', quote: 'Die Inflation lag im November bei 2,1 Prozent.', start: 20, segmentId: 'g3', verdict: 'unchecked', type: 'statistic', checkworthiness: 0.8 },
      { id: 'c2', aspectId: 'a1', researchGroup: 'Preise im Herbst', text: 'Lebensmittel wurden um 3 Prozent teurer.', quote: 'Lebensmittel 3 Prozent', start: 25, segmentId: 'g3', verdict: 'unchecked', type: 'statistic', checkworthiness: 0.6 },
    ],
    contexts: [{ ownerId: 'a1', researchGroup: 'Preise im Herbst', at: 30, text: 'Es geht um die Teuerung im Herbst.', centralClaimId: null, current: true }],
  };
}
test('Faktencheck über das Abo nennt ein Budget für Suchen und Seitenabrufe', async () => {
  const verdict = { verdict: 'true', confidence: 0.9, finding: 'Stimmt.', reasoning: 'Beleg.', sources: [] };
  const older = { version: 1, routes: { Faktencheck: { model: 'claude-sonnet-5-5', via: 'Abo', effort: 'auto' } } };
  const fast = claude({ routing: older }, () => ({ ...verdict, verdict: 'unsupported' }));
  const s = session('s8');
  await fast.api.checkClaim(s, 'c1');
  assert.match(fast.calls[0].prompt, /höchstens 3 Suchen mit WebSearch \(Modus standard\) und höchstens 1 Seitenabruf mit WebFetch/);
  assert.equal(fast.calls[0].maxTurns, 7);

  s.claims[0].userNote = 'Bitte prüfe die Bezugsgröße.';
  await fast.api.checkClaim(s, 'c1');
  assert.match(fast.calls[1].prompt, /höchstens 3 gezielte Suchen/);
  s.claims[0].userNote = '';
  s.claims[0].type = 'legal';
  await fast.api.checkClaim(s, 'c1');
  assert.match(fast.calls[2].prompt, /höchstens 3 gezielte Suchen/);
  s.claims[0].type = 'statistic';

  const thorough = claude({ checkQuality: 'thorough' }, () => ({ ...verdict, verdict: 'unsupported' }));
  await thorough.api.checkClaim(s, 'c1');
  assert.match(thorough.calls[0].prompt, /höchstens 5 gezielte Suchen/);

  const group = claude({}, () => ({ results: [{ ...verdict, verdict: 'unsupported', claimId: 'c1' }] }));
  await group.api.checkClaims(s, ['c1', 'c2']);
  assert.match(group.calls[0].prompt, /höchstens 4 gezielte Suchen/);
});

test('Sonnet 5.6 ist Standard und bekommt nur bei einzelnen Aussagen das knappe Budget', async () => {
  const unsupported = { verdict: 'unsupported', confidence: 0.9, finding: 'Offen.', reasoning: 'Kein Beleg.', sources: [] };
  const tight = /höchstens 2 Suchen mit WebSearch, gleichzeitig im selben Schritt, und höchstens 1 Seitenabruf/;
  const s = session('s9');
  const single = claude({}, () => unsupported);
  await single.api.checkClaim(s, 'c1');
  assert.equal(single.calls[0].model, 'claude-sonnet-5-6');
  assert.match(single.calls[0].prompt, tight);
  await single.api.checkClaim(s, 'c1', false, undefined, { careful: true });
  assert.doesNotMatch(single.calls[1].prompt, tight);
  const group = claude({}, () => ({ results: ['c1', 'c2'].map(claimId => ({ ...unsupported, claimId })) }));
  await group.api.checkClaims(s, ['c1', 'c2']);
  assert.match(group.calls[0].prompt, /höchstens 4 gezielte Suchen/);
});

test('Abo-Checks can reuse a verbatim WebFetch excerpt within the same conversation', async () => {
  const url = 'https://quelle.test/preise';
  const snippet = 'Die Lebensmittelpreise stiegen im November um 3 Prozent.';
  const verdict = { verdict: 'true', confidence: 0.9, finding: 'Stimmt.', reasoning: 'Der Bericht belegt die Zahl.', sources: [{ url, title: 'Preisbericht', snippet }] };
  const makeCost = () => [{ tokens: 100, request: {} }];
  const { api, calls } = claude({
    run: opts => opts.prompt.includes('Belegte Werkzeugauszüge')
      ? { toolUses: [], sourceUrls: [], cost: makeCost() }
      : { toolUses: ['WebFetch'], sourceUrls: [url], sourceTexts: new Map([[url, 'Preise. ' + snippet]]), cost: makeCost() },
  }, () => verdict);
  const s = session();
  await api.checkClaim(s, 'c1');
  const cached = await api.checkClaim(s, 'c2');
  assert.equal(cached.result.sources[0].snippet, snippet);
  assert.equal(cached.cost[0].request.sourceCacheHits, 1);
  assert.equal(calls[0].system, calls[1].system);
  assert.match(calls[1].prompt, /Belegte Werkzeugauszüge/);
  assert.equal(calls.length, 2);

  await api.checkClaim(session('different-episode'), 'c1');
  assert.doesNotMatch(calls.at(-1).prompt, /Belegte Werkzeugauszüge/);
  s.claims[1].userNote = 'Bitte erneut prüfen.';
  await api.checkClaim(s, 'c2');
  assert.doesNotMatch(calls.at(-1).prompt, /Belegte Werkzeugauszüge/);
});

test('a URL alone is insufficient to cache evidence, and an altered quote triggers fresh research', async () => {
  const url = 'https://quelle.test/preise';
  const snippet = 'Die Lebensmittelpreise stiegen im November um 3 Prozent.';
  const verdict = { verdict: 'true', confidence: 0.9, finding: 'Stimmt.', reasoning: 'Der Bericht belegt die Zahl.', sources: [{ url, title: 'Preisbericht', snippet }] };
  const { api, calls } = claude({
    run: opts => {
      const offer = opts.prompt.includes('Belegte Werkzeugauszüge');
      return {
        toolUses: offer ? [] : ['WebFetch'],
        sourceUrls: offer ? [] : [url],
        sourceTexts: calls.length > 1 && !offer ? new Map([[url, snippet]]) : undefined,
        cost: [{ tokens: 100, request: {} }],
      };
    },
  }, opts => opts.prompt.includes('Belegte Werkzeugauszüge')
    ? { ...verdict, sources: [{ ...verdict.sources[0], snippet: snippet.replace('3', '8') }] }
    : verdict);
  const s = session();
  await api.checkClaim(s, 'c1');
  await api.checkClaim(s, 'c2');
  assert.doesNotMatch(calls[1].prompt, /Belegte Werkzeugauszüge/);
  const { result, cost } = await api.checkClaim(s, 'c2');
  assert.match(calls[2].prompt, /Belegte Werkzeugauszüge/);
  assert.doesNotMatch(calls[3].prompt, /Belegte Werkzeugauszüge/);
  assert.equal(result.sources[0].snippet, snippet);
  assert.equal(cost.reduce((n, part) => n + part.tokens, 0), 200);
});

test('a nearby related claim can reuse original search text without sharing it with unrelated claims in a batch', async () => {
  const url = 'https://quelle.test/preise';
  const snippet = 'Die Lebensmittelpreise stiegen im November um 3 Prozent.';
  const verdict = { verdict: 'true', confidence: 0.9, finding: 'Stimmt.', reasoning: 'Der Bericht belegt die Zahl.', sources: [{ url, title: 'Preisbericht', snippet }] };
  const { api, calls } = claude({
    run: opts => opts.prompt.includes('Belegte Werkzeugauszüge')
      ? { toolUses: [], sourceUrls: [] }
      : { toolUses: ['WebSearch'], sourceUrls: [url], sourceTexts: new Map([[url, snippet]]) },
  }, opts => {
    if (opts.prompt.includes('ID: c3')) return { results: ['c2', 'c3'].map(claimId => ({ ...verdict, claimId })) };
    if (opts.prompt.includes('Aussage: Die Inflation')) return { ...verdict, sources: [{ ...verdict.sources[0], snippet: 'Preise lagen höher.' }] };
    return verdict;
  });

  const s = session();
  s.claims[1].researchGroup = 'Verbraucherpreise';
  s.claims.push({ ...s.claims[1], id: 'c3', start: 200 });
  await api.checkClaim(s, 'c1');
  const { result } = await api.checkClaim(s, 'c2');
  assert.match(calls[1].prompt, /Belegte Werkzeugauszüge/);
  assert.equal(result.sources[0].snippet, snippet, 'the original tool text is used, not the paraphrase');

  const batch = await api.checkClaims(s, ['c2', 'c3']);
  assert.match(calls[2].prompt, /"ids":\["c2"\]/);
  assert.doesNotMatch(calls[3].prompt, /Belegte Werkzeugauszüge/);
  assert.equal(batch.results.size, 2);
});

test('die Gliederung bekommt einen Hinweis zum Themensprung nur, wenn es einen gibt', async () => {
  const { api, calls } = claude({}, () => ({}));
  const s = session('s10');
  for (const shift of [undefined, 'new', 'same']) await api.analyzeChunk(s, s.segments, [], false, undefined, false, shift).catch(() => {}); // nur die Anfrage zählt
  assert.equal(calls.length, 3);
  assert.doesNotMatch(calls[0].prompt, /Vorprüfung/);
  assert.match(calls[1].prompt, /Vorprüfung hält einen Themensprung/);
  assert.match(calls[2].prompt, /Vorprüfung hält das neue Transkript für eine Fortsetzung/);
});
