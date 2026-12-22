const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../scripts/typescript.cjs');
const requirePure = require('../scripts/pure-modules.cjs');

// Load the real TypeScript with isolated dependencies; never touch local data or APIs.
function load(file, mocks, extra = {}) {
  const context = {
    exports: {}, Error, AbortController, URL, URLSearchParams, console,
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval: () => {},
    require: (name) => Object.hasOwn(mocks, name) ? mocks[name] : requirePure(name),
    ...extra,
  };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, context, { filename: file });
  return context.exports;
}
const discovery = load('lib/context-discovery.ts', {});
const tree = load('lib/tree.ts', {});
const limits = load('lib/subscription-limit.ts', {});
const prices = load('lib/prices.ts', {});
const calltrace = load('lib/calltrace.ts', {});
const analytics = load('lib/analytics.ts', { './prices': prices, './analytics-labels': load('lib/analytics-labels.ts', {}) });
const dbMocks = { './tree': tree, './bus': { publish() {} }, './seed': { DEMO_ID: 'demo', seedDemo() {} }, './episodefile': { removeEpisodeFile() {} }, './analytics': analytics, './settings': { getSettings: () => ({ checkQuality: 'fast', autoCheckThreshold: 0.75, useSubscription: true }) } };
const flush = () => new Promise(setImmediate);
function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
const snapshot = () => ({
  session: { id: 's', source: 'episode', audioUrl: 'https://example.test/a.mp3', mode: 'complete',
    status: 'idle', throttle: '', costUsd: 0, title: 'Test', createdAt: '2026-01-01' },
  segments: [], speakers: [], topics: [{ id: 't', title: 'Test' }], aspects: [],
  claims: [{ id: 'c', text: 'Test', quote: 'Test', start: 0, verdict: 'unchecked', checkworthiness: .8, type: 'statistic' }],
});
const emptyAnalysis = { new_topics: [], new_aspects: [], claims: [], renames: [], summaries: [],
  move_aspects: [], merge_topics: [], speaker_names: [], speaker_matches: [] };
function claude(create, parse, options = {}) {
  class SDK { constructor() { this.beta = { messages: { create, parse: parse ?? (async () => {
    throw new SDK.BadRequestError('compiled grammar is too large');
  }) } }; } }
  SDK.BadRequestError = class extends Error {};
  return load('lib/claude.ts', {
    './model-router': load('lib/model-router.ts', {}, { AbortSignal }),
    '@anthropic-ai/sdk': SDK,
    '@anthropic-ai/sdk/helpers/beta/zod': { betaZodOutputFormat: () => ({}) },
    './context-discovery': discovery,
    './settings': { getSettings: () => ({ anthropicKey: 'mock', checkQuality: 'fast', ...options.settings }) },
    './tree': tree,
    './limits': { recordingFetch: undefined },
    './calltrace': calltrace,
    './prices': prices,
    './codex-cli': { runCodex: options.codex },
    './claude-cli': { runClaudeCli: options.cli ?? (() => { throw new Error('CLI im Test nicht erwartet'); }), CliError: Error },
  });
}
const verdict = { type: 'tool_use', name: 'submit_verdict', id: 'v',
  input: { verdict: 'true', confidence: .9, finding: 'Test', reasoning: 'Test', sources: [{ title: 'Tabelle', url: 'https://quelle.test/tabelle', snippet: 'Beleg' }] } };
function response(content, searches = 0, stop_reason = 'tool_use') {
  if (searches) content = [{ type: 'web_search_tool_result', content: [{ url: 'https://quelle.test/tabelle' }] }, ...content];
  return { content, stop_reason, model: 'claude-sonnet-5-5',
    usage: { input_tokens: 100, output_tokens: 50, server_tool_use: { web_search_requests: searches } } };
}

const completeAnalysis = { ...emptyAnalysis, claim_updates: [], conversation_contexts: [], segment_kinds: [],
  episode_summary: null, episode_title: null };
const analysisCall = (input) => ({ type: 'tool_use', name: 'submit_analysis', id: 'a', input });

test('subscription failures never use the API unless fallback is explicitly enabled, for checks and auxiliary work', async () => {
  for (const subscriptionApiFallback of [undefined, false]) {
    let apiCalls = 0;
    const failure = Object.assign(new Error('Abo-Limit'), { cost: [{ model: 'Claude (Abo)', tokens: 10 }] });
    const api = claude(async () => { apiCalls++; }, async () => { apiCalls++; }, {
      settings: { useSubscription: true, useSubscriptionAux: true, subscriptionApiFallback },
      cli: async () => { throw failure; },
    });
    for (const call of [() => api.checkClaim(snapshot(), 'c'), () => api.analyzeSpeakers(snapshot())]) {
      await assert.rejects(call, e => e === failure && e.cost.length === 1);
    }
    assert.equal(apiCalls, 0);
  }
});

test('explicit API fallback retains subscription usage and returns the API result', async () => {
  let apiCalls = 0;
  const api = claude(async () => { apiCalls++; return response([verdict], 1); }, undefined, {
    settings: { useSubscription: true, subscriptionApiFallback: true },
    cli: async () => { throw Object.assign(new Error('Abo-Limit'), { cost: [{ model: 'Claude (Abo)', tokens: 10 }] }); },
  });
  const result = await api.checkClaim(snapshot(), 'c');
  assert.equal(apiCalls, 1);
  assert.equal(result.result.verdict, 'true');
  assert.equal(result.cost.length, 2);
});

test('subscription mode returns CLI results without touching an available API key', async () => {
  let cliCalls = 0;
  const api = claude(async () => { throw new Error('API must not run'); }, undefined, {
    settings: { useSubscription: true, useSubscriptionAux: true },
    cli: async () => { cliCalls++; return { structured: verdict.input, toolUses: ['WebSearch'], sourceUrls: ['https://quelle.test/tabelle'], cost: [] }; },
  });
  const result = await api.checkClaim(snapshot(), 'c');
  assert.equal(result.result.verdict, 'true');
  assert.equal(cliCalls, 1);
});

test('outline fallback corrects invalid fields immediately and counts both responses', async () => {
  const requests = [];
  const api = claude(async (body) => {
    requests.push(body);
    return response([analysisCall(requests.length === 1 ? { ...completeAnalysis, claims: 'invalid' } : completeAnalysis)]);
  });
  const result = await api.analyzeChunk(snapshot(), [], [], false);
  assert.equal(requests.length, 2);
  assert.match(requests[1].messages[0].content, /claims:/);
  assert.equal(result.cost.length, 2);
  assert.equal(result.analysis.claims.length, 0);
});

test('outline fallback stops after one correction and reports invalid fields with all costs', async () => {
  let calls = 0;
  const api = claude(async () => { calls++; return response([analysisCall({ ...completeAnalysis, claims: null })]); });
  await assert.rejects(api.analyzeChunk(snapshot(), [], [], false), e => {
    assert.match(e.message, /claims:/);
    assert.equal(e.cost.length, 2);
    return true;
  });
  assert.equal(calls, 2);
});

test('outline fallback retains usage if the correction request fails', async () => {
  const failure = new Error('offline');
  let calls = 0;
  const api = claude(async () => { if (calls++) throw failure; return response([]); });
  await assert.rejects(api.analyzeChunk(snapshot(), [], [], false), e => {
    assert.equal(e, failure);
    assert.equal(e.cost.length, 1);
    return true;
  });
});

test('outline fallback rejects truncated output even when its tool input validates', async () => {
  const api = claude(async () => response([analysisCall(completeAnalysis)], 0, 'max_tokens'));
  await assert.rejects(api.analyzeChunk(snapshot(), [], [], false), /Tokenlimit erreicht/);
});

test('outline fallback does not retry refusals or unrelated API errors', async () => {
  let calls = 0;
  const api = claude(async () => { calls++; return response([], 0, 'refusal'); });
  await assert.rejects(api.analyzeChunk(snapshot(), [], [], false), /abgelehnt/);
  assert.equal(calls, 1);
  const failure = new Error('offline');
  const direct = claude(async () => { throw new Error('unexpected fallback'); }, async () => { throw failure; });
  await assert.rejects(direct.analyzeChunk(snapshot(), [], [], false), e => e === failure);
});

test('rejects a second verdict without research and retains both rounds of costs', async () => {
  let calls = 0;
  const api = claude(async () => { calls++; return response([verdict]); });
  await assert.rejects(api.checkClaim(snapshot(), 'c'), (e) => {
    assert.match(e.message, /ohne Webrecherche/);
    assert.equal(e.cost.length, 2);
    return true;
  });
  assert.equal(calls, 2);
});

test('accepts a verdict after research following the reminder', async () => {
  let calls = 0;
  const api = claude(async () => response([verdict], calls++ ? 1 : 0));
  const result = await api.checkClaim(snapshot(), 'c');
  assert.equal(result.result.verdict, 'true');
  assert.equal(result.cost.length, 2);
});

for (const kind of ['check', 'research']) {
  test(`${kind} preserves prior usage and error identity when a later request fails`, async () => {
    let calls = 0;
    const failure = new Error('API unavailable');
    const api = claude(async () => {
      if (calls++) throw failure;
      return response([], 1, 'pause_turn');
    });
    await assert.rejects(kind === 'check' ? api.checkClaim(snapshot(), 'c') : api.researchContext(snapshot(), 'notes'), (e) => {
      assert.equal(e, failure);
      assert.equal(e.cost.length, 1);
      assert.ok(e.cost[0].tokensUsd > 0);
      assert.equal(e.cost[0].searchUsd, .01);
      return true;
    });
  });
}

test('aborting between research rounds prevents another request and retains usage', async () => {
  const controller = new AbortController();
  let calls = 0;
  const api = claude(async (_body, options) => {
    assert.equal(options.signal, controller.signal);
    calls++;
    controller.abort();
    return response([], 1, 'pause_turn');
  });
  await assert.rejects(api.researchContext(snapshot(), 'notes', controller.signal), (e) => {
    assert.equal(e.cost.length, 1);
    return true;
  });
  assert.equal(calls, 1);
});

function pipeline(overrides = {}) {
  const snap = snapshot();
  let nextId = 0;
  const ops = [], usage = [];
  const api = load('lib/pipeline.ts', {
    './context-discovery': discovery,
    './subscription-activity': { subscriptionActivity: () => ({ active: [], windows: [], byStage: [] }) },
    './subscription-limit': limits,
    './pause': { stagePause: () => null, pauseActive: () => false, clearPause() {}, ...overrides.pause },
    './claude': { friendlyError: String, analyzeChunk: async () => ({ analysis: emptyAnalysis, cost: [] }),
      reviewOutline: async () => ({ review: { ...emptyAnalysis, move_claims: [], merge_claims: [], group_contexts: [], weights: [], profile: null }, cost: [] }), ...overrides.claude },
    './db': {
      saveStructure: (_sid, next) => Object.assign(snap, next),
      getSnapshot: () => snap,
      listSessions: () => [{ session: snap.session, verdicts: snap.claims.map(c => c.verdict) }],
      applyAndPublish: (_sid, op) => {
        ops.push(op);
        if (op.type === 'session_meta') Object.assign(snap.session, op.patch);
        if (op.type === 'set_check') Object.assign(snap.claims.find(c => c.id === op.claimId), op);
        if (op.type === 'add_speaker') snap.speakers.push(op.speaker);
        if (op.type === 'add_segment') snap.segments.push(op.segment);
        if (op.type === 'add_claim') snap.claims.push(op.claim);
        if (op.type === 'conversation_context') snap.contexts = tree.applyOp(snap, op).contexts;
        if (op.type === 'topic_assessment') snap.assessments = tree.applyOp(snap, op).assessments;
        if (op.type === 'add_topic') snap.topics.push(op.topic);
        if (op.type === 'add_aspect') snap.aspects.push(op.aspect);
      },
      savedTranscript: () => undefined, saveTranscript() {}, ...overrides.db,
      recordUsage: (_sid, rows) => usage.push(...rows), recordClaudeCall: () => undefined, claudeCostOf: () => 0,
    },
    './bus': { publish: (_sid, op) => ops.push(op), publishResync() {}, listenerCount: () => 0 },
    './live-ingest': {
      liveRun: () => undefined,
      saveLiveBatch: (_sid, batch) => {
        const appended = batch.segments.map(raw => ({
          ...raw, id: `seg${++nextId}`, speakerId: `s_${batch.run}_sp${raw.speaker}`,
        }));
        const speakers = [];
        for (const seg of appended) {
          if (!snap.speakers.some(sp => sp.id === seg.speakerId)) {
            const sp = { id: seg.speakerId, label: 'Sprecher', color: 0 };
            speakers.push(sp);
            snap.speakers.push(sp);
          }
          snap.segments.push(seg);
        }
        return { appended, speakers, replaced: new Map(), closed: batch.duration !== undefined };
      },
    },
    './analytics': { withCause: (_cause, fn) => fn() },
    './debugstats': { bootedAt: 0, statsOf: () => ({ audioChunks: 0, audioBytes: 0, calls: [], analyses: [], ops: 0, opTypes: {}, interims: 0 }), traceAnalysis() {}, traceAudio() {}, traceCall() {} },
    './settings': { claudeReady: () => true, getSettings: () => ({ autoCheckThreshold: .75, checkQuality: 'fast' }) },
    './tree': { ...tree, newId: () => `seg${++nextId}` },
    './decision-tasks': { selectClaims: async () => undefined, worthOf: () => c => c.checkworthiness, drawSample: () => undefined, doubtful: async () => false,
      covered: async () => false, needsControl: () => false, recordControl() {}, needsAssessment: async () => true, ...overrides.decisions },
    './decide': { partnersOf: () => [], ...overrides.decide },
    './checklevels': { stricter: t => t >= .75 ? t : t >= .6 ? .75 : .6 },
    // Kein Download im Test: Deepgram bekommt wie früher die Adresse
    './episodefile': { episodeFile: () => null, downloadEpisode: async () => { throw new Error('offline'); }, ...overrides.episodefile },
    './deepgram': { DEEPGRAM_USD_PER_MIN: { prerecorded: 0 },
      transcribeUrl: async () => ({ segments: [{ speaker: 0, start: 0, end: 240, text: 'Test' }], duration: 240 }),
      ...overrides.deepgram },
  }, overrides.globals);
  const heartbeat = () => {
    api.liveHeartbeat('s', 'run', '', null);
    return api.runnerOf('s');
  };
  const emitLive = (segments) => api.receiveLiveBatch('s', { run: 'run', segments });
  return { api, snap, ops, usage, heartbeat, emitLive };
}

test('outline replaces new and legacy placeholder titles while preserving a named episode', async () => {
  const generated = 'Das Gespräch über Preise';
  for (const [title, expected] of [
    ['Tab-Mithören 11.12.26, 19:00', generated],
    ['Live-Mitschnitt 11.12.26, 19:00', generated],
    ['Folge', generated],
    ['Episode', generated],
    ['Folge 7 über Preise', 'Folge 7 über Preise'],
    ['Tab-Mithören: So hören wir Podcasts', 'Tab-Mithören: So hören wir Podcasts'],
  ]) {
    const { api, snap, emitLive } = pipeline({ claude: {
      analyzeChunk: async () => ({ analysis: { ...completeAnalysis, episode_title: generated }, cost: [] }),
    } });
    snap.session.source = snap.session.mode = 'live';
    snap.session.title = title;
    emitLive([{ speaker: 0, start: 0, end: 26, text: 'Heute sprechen wir über Preise.' }]);
    await flush();
    assert.equal(snap.session.title, expected, title);
    api.cancelSession('s');
  }
});

test('reconnecting during final analysis keeps the session running until completion', async () => {
  const final = deferred();
  const { api, snap } = pipeline({ claude: { analyzeChunk: async (_s, _segs, _before, isFinal) =>
    isFinal ? final.promise : { analysis: emptyAnalysis, cost: [] } } });
  await api.startEpisode('s');
  await flush();
  assert.equal(snap.session.progress, 'Abschluss-Durchlauf …');
  assert.ok(api.runnerOf('s'));
  api.recoverStale('s');
  assert.equal(snap.session.status, 'running');
  final.resolve({ analysis: emptyAnalysis, cost: [] });
  await flush();
  assert.equal(snap.session.status, 'done');
  assert.equal(api.runnerOf('s'), undefined);
});

test('cancelling transcription aborts its request and ignores a late response', async () => {
  const pending = deferred();
  let signal;
  const { api, ops } = pipeline({
    episodefile: { episodeFile: () => ({ path: '/tmp/x.audio', type: 'audio/mpeg', size: 1 }) },
    deepgram: { transcribeFile: (_file, _type, s) => { signal = s; return pending.promise; } },
  });
  const work = api.startEpisode('s');
  api.cancelSession('s');
  const count = ops.length;
  assert.equal(signal.aborted, true);
  pending.resolve({ segments: [{ speaker: 0, start: 0, end: 240, text: 'late' }], duration: 240 });
  await work;
  assert.equal(ops.length, count);
  assert.equal(api.runnerOf('s'), undefined);
});

test('cancellation aborts checks and research, drops queued checks, and suppresses late results', async () => {
  const checks = [], research = deferred();
  let researchSignal;
  const { api, snap, ops } = pipeline({ claude: {
    checkClaim: (_s, _id, _fast, signal) => { const d = deferred(); checks.push({ ...d, signal }); return d.promise; },
    researchContext: (_s, _notes, signal) => { researchSignal = signal; return research.promise; },
  } });
  snap.claims = Array.from({ length: 4 }, (_, i) => ({ ...snap.claims[0], id: `c${i}` }));
  snap.claims.forEach(c => api.enqueueCheck('s', c.id));
  api.startResearch('s', 'notes');
  assert.equal(checks.length, 3);
  api.cancelSession('s');
  const count = ops.length;
  assert.equal(researchSignal.aborted, true);
  checks.forEach(c => { assert.equal(c.signal.aborted, true); c.resolve({ result: { verdict: 'true' }, cost: [] }); });
  research.resolve({ dossier: 'late', cost: [] });
  await flush();
  assert.equal(checks.length, 3);
  assert.equal(ops.length, count);
  assert.equal(api.getActivity().checks.length, 0);
  assert.equal(api.getActivity().research.length, 0);
});

test('cancelling final analysis aborts the request and ignores its late tree changes', async () => {
  const final = deferred();
  let signal;
  const { api, ops } = pipeline({ claude: { analyzeChunk: async (_s, _segs, _before, isFinal, s) => {
    if (!isFinal) return { analysis: emptyAnalysis, cost: [] };
    signal = s;
    return final.promise;
  } } });
  await api.startEpisode('s');
  await flush();
  api.cancelSession('s');
  const count = ops.length;
  assert.equal(signal.aborted, true);
  final.resolve({ analysis: { ...emptyAnalysis, new_topics: [{ ref: 'new', title: 'late', summary: '' }] }, cost: [] });
  await flush();
  assert.equal(ops.length, count);
});

test('live restart restores stored transcript that has not been analyzed', () => {
  const { api, snap, heartbeat } = pipeline();
  snap.session.source = 'live';
  snap.session.mode = 'live';
  snap.session.analyzedUntil = 20;
  snap.segments.push({ id: 'done', start: 0, end: 20 }, { id: 'waiting', start: 21, end: 30 });
  const runner = heartbeat();
  assert.deepEqual(Array.from(runner.backlog, x => x.id), ['waiting']);
  assert.equal(runner.shown.size, 2);
  api.cancelSession('s');
});

test('historical refinement adds facts serially, prioritizes live audio and preserves current state', async () => {
  const pending = deferred();
  const calls = [];
  const { api, snap, ops, heartbeat } = pipeline({ claude: {
    analyzeChunk: async (_s, segs, _before, _final, _signal, refine) => {
      calls.push({ ids: segs.map(s => s.id), refine });
      if (calls.length === 1) return pending.promise;
      return { analysis: completeAnalysis, cost: [] };
    },
  } });
  Object.assign(snap.session, { source: 'live', mode: 'live', analyzedUntil: 250, currentTopicId: 't' });
  snap.aspects.push({ id: 'a', topicId: 't', title: 'Thema' });
  snap.segments.push(...[0, 130, 230].map((start, i) => ({ id: `old${i}`, speakerId: 's_sp0', start, end: start + 20, text: 'Ein Detail' })));
  const runner = heartbeat();
  assert.equal(api.refineSession('s'), 3);
  assert.equal(api.refineSession('s'), 3); // repeated request shares the same queue
  runner.backlog.push({ id: 'live', speakerId: 's_sp0', start: 251, end: 290, text: 'Aktuell' });
  pending.resolve({ analysis: { ...completeAnalysis,
    claims: [{ ref: 'C1', aspect: 'a', research_group: null, segment_id: 'old0', text: 'Ein Detail', quote: 'Ein Detail', type: 'scientific', checkworthiness: .2 }],
    summaries: [{ id: 't', summary: 'Veraltete Zusammenfassung' }],
    episode_summary: 'Alte Folge', episode_title: 'Alter Titel',
    speaker_names: [{ speaker_id: 's_sp0', name: 'Falsch' }],
    conversation_contexts: [{ owner: 't', research_group: null, context: 'Früher', central_claim: null, current: true }],
  }, cost: [] });
  await flush();
  assert.deepEqual(calls.map(c => Array.from(c.ids)), [['old0'], ['live'], ['old1', 'old2']]);
  assert.deepEqual(calls.map(c => c.refine), [true, false, true]);
  assert.equal(snap.session.analyzedUntil, 290);
  assert.equal(snap.session.currentTopicId, 't');
  assert.equal(snap.claims.find(c => c.text === 'Ein Detail').verdict, 'unchecked');
  assert.equal(snap.claims.find(c => c.id === 'c').text, 'Test');
  assert.equal(runner.refinement.length, 0);
  assert.ok(!ops.some(op => op.type === 'update_summary' || op.type === 'rename_speaker'));
  assert.equal(snap.contexts[0].current, false);
  api.cancelSession('s');
});

test('failed historical refinement keeps its queue and leaves the live recording active', async () => {
  const { api, snap, heartbeat } = pipeline({ claude: {
    analyzeChunk: async () => { throw new Error('offline'); },
  } });
  Object.assign(snap.session, { source: 'live', mode: 'live', analyzedUntil: 20 });
  snap.segments.push({ id: 'old', speakerId: 's_sp0', start: 0, end: 20, text: 'Detail' });
  const runner = heartbeat();
  api.refineSession('s');
  await flush();
  assert.equal(runner.refinement.length, 1);
  assert.ok(runner.refinementRetryAt > Date.now());
  assert.equal(runner.ended, false);
  assert.equal(snap.session.status, 'running');
  assert.equal(snap.session.analyzedUntil, 20);
  api.cancelSession('s');
});

test('completed recordings can be refined without transcribing audio again', async () => {
  const calls = [];
  const { api, snap } = pipeline({ claude: { analyzeChunk: async (_s, segs, _before, final, _signal, refine) => {
    calls.push({ final, refine, ids: Array.from(segs, s => s.id) });
    return { analysis: completeAnalysis, cost: [] };
  } }, deepgram: { transcribeUrl: () => { throw new Error('must not transcribe'); } } });
  Object.assign(snap.session, { status: 'done', source: 'live', mode: 'live', analyzedUntil: 20 });
  snap.segments.push({ id: 'old', speakerId: 's_sp0', start: 0, end: 20, text: 'Detail' });
  assert.equal(api.refineSession('s'), 1);
  await flush();
  assert.deepEqual(calls, [{ final: false, refine: true, ids: ['old'] }, { final: true, refine: false, ids: [] }]);
  assert.equal(snap.session.status, 'done');
  assert.equal(snap.session.analyzedUntil, 20);
  assert.equal(api.runnerOf('s'), undefined);
});

test('live analysis leaves cross-connection speaker matches to the overlap check', async () => {
  const { api, snap, ops, emitLive } = pipeline({
    claude: { analyzeChunk: async (s) => ({
      analysis: { ...emptyAnalysis, speaker_matches: [{ speaker_id: s.speakers.at(-1).id, same_as: 's_sp0' }] },
      cost: [],
    }) },
  });
  Object.assign(snap.session, { source: 'live', mode: 'live' });
  snap.speakers.push({ id: 's_sp0', label: 'Host', color: 0 });
  snap.segments.push({ id: 'old', speakerId: 's_sp0', start: 0, end: 5, text: 'Eine Frage' });
  emitLive([{ speaker: 0, start: 6, end: 40, text: 'Noch eine Frage' }]);
  await flush();
  assert.ok(!ops.some(x => x.type === 'merge_speakers'));
  api.cancelSession('s');
});

test('explicit speaker repair rechecks existing transcript without changing topics or claims', async () => {
  const pending = deferred();
  const { api, snap, ops } = pipeline({ claude: { analyzeSpeakers: () => pending.promise } });
  snap.speakers.push({ id: 's_sp0', name: 'Paul Ronzheimer' }, { id: 's_pause_sp0' });
  snap.segments.push({ id: 'old', speakerId: 's_sp0', start: 0, end: 5, text: 'Frage' },
    { id: 'new', speakerId: 's_pause_sp0', start: 10, end: 15, text: 'Weitere Frage' });
  const repair = api.reassignSpeakers('s');
  await assert.rejects(api.reassignSpeakers('s'), /bereits/);
  pending.resolve({ analysis: { speaker_names: [], speaker_matches: [{ speaker_id: 's_pause_sp0', same_as: 's_sp0' }], segment_kinds: [{ segment_id: 'new', kind: 'disclaimer' }] }, cost: [] });
  await repair;
  assert.ok(ops.some(x => x.type === 'merge_speakers' && x.into === 's_sp0'));
  assert.ok(ops.some(x => x.type === 'segment_kind' && x.kind === 'disclaimer'));
  assert.ok(!ops.some(x => ['add_claim','add_topic','merge_topics'].includes(x.type)));
});

test('transcript segmentation splits at pauses and speaker turns, bounds monologues, keeps every word', () => {
  const { wordsToSegments } = load('lib/deepgram.ts', { './settings': {} });
  const words = Array.from({ length: 80 }, (_, i) => ({ word: `Wort${i}`, start: i, end: i + .8, speaker: i < 40 ? 0 : 1 }));
  const segments = wordsToSegments(words);
  assert.ok(segments.length >= 4);
  assert.ok(segments.every(s => s.end - s.start <= 30));
  assert.equal(segments.map(s => s.text).join(' '), words.map(w => w.word).join(' '));
  assert.ok(segments.filter(s => s.start < 40).every(s => s.speaker === 0));
  assert.ok(segments.filter(s => s.start >= 40).every(s => s.speaker === 1));
  assert.equal(wordsToSegments([{ word: 'Unklar', start: 0, end: 1 }])[0].speaker, -1);
  // Mehrere Sätze ohne Pause bleiben eine Aussage, eine Sprechpause trennt.
  const flowing = [
    { word: 'Erstens.', start: 0, end: .5, speaker: 0 }, { word: 'Zweitens.', start: .6, end: 1.1, speaker: 0 },
    { word: 'Drittens.', start: 1.2, end: 1.7, speaker: 0 }, { word: 'Neu.', start: 3, end: 3.5, speaker: 0 },
  ];
  assert.equal(wordsToSegments(flowing).map(s => s.text).join('|'), 'Erstens. Zweitens. Drittens.|Neu.');
});

test('live analysis starts early and continues during uninterrupted speech', async () => {
  let calls = 0;
  const { api, snap, emitLive } = pipeline({
    claude: { analyzeChunk: async () => { calls++; return { analysis: emptyAnalysis, cost: [] }; } },
  });
  snap.session.mode = 'live';
  snap.session.source = 'live';
  snap.topics = [];
  emitLive([{ speaker: 0, start: 0, end: 12, text: 'Erster Gedanke.' }]);
  await flush();
  assert.equal(calls, 1);
  snap.topics.push({ id: 't', title: 'Thema' });
  emitLive([{ speaker: 0, start: 12, end: 24, text: 'Fortsetzung.' }]);
  await flush();
  assert.equal(calls, 1);
  emitLive([{ speaker: 0, start: 24, end: 37, text: 'Weiter ohne Pause.' }]);
  await flush();
  assert.equal(calls, 2);
  api.cancelSession('s');
});

test('follow transcript advances during a pending analysis without duplicate segments', async () => {
  const pending = deferred();
  const { api, snap } = pipeline({
    deepgram: { transcribeUrl: async () => ({ duration: 300, segments: Array.from({ length: 30 }, (_, i) => ({ speaker: i % 2, start: i * 10, end: (i + 1) * 10, text: `Abschnitt ${i}` })) }) },
    claude: { analyzeChunk: () => pending.promise },
  });
  snap.session.mode = 'follow';
  await api.startEpisode('s');
  api.setPlayhead('s', 0);
  assert.equal(snap.segments.length, 12);
  api.setPlayhead('s', 60);
  assert.equal(snap.segments.length, 18);
  api.setPlayhead('s', 60);
  assert.equal(snap.segments.length, 18);
  assert.equal(new Set(snap.segments.map(s => s.id)).size, 18);
  api.cancelSession('s');
  pending.resolve({ analysis: emptyAnalysis, cost: [] });
  await flush();
});

test('provisional live speaker IDs do not create lasting speakers', () => {
  const { api, snap, ops } = pipeline();
  Object.assign(snap.session, { source: 'live', mode: 'live' });
  api.liveHeartbeat('s', 'run', 'Noch vorläufig', 7);
  assert.equal(snap.speakers.length, 0);
  assert.equal(ops.at(-1).speakerId, null);
  api.cancelSession('s');
});

test('retry after analysis failure keeps the failed window and remaining transcript without retranscribing', async () => {
  let transcriptions = 0, fail = true;
  const analyzed = [];
  const { api, snap } = pipeline({
    deepgram: { transcribeUrl: async () => {
      transcriptions++;
      return { duration: 720, segments: [0, 240, 480].map(start => ({ speaker: 0, start, end: start + 240, text: `Abschnitt ${start}` })) };
    } },
    claude: { analyzeChunk: async (_s, segs, _before, final) => {
      if (!final && fail) throw new Error('credit balance');
      if (!final) analyzed.push(...segs.map(s => s.start));
      return { analysis: emptyAnalysis, cost: [] };
    } },
  });
  snap.session.analyzedUntil = 0;
  snap.claims = [];
  const originalError = console.error;
  try {
    console.error = () => {};
    await api.startEpisode('s');
    await flush();
  } finally { console.error = originalError; }
  assert.equal(snap.session.status, 'error');
  fail = false;
  api.retrySession('s');
  await flush();
  assert.equal(transcriptions, 1);
  assert.deepEqual(analyzed, [0, 240, 480]);
  assert.equal(snap.session.status, 'done');
  assert.equal(snap.segments.length, 3);
  assert.equal(new Set(snap.segments.map(s => s.id)).size, 3);
});

test('retry after a server restart skips analyzed audio and reuses persisted segments', async () => {
  const analyzed = [];
  const { api, snap } = pipeline({
    deepgram: { transcribeUrl: async () => ({ duration: 480, segments: [0, 240].map(start => ({ speaker: 0, start, end: start + 240, text: `Abschnitt ${start}` })) }) },
    claude: { analyzeChunk: async (_s, segs) => { analyzed.push(...segs.map(s => s.start)); return { analysis: emptyAnalysis, cost: [] }; } },
  });
  snap.session.status = 'error';
  snap.session.analyzedUntil = 240;
  snap.claims = [];
  snap.segments = [{ id: 'existing', speakerId: 's_sp0', start: 240, end: 480, text: 'Abschnitt 240' }];
  api.retrySession('s');
  await flush();
  assert.deepEqual(analyzed, [240]);
  assert.equal(snap.segments.length, 1);
  assert.equal(snap.segments[0].id, 'existing');
  assert.equal(snap.session.status, 'done');
});

test('retry only requeues failed checks and does not duplicate active requests', async () => {
  const pending = deferred();
  const checked = [];
  const { api, snap } = pipeline({ claude: { checkClaim: (_s, id) => { checked.push(id); return pending.promise; } } });
  snap.claims = [
    { id: 'failed', verdict: 'unchecked', reasoning: 'Prüfung fehlgeschlagen: credit balance' },
    { id: 'neverChecked', verdict: 'unchecked', reasoning: '' },
    { id: 'success', verdict: 'true', reasoning: 'Belegt' },
  ];
  assert.equal(api.retrySession('s'), 1);
  assert.equal(api.retrySession('s'), 0);
  assert.deepEqual(checked, ['failed']);
  api.cancelSession('s');
  pending.resolve({ result: { verdict: 'true' }, cost: [] });
  await flush();
});

test('a failed re-check keeps the last successful finding and its sources', async () => {
  const { api, snap } = pipeline({ claude: { checkClaim: async () => { throw new Error('credit balance'); } } });
  const src = [{ title: 'Quelle', url: 'https://quelle.test' }];
  Object.assign(snap.claims[0], { verdict: 'false', confidence: .9, finding: 'Stimmt nicht', reasoning: 'Belegt durch Quelle', sources: src, checkedAt: '2026-01-02' });
  api.enqueueCheck('s', 'c');
  await flush();
  const c = snap.claims[0];
  assert.equal(c.verdict, 'false');
  assert.equal(c.finding, 'Stimmt nicht');
  assert.deepEqual(c.sources, src);
  assert.match(c.reasoning, /Belegt durch Quelle/);
  assert.match(c.reasoning, /erneute Prüfung ist fehlgeschlagen/);
  // zweiter Fehlversuch hängt den Hinweis nicht doppelt an
  api.enqueueCheck('s', 'c');
  await flush();
  assert.equal(c.reasoning.split('erneute Prüfung ist fehlgeschlagen').length, 2);
});

test('marking a transcript passage creates one claim under "Von dir hinzugefügt" and ignores repeats', async () => {
  const checked = [];
  const { api, snap, ops } = pipeline({ claude: { checkClaim: async (_s, id) => { checked.push(id); return new Promise(() => {}); } } });
  snap.segments.push({ id: 'seg', speakerId: 'sp', start: 12, text: 'Die Zahl lag 2020 bei 5 Millionen.' });
  snap.claims = [];
  const a = api.addUserClaim('s', 'seg', 'Die Zahl lag 2020 bei 5 Millionen.');
  assert.equal(a.existing, false);
  const b = api.addUserClaim('s', 'seg');
  assert.equal(b.existing, true);
  assert.equal(b.claimId, a.claimId);
  assert.equal(ops.filter(o => o.type === 'add_claim').length, 1);
  assert.equal(ops.find(o => o.type === 'add_topic').topic.title, 'Von dir hinzugefügt');
  await flush();
  assert.deepEqual(checked, [a.claimId]);
  assert.equal(api.addUserClaim('s', 'missing'), null);
});

test('a marked passage joins the aspect of the nearest detected claim and is flagged as user-added', () => {
  const { api, snap, ops } = pipeline({ claude: { checkClaim: () => new Promise(() => {}) } });
  snap.segments.push({ id: 'seg', speakerId: 'sp', start: 100, text: '2015 kamen 890.000 Menschen.' });
  snap.claims = [
    { id: 'far', aspectId: 'aFar', start: 400, verdict: 'true' },
    { id: 'near', aspectId: 'aNear', start: 130, verdict: 'true' },
  ];
  api.addUserClaim('s', 'seg');
  const claim = ops.find(o => o.type === 'add_claim').claim;
  assert.equal(claim.aspectId, 'aNear');
  assert.equal(claim.byUser, true);
  assert.equal(claim.type, 'statistic');
  assert.equal(ops.some(o => o.type === 'add_topic'), false);
});

test('a running re-check keeps the previous finding and sources visible', () => {
  const { api, snap } = pipeline({ claude: { checkClaim: () => new Promise(() => {}) } });
  const src = [{ title: 'Quelle', url: 'https://quelle.test' }];
  Object.assign(snap.claims[0], { verdict: 'false', confidence: .9, finding: 'Stimmt nicht', reasoning: 'Belegt\n\n⚠ Die erneute Prüfung ist fehlgeschlagen (x).', sources: src, checkedAt: '2026-01-02' });
  api.enqueueCheck('s', 'c');
  const c = snap.claims[0];
  assert.equal(c.verdict, 'pending');
  assert.equal(c.finding, 'Stimmt nicht');
  assert.deepEqual(c.sources, src);
  assert.equal(c.reasoning, 'Belegt');
  api.cancelSession('s');
});

test('live research holds related claims across windows, flushes on subject change and respects the threshold', async () => {
  const batches = [];
  const { api, snap, emitLive } = pipeline({
    claude: {
      analyzeChunk: async (_s, segs) => ({ cost: [], analysis: { ...emptyAnalysis,
        claims: segs.map(seg => ({ aspect: 'a', segment_id: seg.id, text: seg.text,
          type: 'statistic', research_group: seg.text.includes('Salesforce') ? null : 'Snowflake · Quartalszahlen',
          checkworthiness: seg.text.includes('Marge') || seg.text.includes('Salesforce') ? .3 : .9 })) } }),
      checkClaims: async (s, ids) => {
        batches.push(ids.map(id => s.claims.find(c => c.id === id).text).join('|'));
        return { results: new Map(ids.map(id => [id, verdict.input])), cost: [] };
      },
    },
  });
  snap.session.mode = snap.session.source = 'live';
  snap.aspects.push({ id: 'a', topicId: 't' });
  async function emit(start, end, text) {
    emitLive([{ speaker: 0, start, end, text }]);
    await flush();
  }
  await emit(0, 25, 'Snowflake Umsatz');
  assert.equal(batches.length, 0);
  await emit(25, 30, 'Snowflake Cashflow');
  await emit(30, 36, 'Snowflake Marge');
  await emit(36, 50, 'Salesforce Agentforce');
  assert.deepEqual(batches, ['Snowflake Umsatz|Snowflake Cashflow']);
  assert.equal(snap.claims.find(c => c.text === 'Snowflake Marge').verdict, 'unchecked');
  api.cancelSession('s');
});

test('one researched batch assigns out-of-order results by ID and preserves completed verdicts in partial responses', async () => {
  const s = snapshot();
  s.claims.push({ ...s.claims[0], id: 'd', text: 'Cashflow' });
  let results = [{ ...verdict.input, claimId: 'd', verdict: 'false' }, { ...verdict.input, claimId: 'c' }];
  const api = claude(async () => response([{ ...verdict, input: { results } }], 1));
  assert.equal((await api.checkClaims(s, ['c', 'd'])).results.get('d').verdict, 'false');
  results = results.slice(1);
  assert.deepEqual(Array.from((await api.checkClaims(s, ['c', 'd'])).results.keys()), ['c']);
});

test('topic check researches open claims across aspects once and excludes completed, unselected and unrelated claims', async () => {
  const calls = [];
  const { api, snap } = pipeline({ claude: {
    checkClaims: async (_s, ids) => {
      calls.push(Array.from(ids));
      return { results: new Map(ids.map(id => [id, verdict.input])), cost: [] };
    },
  } });
  snap.aspects = [{ id: 'a', topicId: 't' }, { id: 'b', topicId: 't' }, { id: 'z', topicId: 'other' }];
  const base = { ...snap.claims[0], aspectId: 'a' };
  snap.claims = [base, { ...base, id: 'd', aspectId: 'b' }, { ...base, id: 'done', verdict: 'true' },
    { ...base, id: 'hidden' }, { ...base, id: 'outside', aspectId: 'z' }];
  const selected = new Set(['c', 'd', 'done', 'outside']);
  assert.equal(api.enqueueTopic('s', 't', selected), 2);
  assert.equal(api.enqueueTopic('s', 't', selected), 0);
  await flush();
  assert.deepEqual(calls, [['c', 'd']]);
  assert.equal(snap.claims.find(c => c.id === 'hidden').verdict, 'unchecked');
  assert.equal(snap.claims.find(c => c.id === 'outside').verdict, 'unchecked');
});

const ergoClaims = require('./fixtures/amazon-ergo.json');
const groupName = 'Amazon Ergo · Veröffentlichung und Benchmarks';
const group = { ownerId: 'a_nfvegicb', researchGroup: groupName };
const all = { mode: 'all', speakerId: null };
function ergoEpisode(s) {
  s.topics = [{ id: 'ai', title: 'Nvidia & KI-Chip-Exporte', summary: 'Über Chips und offene Modelle.' }];
  s.aspects = [{ id: group.ownerId, topicId: 'ai' }, { id: 'other-aspect', topicId: 'ai' }];
  s.claims = ergoClaims.map((c, i) => ({ ...c, position: i, speakerId: 'host', sources: [], finding: '', reasoning: '' }));
  s.claims.push({ ...s.claims[3], aspectId: 'other-aspect', id: 'same-name', start: 1300, verdict: 'unchecked' });
}

test('the seven Amazon Ergo claims share one card through filtering, playback and rewind', () => {
  const s = snapshot();
  ergoEpisode(s);
  const first = s.claims.find(c => c.id === 'c_owclkaav');
  first.segmentId = 'opening';
  s.segments = [{ id: 'opening', text: first.quote }];
  const end = 7565;
  s.contexts = [
    { ...group, at: 7460, centralClaimId: first.id, text: 'Vorstellung des Modells', current: true },
    { ...group, at: end, centralClaimId: null, text: 'Diskussion der Benchmarks', current: true },
  ];
  const card = (t, filter = all, essential = false) => tree.tickerAt(s, filter, essential, 'time', t).current;
  assert.equal(card(end).title, groupName);
  assert.deepEqual(Array.from(card(end).members, c => c.id).sort(), ergoClaims.filter(c => c.researchGroup).map(c => c.id).sort());
  assert.equal(card(end).members.filter(tree.isOpenClaim).length, 3);
  assert.equal(card(end).central, undefined);
  assert.equal(card(end).context, 'Diskussion der Benchmarks');
  assert.equal(card(7473).context, 'Vorstellung des Modells');
  assert.equal(card(7473).central, first);
  assert.equal(card(7473).members.length, 2);
  assert.equal(card(7448).central, undefined);
  assert.equal(card(7448).context, '');
  assert.equal(card(1370).title, s.topics[0].title);
  assert.equal(card(1200), undefined);
  assert.deepEqual(Array.from(card(end, { ...all, mode: 'problems' }).members, c => c.id), ['c_ms5x3v92']);
  assert.equal(card(end, { ...all, mode: 'open' }).members.length, 3);
  assert.equal(card(end, { ...all, speakerId: 'guest' }), undefined);
  assert.equal(card(end, all, true), undefined);
  assert.equal(card(Infinity).members.length, 7);
  s.contexts.push({ ownerId: 'ai', researchGroup: null, at: end + 1, current: true, text: 'Anderes Thema im Gespräch', centralClaimId: null });
  assert.equal(card(Infinity).title, s.topics[0].title);
  assert.equal(card(end).title, groupName);
});

test('one click checks one Ergo claim; a group click takes only the remaining visible open IDs once', async () => {
  const single = deferred(), calls = [];
  const { api, snap } = pipeline({ claude: {
    checkClaim: (_s, id) => { calls.push([id]); return single.promise; },
    checkClaims: async (_s, ids) => {
      calls.push(Array.from(ids));
      return { results: new Map(ids.map(id => [id, verdict.input])), cost: [] };
    },
  } });
  ergoEpisode(snap);
  const preserved = snap.claims.filter(c => tree.hasResult(c)).map(c => [c.id, c.verdict]);
  api.enqueueCheck('s', 'c_k4j2jnd2');
  const requested = new Set(snap.claims.map(c => c.id));
  // Even an overbroad or stale client list cannot pull in a different subject or future claim.
  assert.equal(api.enqueueTopic('s', 'ai', requested, group, 7530), 0);
  assert.equal(api.enqueueTopic('s', 'ai', requested, group, 7565), 2);
  assert.equal(api.enqueueTopic('s', 'ai', requested, group, 7565), 0);
  assert.deepEqual(calls, [['c_k4j2jnd2'], ['c_m4zvnda9', 'c_531ipkan']]);
  single.resolve({ result: verdict.input, cost: [] });
  await flush();
  assert.ok(preserved.every(([id, v]) => snap.claims.find(c => c.id === id).verdict === v));
  assert.equal(snap.claims.find(c => c.id === 'same-name').verdict, 'unchecked');
});

test('analysis resolves new and existing claim references and changing context never starts research', async () => {
  const calls = [];
  let makeAnalysis;
  const { api, snap, emitLive } = pipeline({ claude: {
    analyzeChunk: async (s, segs) => ({ cost: [], analysis: { ...emptyAnalysis, ...makeAnalysis(s, segs[0]) } }),
    checkClaim: (...args) => { calls.push(args); throw Error('unexpected check'); },
    checkClaims: (...args) => { calls.push(args); throw Error('unexpected batch'); },
    researchContext: (...args) => { calls.push(args); throw Error('unexpected research'); },
  } });
  snap.session.mode = snap.session.source = 'live';
  snap.session.followTopicCheck = true;
  snap.topics[0].thesis = 'Frühere synthetische These';
  snap.topics[0].historicalReviews = [{ statement: 'Früher geprüfter Wortlaut', verdict: 'true' }];
  const context = (owner, name, ref, text = 'Gespräch über die Modellvorstellung.') =>
    ({ owner, research_group: name, central_claim: ref, context: text, current: true });
  async function emit(start, text, analysis) {
    makeAnalysis = analysis;
    emitLive([{ speaker: 0, start, end: start + 26, text }]);
    await flush();
  }
  await emit(0, 'Das Modell heißt Ergo.', (_s, seg) => ({
    new_topics: [{ ref: 'T1', title: 'KI', summary: '' }],
    new_aspects: [{ ref: 'A1', topic: 'T1', title: 'Modelle', summary: '' }],
    claims: [{ ref: 'C1', aspect: 'A1', research_group: groupName, segment_id: seg.id, text: 'Das Modell heißt Ergo.',
      quote: 'Modell heißt Ergo', type: 'scientific', checkworthiness: .2 }],
    conversation_contexts: [context('A1', groupName, 'C1')],
  }));
  const c = snap.claims.at(-1), topicId = snap.aspects.at(-1).topicId;
  assert.equal(snap.contexts.at(-1).centralClaimId, c.id);
  assert.equal(snap.contexts.at(-1).ownerId, c.aspectId);
  const updated = 'Die Moderation vergleicht die Modellnamen.';
  await emit(26, 'Weiter zum Namen.', () => ({ conversation_contexts: [context(c.aspectId, groupName, c.id, updated)] }));
  assert.equal(snap.contexts.at(-1).centralClaimId, c.id);
  assert.equal(snap.contexts.at(-1).text, updated);
  await emit(52, 'Anderes Thema.', () => ({ conversation_contexts: [context('t', null, c.id)] }));
  assert.equal(snap.contexts.at(-1).centralClaimId, null);
  await emit(78, 'Zurück zu KI.', () => ({ conversation_contexts: [context(topicId, null, c.id)] }));
  assert.equal(snap.contexts.at(-1).centralClaimId, c.id);
  await emit(104, 'Noch ein Modell.', () => ({ conversation_contexts: [context(c.aspectId, groupName, 'unknown')] }));
  assert.equal(snap.contexts.at(-1).centralClaimId, null);
  c.quote = 'Diese Behauptung steht nicht im Transkript.';
  await emit(130, 'Mehr dazu.', () => ({ conversation_contexts: [context(c.aspectId, groupName, c.id)] }));
  assert.equal(snap.contexts.at(-1).centralClaimId, null);
  api.cancelSession('s');
  api.recoverStale('s');
  assert.deepEqual(calls, []);
  assert.equal(c.verdict, 'unchecked');
  assert.equal(snap.topics[0].historicalReviews[0].statement, 'Früher geprüfter Wortlaut');
});

test('claim research receives its original, nearby transcript and neutral group and topic context', async () => {
  const s = snapshot();
  ergoEpisode(s);
  const c = s.claims.find(c => c.id === 'c_k4j2jnd2');
  s.contexts = [{ ...group, at: 1, text: 'Preisvergleich', centralClaimId: null },
    { ownerId: 'ai', researchGroup: null, at: 1, text: 'Offene Modelle', centralClaimId: null }];
  s.segments = [{ start: c.start, text: 'Das sind die geschätzten Preise.' }];
  const prompts = [];
  const api = claude(async body => { prompts.push(body.messages[0].content); return response([verdict], 1); });
  await api.checkClaim(s, c.id);
  const prompt = JSON.stringify(prompts[0]);
  for (const text of [c.quote, groupName, 'Preisvergleich', 'Offene Modelle', 'Neutraler Gesprächskontext', 'externen Quellen', s.segments[0].text]) {
    assert.ok(prompt.includes(text), text);
  }
});

test('context revisions and historical reviews survive SQLite migration, reload and a topic merge', () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'conversation-context-'));
  const open = () => load('lib/db.ts', dbMocks,
    { process: { cwd: () => dir } });
  let db = open();
  try {
    const d = db.db();
    d.exec("INSERT INTO sessions (id,title,source,created_at) VALUES ('s','Test','live','2026-12-09')");
    d.exec('ALTER TABLE sessions ADD COLUMN follow_topic_check INTEGER DEFAULT 1');
    d.exec('ALTER TABLE topics ADD COLUMN review TEXT');
    const review = { statement: 'Der damalige Wortlaut.', verdict: 'false', checkedAt: '2026-05-01', finding: 'Alter Befund', sources: [] };
    d.prepare('INSERT INTO topics(id,session_id,title,position,review) VALUES (?,?,?,?,?)').run('old','s','Früher',0,JSON.stringify(review));
    d.close();
    db = open();
    let snapshot = db.getSnapshot('s');
    assert.equal(snapshot.session.followTopicCheck, undefined);
    assert.deepEqual(JSON.parse(JSON.stringify(snapshot.topics[0].historicalReviews)), [review]);
    const ops = [
      { type: 'add_topic', topic: { id: 'new', title: 'KI', summary: 'Über Modelle', position: 1 } },
      { type: 'add_aspect', aspect: { id: group.ownerId, topicId: 'old', title: 'Modelle', summary: '', position: 0 } },
      ...[11,22].map(at => ({ type: 'conversation_context', context: { ...group, at, text: String(at), centralClaimId: null, current: true } })),
      { type: 'conversation_context', context: { ownerId: 'old', researchGroup: null, at: 25, text: 'Früherer Kontext', current: true, centralClaimId: null } },
      { type: 'session_meta', patch: { currentTopicId: 'old' } },
      { type: 'merge_topics', from: 'old', into: 'new' },
    ];
    for (const op of ops) {
      db.persistOp('s', op);
      snapshot = tree.applyOp(snapshot, op);
    }
    db.db().close();
    db = open();
    const stored = db.getSnapshot('s');
    assert.equal(stored.aspects[0].topicId, 'new');
    assert.equal(stored.session.currentTopicId, 'new');
    assert.equal(tree.contextAt(stored, { ownerId: 'new', researchGroup: null }).text, 'Früherer Kontext');
    assert.deepEqual(JSON.parse(JSON.stringify(stored.contexts)), JSON.parse(JSON.stringify(snapshot.contexts)));
    assert.equal(tree.contextAt(stored, group, 15).text, '11');
    assert.equal(tree.contextAt(stored, group).text, '22');
    assert.deepEqual(JSON.parse(JSON.stringify(stored.topics[0].historicalReviews)), [review]);
    assert.deepEqual(JSON.parse(JSON.stringify(snapshot.topics[0].historicalReviews)), [review]);
    db.deleteSession('s');
    assert.equal(db.db().prepare('SELECT count(*) n FROM historical_reviews').get().n, 0);
    assert.equal(db.db().prepare('SELECT count(*) n FROM conversation_contexts').get().n, 0);
  } finally {
    db.db().close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('automatic follow checks start shortly before the playhead reaches them, including siblings after rewind', async () => {
  const calls = [];
  const { api, snap } = pipeline({ claude: {
    checkClaim: async (_s, id) => { calls.push(id); return { result: verdict.input, cost: [] }; },
    checkClaims: () => { throw Error('A future sibling must not join'); },
  } });
  snap.session.mode = 'follow';
  ergoEpisode(snap);
  const claims = snap.claims.filter(c => c.aspectId === group.ownerId && c.researchGroup === groupName && c.verdict === 'unchecked');
  // Simulate a restart with persisted automatic checks and a player that has rewound.
  claims.forEach(c => { c.verdict = 'pending'; });
  api.setPlayhead('s', 7540);
  api.setPlayhead('s', 7300);
  api.recoverStale('s');
  // Mehr als zwei Minuten vor dem Player: noch keine Recherche
  assert.deepEqual(calls, []);
  for (const c of claims) {
    // Knapp zwei Minuten vorher wird schon vorab recherchiert, ein späterer Fakt derselben Gruppe noch nicht
    api.setPlayhead('s', c.start - 110);
    await flush();
    assert.equal(calls.at(-1), c.id);
    assert.equal(calls.length, claims.indexOf(c) + 1);
    api.setPlayhead('s', 7300);
  }
  assert.deepEqual(calls, claims.map(c => c.id));
});

test('legacy follow requests cannot start work; the individual endpoint enforces the playback boundary', async () => {
  const calls = [];
  const { api, snap } = pipeline({ claude: {
    checkClaim: async (s, id) => {
      calls.push({ id, visible: s.claims.map(c => c.id), context: s.contexts.map(c => c.text) });
      return { result: verdict.input, cost: [] };
    },
  } });
  ergoEpisode(snap);
  snap.contexts = [{ ...group, at: 7460, text: 'Einführung' }, { ...group, at: 7550, text: 'Spätere Erläuterung' }];
  const mocks = { '@/lib/tree': tree, '@/lib/db': { getSnapshot: () => snap, applyAndPublish: (_sid, op) => Object.assign(snap, tree.applyOp(snap, op)) }, '@/lib/pipeline': api, '@/lib/settings': { claudeReady: () => true } };
  const topicRoute = load('app/api/sessions/[id]/topics/[topicId]/check/route.ts', mocks, { Response });
  const claimRoute = load('app/api/sessions/[id]/claims/[claimId]/check/route.ts', mocks, { Response });
  const post = (route, params, body) => route.POST(new Request('https://app.test/', { method: 'POST', body: JSON.stringify(body) }),
    { params: Promise.resolve({ id: 's', ...params }) });
  assert.equal((await post(topicRoute, { topicId: 'ai' }, { follow: true })).status, 400);
  const target = { claimId: 'c_k4j2jnd2' };
  assert.equal((await post(claimRoute, target, { through: 7500 })).status, 400);
  assert.deepEqual(calls, []);
  const central = snap.claims.find(c => c.id === 'c_owclkaav');
  central.segmentId = 'opening';
  snap.segments.push({ id: 'opening', text: central.quote });
  assert.equal((await post(topicRoute, { topicId: 'ai' }, { centralClaimId: central.id, subject: group, through: 7460 })).status, 200);
  assert.equal(snap.contexts.at(-1).centralClaimId, central.id);
  assert.equal((await post(topicRoute, { topicId: 'ai' }, { centralClaimId: 'same-name', subject: group })).status, 400);
  assert.deepEqual(calls, []);
  assert.equal((await post(claimRoute, target, { openOnly: true, through: 7530 })).status, 200);
  await flush();
  assert.equal((await post(claimRoute, target, { openOnly: true, through: 7530 })).status, 200);
  assert.deepEqual(calls.map(c => c.id), [target.claimId]);
  assert.deepEqual(Array.from(calls[0].context), ['Einführung']);
  assert.ok(!calls[0].visible.includes('c_531ipkan'));
});

test('a correction during group research rechecks only the corrected ID and keeps its sibling result', async () => {
  const batch = deferred(), singles = [];
  const { api, snap } = pipeline({ claude: {
    checkClaims: () => batch.promise,
    checkClaim: async (s, id) => {
      singles.push([id, s.claims.find(c => c.id === id).text]);
      return { result: { ...verdict.input, finding: 'Korrigierter Befund' }, cost: [] };
    },
  } });
  ergoEpisode(snap);
  const ids = ['c_m4zvnda9', 'c_531ipkan'];
  assert.equal(api.enqueueTopic('s', 'ai', new Set(ids), group, 7600), 2);
  // A fresh persisted snapshot has a new object for the edited claim.
  snap.claims = snap.claims.map(c => c.id === ids[0] ? { ...c, text: 'Präzisierter Wortlaut' } : c);
  batch.resolve({ results: new Map(ids.map(id => [id, verdict.input])), cost: [] });
  await flush();
  assert.deepEqual(singles, [[ids[0], 'Präzisierter Wortlaut']]);
  assert.equal(snap.claims.find(c => c.id === ids[1]).finding, verdict.input.finding);
  assert.equal(snap.claims.find(c => c.id === ids[0]).finding, 'Korrigierter Befund');
});

test('conversation topics use one representation in detail and ticker with exact membership', () => {
  const s = snapshot();
  ergoEpisode(s);
  s.contexts = [{ ...group, at: 7460, text: 'Ergo im Vergleich', centralClaimId: null, current: true }];
  const topic = tree.conversationTopic(s, group, s.claims);
  const ticker = tree.tickerAt(s, all, false, 'time').current;
  assert.equal(topic.title, ticker.title);
  assert.equal(topic.context, ticker.context);
  assert.deepEqual(Array.from(topic.members,c => c.id).sort(), Array.from(ticker.members,c => c.id).sort());
  assert.equal(topic.members.length, 7);
  assert.equal(tree.subjectTopicId(s, topic), 'ai');
  assert.equal(tree.conversationTopic(s, { ownerId: 'missing', researchGroup: null }, s.claims), undefined);
});

test('the outline review runs after enough new talk, adds missing facts and keeps listening on failure', async () => {
  let fail = true;
  const reviewed = [];
  const empty = { ...emptyAnalysis, move_claims: [], merge_claims: [], group_contexts: [], weights: [], profile: null };
  const { api, snap, heartbeat } = pipeline({ claude: {
    reviewOutline: async (_s, segs) => {
      reviewed.push(Array.from(segs, x => x.id));
      if (fail) throw new Error('offline');
      return { cost: [], review: { ...empty, new_aspects: [{ ref: 'A1', topic: 't', title: 'Neu', summary: '' }],
        move_claims: [{ claim: 'c', aspect: 'A1', research_group: null }] } };
    },
  } });
  Object.assign(snap.session, { source: 'live', mode: 'live', analyzedUntil: 300 });
  snap.claims[0].aspectId = 'a';
  snap.aspects.push({ id: 'a', topicId: 't', title: 'Alt' });
  snap.segments.push({ id: 'old', speakerId: 's_sp0', start: 0, end: 300, text: 'Detail' });
  const runner = heartbeat();
  runner.backlog = [];
  api.setPlayhead('s', 0);
  await flush();
  assert.equal(snap.session.status, 'running');
  assert.ok(runner.reviewRetryAt > Date.now());
  fail = false;
  runner.reviewRetryAt = 0;
  api.setPlayhead('s', 0);
  await flush();
  assert.deepEqual(reviewed, [['old'], ['old']]);
  assert.equal(snap.session.reviewedUntil, 300);
  assert.equal(snap.aspects.length, 1);
  assert.equal(snap.claims[0].aspectId, snap.aspects[0].id);
  assert.equal(runner.ended, false);
  api.cancelSession('s');
});

test('side details are recorded but never checked automatically', async () => {
  const claimOf = (ref, aside, segment_id) => ({ ref, aspect: 'a', research_group: null, segment_id, text: ref, quote: ref, type: 'statistic', checkworthiness: .95, aside });
  const checked = [];
  const { api, snap } = pipeline({ claude: {
    analyzeChunk: async (_s, segs) => ({ cost: [], analysis: { ...completeAnalysis, claims: segs.length ? [claimOf('Kern', false, segs[0].id), claimOf('Rand', true, segs[0].id)] : [] } }),
    checkClaim: async (_s, id) => { checked.push(id); return { cost: [], result: { verdict: 'true', confidence: 1, finding: '', reasoning: '', sources: [] } }; },
  } });
  snap.aspects.push({ id: 'a', topicId: 't', title: 'Thema' });
  await api.startEpisode('s');
  await flush();
  const byText = text => snap.claims.find(c => c.text === text);
  assert.equal(byText('Rand').verdict, 'unchecked');
  assert.equal(byText('Rand').aside, true);
  assert.deepEqual(checked, [byText('Kern').id]);
});

test('a manual request for more detail splits a section, keeps it and shows the new facts', async () => {
  const requests = [];
  const { api, snap } = pipeline({ claude: { reviewOutline: async (_s, segs, _signal, _weights, detail) => {
    requests.push({ ids: Array.from(segs, x => x.id), ...detail });
    return { cost: [], review: { ...emptyAnalysis, merge_claims: [], group_contexts: [], weights: [], profile: null,
      new_aspects: [{ ref: 'A1', topic: 't', title: 'Neu', summary: '' }], move_claims: [{ claim: 'c', aspect: 'A1', research_group: null }],
      claims: [{ ref: 'C1', aspect: 'A1', research_group: null, segment_id: 'near', text: 'Einzelheit', quote: 'Detail', type: 'statistic', checkworthiness: .1, aside: false }] } };
  } } });
  Object.assign(snap.session, { status: 'done', analyzedUntil: 1000 });
  snap.claims[0].aspectId = 'a';
  snap.aspects.push({ id: 'a', topicId: 't', title: 'Alt' });
  snap.segments.push({ id: 'near', speakerId: 's_sp0', start: 0, end: 30, text: 'Detail' }, { id: 'far', speakerId: 's_sp0', start: 900, end: 930, text: 'Anderes' });
  const result = await api.detailOutline('s', { aspectId: 'a' }, 'mehr Zahlen');
  assert.deepEqual(requests, [{ ids: ['near'], scope: 'Unterthema „Alt“ [a]', wish: 'mehr Zahlen', mode: 'finer' }]);
  assert.deepEqual({ ...result }, { topics: 0, aspects: 1, claims: 1, moved: 1, merged: 0 });
  requests.length = 0;
  await api.detailOutline('s', {}, '', undefined, 'tidy');
  // Zusammenführen geht einmal über die ganze Gliederung, ohne Transkript.
  assert.deepEqual(requests.map(r => [r.ids.length, r.mode, r.scope]), [[0, 'tidy', 'die ganze Folge']]);
  // Der Kontrollgang nimmt sich den noch nicht kontrollierten Teil vor und läuft wie der automatische.
  requests.length = 0;
  snap.session.reviewedUntil = 100;
  await api.detailOutline('s', {}, '', undefined, 'review');
  assert.deepEqual(requests.map(r => [r.ids, r.mode]), [[['far'], undefined]]);
  assert.equal(snap.session.reviewedUntil, 930);
  await assert.rejects(api.detailOutline('s', { aspectId: 'a' }, '', undefined, 'review'), /ganze Folge/);
  assert.ok(snap.aspects.some(a => a.id === 'a'));
  await assert.rejects(api.detailOutline('s', { aspectId: 'weg' }, ''), /nicht mehr/);
});

test('topic assessment is replaced per subject and goes stale on new facts or verdicts, not mid-check', () => {
  const claim = (id, verdict) => ({ id, verdict });
  const a = { ownerId: 'a1', researchGroup: 'Fed', thesis: 'T', kind: 'thesis', who: 'beide', thesisNote: '', support: 'open',
    supportNote: '', keyClaimIds: ['c1'], basis: { c1: 'true', c2: 'unchecked' }, through: 10, at: '' };
  let s = tree.applyOp({ assessments: [] }, { type: 'topic_assessment', assessment: a });
  s = tree.applyOp(s, { type: 'topic_assessment', assessment: { ...a, thesis: 'T2' } });
  assert.equal(s.assessments.length, 1);
  assert.equal(tree.assessmentOf(s, { ownerId: 'a1', researchGroup: 'Fed' }).thesis, 'T2');
  assert.equal(tree.assessmentStale(a, [claim('c1', 'true'), claim('c2', 'unchecked')]), false);
  assert.equal(tree.assessmentStale(a, [claim('c1', 'true'), claim('c2', 'pending')]), false);
  assert.equal(tree.assessmentStale(a, [claim('c1', 'true'), claim('c2', 'false')]), true);
  assert.equal(tree.assessmentStale(a, [claim('c1', 'true'), claim('c2', 'unchecked'), claim('c3', 'unchecked')]), true);
  assert.equal(tree.assessmentStale(undefined, []), true);
  assert.deepEqual(tree.assessedMembers([{ id: 'x', verdict: 'unchecked', aside: true }, { id: 'y', verdict: 'true', aside: true }, { id: 'z', verdict: 'not_checkable' }]).map(c => c.id), ['y']);
});

test('a follow episode interrupted by a server restart resumes when the player reports again', async () => {
  const { api, snap } = pipeline();
  snap.session.mode = 'follow';
  snap.session.status = 'error';
  snap.session.progress = 'Unterbrochen (Server wurde neu gestartet).';
  snap.claims.forEach(c => { c.reasoning = ''; });
  api.setPlayhead('s', 90);
  assert.ok(api.runnerOf('s'));
  await flush();
  assert.notEqual(snap.session.status, 'error');
  api.cancelSession('s');
});

test('both billing paths respect quality, complexity and the episode brake', async () => {
  for (const [quality, type, brake, expectedModel, effort] of [
    ['fast', 'statistic', false, 'sonnet', 'low'], ['fast', 'legal', false, 'sonnet', 'medium'],
    ['thorough', 'historical', false, 'opus', 'high'], ['thorough', 'quote', true, 'sonnet', 'low'],
  ]) {
    for (const useSubscription of [true, false]) {
      const requests = [];
      const api = claude(async body => { requests.push(body); return response([verdict], 1); }, undefined, {
        settings: { useSubscription, checkQuality: quality },
        cli: async opts => { requests.push(opts); return { structured: verdict.input, toolUses: ['WebSearch'], sourceUrls: ['https://quelle.test/tabelle'], cost: [] }; },
      });
      const s = snapshot();
      s.claims[0].type = type;
      await api.checkClaim(s, 'c', brake);
      assert.equal(requests.length, 1);
      const opts = requests[0];
      assert.ok(opts.model.includes(expectedModel));
      assert.equal(useSubscription ? opts.effort : opts.output_config.effort, effort);
      if (useSubscription) assert.ok(opts.maxTurns <= 9);
    }
  }
});

test('API verdicts need an observed source with a passage, a finding and an explanation', async () => {
  for (const change of [
    { sources: [] }, { sources: [{ ...verdict.input.sources[0], url: 'https://other.test/invented' }] },
    { sources: [{ ...verdict.input.sources[0], snippet: '' }] }, { finding: ' ' }, { reasoning: '' },
  ]) {
    const api = claude(async () => response([{ ...verdict, input: { ...verdict.input, ...change } }], 1));
    await assert.rejects(api.checkClaim(snapshot(), 'c'), e => /Befund/.test(e.message) && e.cost.length === 1);
  }
  const api = claude(async () => response([{ ...verdict, input: { ...verdict.input, verdict: 'unsupported', sources: [] } }], 1));
  assert.equal((await api.checkClaim(snapshot(), 'c')).result.verdict, 'unsupported');
});

test('reopening a shared source can finish a new check without a paid web search', async () => {
  const s = snapshot();
  Object.assign(s.claims[0], { aspectId: 'a', researchGroup: 'Umsatz' });
  s.claims.push({ ...s.claims[0], id: 'previous', sources: verdict.input.sources });
  const api = claude(async body => {
    assert.ok(body.tools.some(t => t.name === 'web_fetch' && t.max_uses === 1));
    return response([{ type: 'web_fetch_tool_result', content: { type: 'web_fetch_result', url: verdict.input.sources[0].url } }, verdict]);
  });
  const check = await api.checkClaim(s, 'c');
  assert.equal(check.result.verdict, 'true');
  assert.equal(check.cost[0].searchUsd, 0);
});

test('API search budget is shared across continuations and final submission', async () => {
  const limits = [];
  const api = claude(async body => {
    limits.push(body.tools.find(t => t.name === 'web_search')?.max_uses ?? 0);
    if (limits.length < 3) return response([], limits.length === 1 ? 2 : 1, limits.length === 1 ? 'pause_turn' : 'end_turn');
    return response([verdict]);
  });
  const r = await api.checkClaim(snapshot(), 'c');
  assert.deepEqual(limits, [3, 3, 0]);
  assert.equal(r.result.verdict, 'true');
});

test('the next episode runner resumes a complete saved transcript without Deepgram or a download', async () => {
  let saved, transcriptions = 0, downloads = 0;
  const overrides = {
    db: { savedTranscript: () => saved, saveTranscript: (_id, segments) => { saved = segments; } },
    episodefile: { downloadEpisode: async () => { downloads++; throw new Error('offline'); } },
    deepgram: { transcribeUrl: async () => {
      transcriptions++;
      return { duration: 480, segments: [0, 240].map(start => ({ speaker: 0, start, end: start + 240, text: String(start) })) };
    } },
  };
  const first = pipeline(overrides);
  first.snap.session.mode = 'follow';
  await first.api.startEpisode('s');
  assert.equal(first.snap.segments.length, 0);
  assert.equal(saved.length, 2);
  first.api.cancelSession('s');
  const second = pipeline(overrides);
  second.snap.session.analyzedUntil = 240;
  await second.api.startEpisode('s', true);
  await flush();
  assert.equal(transcriptions, 1);
  assert.equal(downloads, 1);
  assert.deepEqual(second.snap.segments.map(s => s.start), [240]);
  assert.equal(second.usage.filter(r => r.service === 'Deepgram').length, 0);
});

test('long outline windows keep recent facts, older matches and every topic; final review has all facts', async () => {
  const s = snapshot();
  s.aspects = [{ id: 'a', topicId: 't', title: 'Technik' }];
  s.claims = Array.from({ length: 100 }, (_, i) => ({ id: 'c_' + i, start: i, aspectId: 'a', text: i === 1 ? 'Historische Raumsonde Galileo' : 'Notiz ' + i }));
  const prompts = [];
  const api = claude(undefined, undefined, { settings: { useSubscription: true },
    cli: async opts => { prompts.push(opts.prompt); return { structured: completeAnalysis, cost: [] }; } });
  await api.analyzeChunk(s, [{ id: 'seg', speakerId: 'sp', start: 101, text: 'Zurück zur Raumsonde Galileo' }], [], false);
  await api.analyzeChunk(s, [], [], true);
  assert.match(prompts[0], /Thema t: Test/);
  assert.match(prompts[0], /\[c_1\]/);
  assert.match(prompts[0], /\[c_99\]/);
  assert.doesNotMatch(prompts[0], /\[c_50\]/);
  assert.match(prompts[1], /\[c_50\]/);
});

test('subscription results must cite a source returned by the web tools', async () => {
  const api = claude(undefined, undefined, { settings: { useSubscription: true },
    cli: async () => ({ toolUses: ['WebSearch'], sourceUrls: ['https://other.test/'], structured: verdict.input, cost: [] }) });
  await assert.rejects(api.checkClaim(snapshot(), 'c'), /verwendbare Quelle/);
});

test('the first topic assessment ignores running checks, later ones wait, failed input is not retried', async () => {
  let calls = 0, now = 1_000_000;
  const timers = [];
  const { api, snap } = pipeline({ claude: { assessTopic: async () => { calls++; throw Error('offline'); } },
    globals: { Date: class extends Date { static now() { return now; } },
      setTimeout: fn => { timers.push(fn); return fn; }, clearTimeout() {} } });
  snap.aspects = [{ id: 'a', title: 'Thema', topicId: 't' }];
  Object.assign(snap.claims[0], { aspectId: 'a', researchGroup: 'Strang', verdict: 'pending' });
  snap.claims.push({ ...snap.claims[0], id: 'd', verdict: 'unchecked' });
  const tick = async () => {
    api.scheduleAssessments('s', 0);
    timers.shift()();
    await flush();
  };
  const members = () => Object.fromEntries(snap.claims.filter(c => c.aspectId === 'a').map(c => [c.id, 'unchecked']));
  // Mit vorhandener Einordnung wird nicht mitten in einer Prüfung neu geschrieben.
  snap.assessments = [{ ownerId: 'a', researchGroup: 'Strang', basis: { ...members(), alt: 'unchecked' } }];
  await tick();
  assert.equal(calls, 0);
  // Ohne Einordnung wartet die erste These nicht auf die Prüfung.
  snap.assessments = [];
  await tick();
  assert.equal(calls, 1);
  now += 360_000;
  await tick();
  assert.equal(calls, 1);
  assert.equal(timers.length, 0);
  // A manual retry is possible even with the same basis.
  await assert.rejects(api.assessSubject('s', { ownerId: 'a', researchGroup: 'Strang' }), /offline/);
  assert.equal(calls, 2);
  api.cancelSession('s');
});

test('subscription stream collects URLs only from successful WebSearch and WebFetch tool results', async () => {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), exitCode: 0 });
  let args;
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(/const SCHEMA = `([\s\S]*?)`;/.exec(fs.readFileSync(path.join(__dirname, '../lib/db.ts'), 'utf8'))[1]);
  db.exec(analytics.ANALYTICS_SCHEMA);
  const subscription = load('lib/subscription-activity.ts', { './db': { db: () => db }, './subscription-limit': limits });
  const cli = load('lib/claude-cli.ts', {
    './context-discovery': discovery,
    './subscription-activity': subscription, './subscription-limit': limits,
    'node:child_process': { spawn: (_bin, argv) => { args = argv; return child; } },
    'node:fs': { existsSync: () => false, mkdirSync() {} },
    './calltrace': calltrace,
  }, { process: { env: {} } });
  const result = cli.runClaudeCli({ tools: ['WebSearch', 'WebFetch'], model: 'test', system: '', prompt: '', maxTurns: 7 });
  const send = ev => child.stdout.write(JSON.stringify(ev) + '\n');
  const resetsAt = Math.ceil(Date.now() / 1000) + 3600;
  assert.equal(subscription.subscriptionActivity().active.length, 1);
  send({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: {
    five_hour: { utilization: 0.94, status: 'allowed_warning', resetsAt },
    seven_day: { utilization: 0.81, status: 'allowed', resetsAt: resetsAt + 86400 },
  } } });
  send({ type: 'rate_limit_event', rate_limit_info: { rateLimitType: 'five_hour', status: 'rejected', resetsAt } });
  send({ type: 'assistant', message: { usage: { input_tokens: 5000, cache_read_input_tokens: 80000 }, content: [
    { type: 'tool_use', id: 'a', name: 'WebSearch' },
    { type: 'tool_use', id: 'b', name: 'WebFetch', input: { url: 'https://quelle.test/abruf' } },
    { type: 'tool_use', id: 'c', name: 'WebFetch', input: { url: 'https://quelle.test/fehler' } },
  ] } });
  send({ type: 'user', message: { content: [
    { type: 'tool_result', tool_use_id: 'a', content: [
      { type: 'text', text: '[Treffer](https://quelle.test/suche)' },
      { type: 'text', text: JSON.stringify([{ url: 'https://quelle.test/suche', snippet: 'Eindeutiger Beleg aus dem Suchtreffer.' }]) },
    ] },
    { type: 'tool_result', tool_use_id: 'b', content: [{ type: 'text', text: 'Beleg aus dem Seitenabruf.' }] },
    { type: 'tool_result', tool_use_id: 'c', is_error: true, content: 'Fehlertext' },
  ] } });
  send({ type: 'assistant', message: { usage: { input_tokens: 5000, cache_creation_input_tokens: 31000 } } });
  send({ type: 'assistant', parent_tool_use_id: 'b', message: { usage: { input_tokens: 110000 } } });
  send({ type: 'result', subtype: 'success', modelUsage: { test: { inputTokens: 10000, cacheReadInputTokens: 80000, cacheCreationInputTokens: 31000 } } });
  child.emit('close', 0);
  const run = await result;
  const activity = subscription.subscriptionActivity();
  assert.equal(activity.active.length, 0);
  assert.equal(activity.windows[0].utilization, 0.94);
  assert.equal(activity.windows[0].status, 'rejected');
  assert.equal(activity.windows[1].utilization, 0.81);
  assert.equal(subscription.subscriptionActivity(resetsAt * 1000).windows.length, 1);
  analytics.recordCall(db, { sessionId: 's', stage: 'Faktencheck', spends: run.cost });
  assert.equal(subscription.subscriptionActivity().byStage[0].tokens, 121000);
  db.close();
  assert.equal(args[args.indexOf('--max-turns') + 1], '7');
  assert.equal(run.cost[0].tokens, 121000);
  assert.equal(run.cost[0].request.observedMaxPromptTokens, 85000);
  assert.deepEqual(Array.from(run.sourceUrls), ['https://quelle.test/suche', 'https://quelle.test/abruf']);
  assert.deepEqual(Array.from(run.sourceTexts, entry => Array.from(entry)), [
    ['https://quelle.test/suche', 'Eindeutiger Beleg aus dem Suchtreffer.'],
    ['https://quelle.test/abruf', 'Beleg aus dem Seitenabruf.'],
  ]);
});

const liveAlignment = load('lib/live-alignment.ts', {});
const liveDeepgram = load('lib/deepgram.ts', { './settings': { getSettings: () => ({ deepgramKey: 'mock' }) } });

function liveDatabase(t) {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'live-ingest-'));
  let store;
  function reopen() {
    store?.db().close();
    store = load('lib/db.ts', dbMocks, { process: { cwd: () => dir } });
    return load('lib/live-ingest.ts', { './db': store, './deepgram': liveDeepgram, './live-alignment': liveAlignment, './tree': tree });
  }
  let ingest = reopen();
  t.after(() => { store.db().close(); fs.rmSync(dir, { recursive: true, force: true }); });
  store.db().exec("INSERT INTO sessions (id,title,source,mode,created_at) VALUES ('s','Test','live','live','2026-12-09')");
  return {
    snapshot: () => store.getSnapshot('s'),
    persist: (op) => store.persistOp('s', op),
    reopen: () => { ingest = reopen(); },
    batch: (run, seq, words, flush = true, duration) => ingest.saveLiveBatch('s', { run, seq, words, flush, duration }),
  };
}

const wordsAt = (text, start, speaker) => text.split(' ').map((word, i) => ({
  word, start: start + i * .3, end: start + i * .3 + .2, speaker,
}));
const passageA = 'Heute vergleichen wir die Zahlen der letzten drei Jahre.';
const passageB = 'Dann betrachten wir zum ersten Mal auch die saisonalen Effekte.';
const passageC = 'Im Archiv liegen weitere Berichte aus ganz unterschiedlichen Regionen.';
const passageD = 'Genau diese Unterschiede lassen sich mit der neuen Tabelle erklären.';

test('live POST falls back to the raw word for blank punctuation and accepts the next batch', async t => {
  const db = liveDatabase(t);
  const { POST } = load('app/api/sessions/[id]/live/route.ts', {
    '@/lib/db': { getSnapshot: db.snapshot },
    '@/lib/deepgram': liveDeepgram,
    '@/lib/live-relay': {},
    '@/lib/pipeline': {
      receiveLiveBatch: (_, { run, seq, words, flush }) => db.batch(run, seq, words, flush),
    },
  }, { Response });
  const run = crypto.randomUUID();
  const send = (seq, words) => POST(new Request('http://localhost/api/sessions/s/live', {
    method: 'POST', body: JSON.stringify({ action: 'batch', run, seq, words, flush: true }),
  }), { params: Promise.resolve({ id: 's' }) });
  const words = wordsAt('Ein ganzes Wort', 1600, 3);
  words[0].punctuated_word = '';
  words[1].punctuated_word = ' ';
  words[2].punctuated_word = 'Wort.';
  assert.equal((await send(0, words)).status, 200);
  const invalid = await send(1, [{ ...words[0], word: '' }]);
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /words\.0\.word/);
  assert.equal((await send(1, wordsAt('Weiter.', 1602, 3))).status, 200);
  assert.deepEqual(Array.from(db.snapshot().segments, x => x.text), ['Ein ganzes Wort.', 'Weiter.']);
});

test('live batches survive DB restart and lost acknowledgments, including the open statement and finish', t => {
  const db = liveDatabase(t);
  const a = wordsAt(passageA, 0, 0);
  const b = wordsAt(passageB, 4, 0);
  db.batch('one', 0, a, false);
  assert.equal(db.snapshot().segments.length, 0);
  db.reopen();
  db.batch('one', 0, a, false);
  db.batch('one', 1, b);
  db.batch('one', 2, [], true, 8);
  db.reopen();
  db.batch('one', 1, b);
  db.batch('one', 2, [], true, 8);
  const s = db.snapshot();
  assert.deepEqual(Array.from(s.segments, x => x.text), [passageA, passageB]);
  assert.equal(new Set(s.segments.map(x => x.speakerId)).size, 1);
  assert.ok(Math.abs(s.session.costUsd - 8 / 60 * .0078) < .000001);
});

test('the replayed tail appears once and independently confirmed names survive a new stream', t => {
  const db = liveDatabase(t);
  db.batch('old', 0, wordsAt(passageA, 60, 0));
  db.batch('old', 1, wordsAt(passageB, 64, 0));
  db.persist({ type: 'rename_speaker', id: 's_old_sp0', name: 'Lea' });
  db.batch('new', 0, wordsAt(passageA, 0, 5));
  db.reopen();
  db.batch('new', 0, wordsAt(passageA, 0, 5));
  db.batch('new', 1, wordsAt(passageB, 4, 5));
  db.batch('new', 2, wordsAt(passageC, 8, 5));
  const s = db.snapshot();
  assert.deepEqual(Array.from(s.segments, x => [x.text, x.start, x.speakerId]), [
    [passageA, 60, 's_old_sp0'], [passageB, 64, 's_old_sp0'], [passageC, 68, 's_old_sp0'],
  ]);
  assert.equal(s.speakers[0].name, 'Lea');
});

test('repeated anchors and conflicting speaker evidence stay unresolved', t => {
  const repeated = liveDatabase(t);
  for (const start of [0, 20]) {
    repeated.batch('old', start ? 2 : 0, wordsAt(passageA, start, 0));
    repeated.batch('old', start ? 3 : 1, wordsAt(passageB, start + 4, 0));
  }
  repeated.batch('new', 0, wordsAt(passageA, 0, 0));
  repeated.batch('new', 1, wordsAt(passageB, 4, 0));
  repeated.batch('new', 2, [], true, 8);
  assert.equal(repeated.snapshot().segments.length, 6);
  assert.equal(repeated.snapshot().speakers.length, 2);

  const conflict = liveDatabase(t);
  conflict.batch('old', 0, wordsAt(passageA, 60, 0));
  conflict.batch('old', 1, wordsAt(passageB, 64, 1));
  conflict.batch('new', 0, wordsAt(passageA, 0, 0));
  conflict.batch('new', 1, wordsAt(passageB, 4, 0));
  conflict.batch('new', 2, wordsAt(passageC, 8, 0));
  assert.deepEqual(Array.from(conflict.snapshot().segments, x => x.speakerId), ['s_old_sp0', 's_old_sp1', 's_new_sp0']);
});

test('a clearer replay corrects only supported early sentences and preserves manual assignments', t => {
  const db = liveDatabase(t);
  const early = [passageA, passageB, passageC, passageD];
  const old = early.flatMap((text, i) => wordsAt(text, i * 3, 0));
  db.batch('old', 0, old);
  db.batch('old', 1, wordsAt('Hier beginnt eine neue Beobachtung über die Daten.', 15, 0));
  db.batch('old', 2, wordsAt('Auch in diesem Bericht steht eine andere Zahl.', 19, 0));
  db.batch('old', 3, wordsAt('Diesen Satz hat der Nutzer einer Stimme zugewiesen.', 23, 0));
  const locked = db.snapshot().segments.at(-1);
  db.persist({ type: 'add_speaker', speaker: { id: 'manual', label: 'Manuell', name: 'Kim', color: 2 } });
  db.persist({ type: 'set_segment_speaker', segmentId: locked.id, speakerId: 'manual' });

  const earlyReplay = early.flatMap((text, i) => wordsAt(text, i * 3, i % 2));
  db.batch('new', 0, earlyReplay);
  db.batch('new', 1, wordsAt('Hier beginnt eine neue Beobachtung über die Daten.', 15, 0));
  db.batch('new', 2, wordsAt('Auch in diesem Bericht steht eine andere Zahl.', 19, 0));
  db.batch('new', 3, wordsAt('Diesen Satz hat der Nutzer einer Stimme zugewiesen.', 23, 2));
  db.batch('new', 4, [], true, 26);
  const s = db.snapshot();
  assert.deepEqual(Array.from(s.segments.slice(0, 4), x => x.text), early);
  assert.deepEqual(Array.from(s.segments.slice(0, 4), x => x.speakerId), ['s_old_sp0', 's_new_sp1', 's_old_sp0', 's_new_sp1']);
  assert.equal(s.segments.at(-1).id, locked.id);
  assert.equal(s.segments.at(-1).manualSpeakerId, 'manual');
  assert.equal(s.segments.at(-1).speakerId, 'manual');
});

test('the recorder keeps one Deepgram socket and retries final batches in order when the app returns', async () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/aufnahme.html'), 'utf8');
  const script = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g)).at(-1)[1];
  const elements = new Map();
  const status = [];
  const attempts = [];
  const sent = [];
  let tick, socket, recorder;
  let online = true;
  let rejectBatch = false;
  class Socket {
    static OPEN = 1;
    readyState = 1;
    constructor(_url, protocols) {
      assert.deepEqual(Array.from(protocols), ['bearer', 'temporary']);
      assert.equal(socket, undefined);
      socket = this;
      queueMicrotask(() => this.onopen());
    }
    send(data) { sent.push(data); }
    close() { this.onclose({ code: 1000 }); }
  }
  class Recorder {
    constructor() { recorder = this; }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.onstop?.();
    }
  }
  const track = { stop() {} };
  const display = { getAudioTracks: () => [track], getVideoTracks: () => [], getTracks: () => [track] };
  vm.runInNewContext(script, {
    URLSearchParams, AbortSignal,
    location: { origin: 'http://localhost', search: '?session=s' },
    document: { getElementById: (id) => {
      if (!elements.has(id)) elements.set(id, {});
      return elements.get(id);
    } },
    window: { addEventListener() {}, postMessage() {}, moveTo() {}, resizeTo() {} },
    screen: { availWidth: 1000, availHeight: 800 },
    navigator: { mediaDevices: { getDisplayMedia: async () => display } },
    setTimeout: (callback, ms) => { if (ms === 120) queueMicrotask(callback); },
    clearTimeout() {},
    setInterval: (callback) => { tick = callback; },
    BroadcastChannel: class { postMessage(data) { status.push(data); } },
    WebSocket: Socket, MediaRecorder: Recorder, MediaStream: class {},
    crypto: { randomUUID: () => 'recording' },
    fetch: async (_url, { body }) => {
      const request = JSON.parse(body);
      if (request.action === 'token') return { ok: true, json: async () => ({ token: 'temporary', url: 'wss://example.test' }) };
      if (request.action === 'batch') attempts.push(request);
      if (!online) throw new Error('server restarting');
      if (rejectBatch && request.action === 'batch') return { ok: false, status: 400, json: async () => ({ error: 'Ungültige Live-Nachricht.' }) };
      return { ok: true };
    },
  });
  await elements.get('start').onclick();
  online = false;
  const result = (words, final) => socket.onmessage({ data: JSON.stringify({
    type: 'Results', is_final: final, channel: { alternatives: [{ words }] },
  }) });
  result(wordsAt('Zwischenstand', 0, 0), false);
  result(wordsAt(passageA, 0, 0), true);
  await flush();
  result(wordsAt(passageB, 4, 0), true);
  const audio = { size: 1 };
  recorder.ondataavailable({ data: audio });
  await flush();
  assert.equal(status.at(-1).buffered, 2);
  assert.equal(status.at(-1).offline, true);
  assert.deepEqual(sent, [audio]);

  online = true;
  rejectBatch = true;
  tick();
  await flush();
  assert.equal(status.at(-1).buffered, 2);
  assert.equal(status.at(-1).offline, false);
  assert.equal(status.at(-1).error, 'Ungültige Live-Nachricht.');
  assert.match(elements.get('status').textContent, /Speichern fehlgeschlagen/);

  rejectBatch = false;
  tick();
  await flush();
  assert.deepEqual(attempts.slice(-2).map((batch) => [batch.run, batch.seq, batch.words[0].word]), [
    ['recording', 0, 'Heute'], ['recording', 1, 'Dann'],
  ]);
  assert.equal(status.at(-1).buffered, 0);
  assert.equal(status.at(-1).error, '');
  assert.equal(elements.get('error').hidden, true);
  assert.equal(status.at(-1).recording, true);
  elements.get('stop').onclick();
  assert.equal(sent.at(-1), '{"type":"CloseStream"}');
  socket.close();
  await flush();
  assert.equal(attempts.at(-1).seq, 2);
  assert.ok(attempts.at(-1).duration >= 0);
  assert.equal(status.at(-1).recording, false);
});

test('live discovery waits for speech and respects supplied context and saved outcomes', () => {
  const s = snapshot();
  s.session.source = 'live';
  s.segments = [{ start: 0, end: 50, text: 'Willkommen im Podcast. '.repeat(20) }];
  assert.match(discovery.discoveryNotes(s), /Willkommen im Podcast/);
  assert.equal(discovery.discoveryNotes({ ...s, segments: [{ ...s.segments[0], end: 20 }] }), null);
  assert.ok(discovery.discoveryNotes({ ...s, segments: [{ ...s.segments[0], end: 20 }] }, true));
  assert.equal(discovery.discoveryNotes({ ...s, segments: [{ start: 0, end: 200, text: '  ' }] }), null);
  for (const patch of [{ source: 'episode' }, { contextNotes: 'Ein Link' }, { contextDossier: 'Shownotes' },
    ...['running', 'done', 'needs_link', 'error'].map(contextStatus => ({ contextStatus }))]) {
    assert.equal(discovery.discoveryNotes({ ...s, session: { ...s.session, ...patch } }), null);
  }
});

test('episode discovery accepts a sourced result and never accepts ambiguous or malformed results as context', () => {
  assert.equal(discovery.parseDiscovery('{"status":"needs_link"}'), null);
  const good = { status: 'identified', title: 'Sendung: Folge', url: 'https://show.test/episode', dossier: '## Diese Folge\nDie Vorstellung passt.' };
  const parsed = discovery.parseDiscovery('```json\n' + JSON.stringify(good) + '\n```', [good.url]);
  assert.equal(discovery.parseDiscovery(JSON.stringify(good), ['https://other.test/episode']), null);
  assert.equal(discovery.parseDiscovery(JSON.stringify(good)), null);
  assert.equal(parsed.title, good.title);
  assert.match(parsed.dossier, /https:\/\/show.test\/episode/);
  for (const bad of [null, {}, { ...good, title: '' }, { ...good, dossier: '' }, { ...good, url: 'javascript:alert(1)' }]) {
    assert.throws(() => discovery.parseDiscovery(JSON.stringify(bad)));
  }
});

for (const identified of [true, false]) {
  test(`live transcript triggers one automatic research and saves ${identified ? 'identified episode' : 'link request'}`, async () => {
    const research = deferred();
    const calls = [];
    const { api, snap, emitLive, ops } = pipeline({ claude: {
      researchContext: (...args) => { calls.push(args); return research.promise; },
    } });
    snap.session.source = snap.session.mode = 'live';
    emitLive([{ speaker: 0, start: 0, end: 50, text: 'Willkommen im Podcast. '.repeat(20) }]);
    await flush();
    assert.equal(calls.length, 1);
    assert.equal(calls[0][3], true);
    assert.equal(snap.session.contextStatus, 'running');
    assert.ok(!snap.session.contextNotes);
    research.resolve({ dossier: '', cost: [], discovery: identified ? { title: 'Sendung: Folge 42', dossier: 'Belegte Shownotes' } : null });
    await flush();
    assert.equal(snap.session.contextStatus, identified ? 'done' : 'needs_link');
    if (identified) {
      assert.equal(snap.session.title, 'Sendung: Folge 42');
      assert.equal(snap.session.contextDossier, 'Belegte Shownotes');
    } else assert.ok(!snap.session.contextDossier);
    assert.ok(ops.some(op => op.type === 'session_meta' && op.patch.contextStatus === (identified ? 'done' : 'needs_link')));
    emitLive([{ speaker: 0, start: 50, end: 80, text: 'Jetzt geht das Gespräch weiter. '.repeat(12) }]);
    await flush();
    assert.equal(calls.length, 1);
    api.cancelSession('s');
  });
}

test('automatic research cannot overwrite context added while research was running', async () => {
  const research = deferred();
  const { api, snap } = pipeline({ claude: { researchContext: () => research.promise } });
  api.startResearch('s', 'Automatisch gehörte Hinweise', true);
  snap.session.contextNotes = 'Mein korrigierter Link';
  research.resolve({ cost: [], discovery: { title: 'Falsche Folge', dossier: 'Veraltetes Ergebnis' } });
  await flush();
  assert.equal(snap.session.contextNotes, 'Mein korrigierter Link');
  assert.notEqual(snap.session.title, 'Falsche Folge');
  assert.ok(!snap.session.contextDossier);
  assert.equal(snap.session.contextStatus, '');
});

test('automatic subscription research retains usage when its answer is malformed', async () => {
  const cost = [{ model: 'Claude (Abo)', tokens: 25 }];
  const api = claude(async () => { throw Error('API must not run'); }, undefined, {
    settings: { useSubscriptionAux: true },
    cli: async () => ({ text: 'Keine gültige Antwort', cost }),
  });
  await assert.rejects(api.researchContext(snapshot(), 'Transkript', undefined, true), e => e.cost === cost);
});

test('link supplied after ambiguous discovery can be researched through the context endpoint', async () => {
  const { api, snap } = pipeline({ claude: { researchContext: async () => ({ dossier: 'Kontext mit Link recherchiert', cost: [] }) } });
  snap.session.source = 'live';
  snap.session.contextStatus = 'needs_link';
  const route = load('app/api/sessions/[id]/context/route.ts', {
    '@/lib/db': { getSnapshot: () => snap }, '@/lib/pipeline': api, '@/lib/settings': { claudeReady: () => true },
  }, { Response });
  const res = await route.POST(new Request('https://app.test/', { method: 'POST', body: JSON.stringify({ notes: 'https://show.test/episode', research: true }) }), { params: Promise.resolve({ id: 's' }) });
  await flush();
  assert.equal(res.status, 200);
  assert.equal(snap.session.contextNotes, 'https://show.test/episode');
  assert.equal(snap.session.contextDossier, 'Kontext mit Link recherchiert');
  assert.equal(snap.session.contextStatus, 'done');
});

for (const viaCli of [false, true]) {
  test(`automatic research via ${viaCli ? 'subscription' : 'API'} requires an episode URL returned by a research tool`, async () => {
    const answer = { status: 'identified', title: 'Sendung: Folge 42', url: 'https://show.test/episode', dossier: '## Diese Folge\nDie genannten Personen und Themen stimmen überein.' };
    for (const consulted of [false, true]) {
      const api = claude(async () => response([
        ...(consulted ? [{ type: 'web_search_tool_result', content: [{ url: answer.url }] }] : []),
        { type: 'text', text: JSON.stringify(answer) },
      ], 0, 'end_turn'), undefined, {
        settings: { useSubscriptionAux: viaCli },
        cli: async () => ({ text: JSON.stringify(answer), sourceUrls: consulted ? [answer.url] : [], cost: [] }),
      });
      const result = await api.researchContext(snapshot(), 'Die Vorstellung aus dem Podcast', undefined, true);
      if (consulted) {
        assert.equal(result.discovery.title, answer.title);
        assert.match(result.discovery.dossier, /https:\/\/show.test\/episode/);
      } else assert.equal(result.discovery, null);
    }
  });
}

test('automatic research can be retried after an error without requiring user notes', async () => {
  const calls = [];
  const { api, snap } = pipeline({ claude: { researchContext: async (...args) => {
    calls.push(args);
    return { cost: [], discovery: null };
  } } });
  snap.session.source = snap.session.mode = 'live';
  snap.session.contextStatus = 'error';
  snap.claims = [];
  snap.segments = [{ start: 0, end: 50, text: 'Willkommen im Podcast. '.repeat(20) }];
  api.retrySession('s');
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][3], true);
  assert.equal(snap.session.contextStatus, 'needs_link');
  api.cancelSession('s');
});

test('live discovery also starts for transcripts split into many short segments', () => {
  const s = snapshot();
  s.session.source = 'live';
  s.segments = Array.from({ length: 100 }, (_, i) => ({ start: i * .5, end: (i + 1) * .5, text: 'Willkommen' }));
  assert.ok(discovery.discoveryNotes(s));
});

test('automatic research asks for the episode link when the CLI exhausts its turns', async () => {
  const pending = deferred();
  const { api, snap, ops } = pipeline({ claude: { researchContext: () => pending.promise } });
  snap.session.source = 'live';
  api.startResearch('s', 'Die gehörte Vorstellung', true);
  assert.equal(snap.session.contextStatus, 'running');
  pending.reject(Object.assign(new Error('Claude-Abo: error_max_turns'), { cost: [] }));
  await flush();
  assert.equal(snap.session.contextStatus, 'needs_link');
  assert.ok(!snap.session.contextDossier);
  assert.ok(!ops.some(op => op.type === 'session_meta' && op.patch.contextStatus === 'done'));
  assert.ok(!ops.some(op => op.type === 'session_meta' && op.error));
});

test('automatic research still reports service failures instead of claiming an ambiguous episode', async () => {
  const pending = deferred();
  const { api, snap, ops } = pipeline({ claude: { researchContext: () => pending.promise } });
  api.startResearch('s', 'Die gehörte Vorstellung', true);
  pending.reject(Object.assign(new Error('Claude-Abo: out of usage credits'), { cost: [] }));
  await flush();
  assert.equal(snap.session.contextStatus, 'error');
  assert.ok(ops.some(op => op.type === 'session_meta' && op.error?.includes('out of usage credits')));
});

test('tab title and intro supply a targeted search sooner without treating the tab as confirmed identity', () => {
  const s = snapshot();
  s.session.source = 'live';
  s.segments = [{ start: 0, end: 25, text: 'Willkommen im Vergecast. '.repeat(10) }];
  assert.equal(discovery.discoveryNotes(s), null);
  s.session.tabContext = discovery.formatTabContext({ title: 'The Vergecast: A quantum computing breakthrough?', site: 'youtube.com', url: 'https://www.youtube.com/watch?v=test' });
  const notes = discovery.discoveryNotes(s);
  assert.match(notes, /Tabtitel: The Vergecast/);
  assert.match(notes, /Webseite: youtube\.com/);
  assert.doesNotMatch(notes, /watch|v=test/);
  assert.match(notes, /Willkommen im Vergecast/);
  assert.match(notes, /unbestätigter Hinweis/i);
  assert.equal(discovery.discoveryNotes({ ...s, segments: [] }), null);
  assert.equal(discovery.formatTabContext({ title: 'Folge', url: 'javascript:alert(1)' }), 'Tabtitel: Folge');
  assert.equal(discovery.formatTabContext({ site: 'youtube.com' }), '');
});

test('tab context endpoint persists search hints, retries an unclear match once and preserves user notes', async () => {
  const snap = snapshot();
  snap.session.source = 'live';
  snap.session.contextStatus = 'needs_link';
  snap.segments = [{ start: 0, end: 25, text: 'Willkommen im Vergecast. '.repeat(10) }];
  const calls = [];
  const route = load('app/api/sessions/[id]/tab-context/route.ts', {
    '@/lib/db': { getSnapshot: () => snap, applyAndPublish: (_sid, op) => Object.assign(snap.session, op.patch) },
    '@/lib/context-discovery': discovery,
    '@/lib/pipeline': { startResearch: (...args) => calls.push(args) },
    '@/lib/settings': { claudeReady: () => true },
  }, { Response });
  const post = body => route.POST(new Request('https://app.test/', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ id: 's' }) });
  const tab = { title: 'The Vergecast: Quantum computing', site: 'youtube.com' };
  assert.equal((await post(tab)).status, 200);
  assert.match(snap.session.tabContext, /The Vergecast/);
  assert.ok(!snap.session.contextNotes);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][2], true);
  assert.match(calls[0][1], /The Vergecast/);
  assert.equal((await post(tab)).status, 200);
  assert.equal(calls.length, 1);
  await post({ title: 'Wechselnder Player-Titel' });
  assert.equal(calls.length, 1);
  snap.session.tabContext = '';
  snap.session.contextNotes = 'Mein eigener Link';
  snap.session.contextStatus = 'needs_link';
  await post({ title: 'Ein anderer Titel' });
  assert.equal(snap.session.contextNotes, 'Mein eigener Link');
  assert.equal(snap.session.tabContext, '');
  assert.equal(calls.length, 1);
  assert.equal((await post({ site: 'youtube.com' })).status, 400);
});

test('a tab hint arriving during research supplies one follow-up when the initial result is unclear', async () => {
  const first = deferred();
  const calls = [];
  const { api, snap } = pipeline({ claude: { researchContext: (_s, notes) => {
    calls.push(notes);
    return calls.length === 1 ? first.promise : Promise.resolve({ cost: [], discovery: { title: 'The Vergecast: Folge', dossier: 'Belegtes Ergebnis' } });
  } } });
  snap.session.source = 'live';
  snap.segments = [{ start: 0, end: 50, text: 'Willkommen im Vergecast. '.repeat(20) }];
  api.startResearch('s', 'Noch ohne Tabtitel', true);
  snap.session.tabContext = 'Tabtitel: The Vergecast: Folge';
  first.resolve({ cost: [], discovery: null });
  await flush();
  assert.equal(calls.length, 2);
  assert.match(calls[1], /Tabtitel: The Vergecast/);
  assert.equal(snap.session.title, 'The Vergecast: Folge');
  assert.equal(snap.session.contextStatus, 'done');
});

test('tab search hints survive persisted session snapshots without becoming user notes', () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'podcast-tab-context-'));
  const db = load('lib/db.ts', dbMocks, { process: { cwd: () => dir } });
  try {
    db.db().exec("INSERT INTO sessions (id,title,source,created_at) VALUES ('s','Test','live','2026-12-11')");
    db.persistOp('s', { type: 'session_meta', patch: { tabContext: 'Tabtitel: The Vergecast', contextNotes: 'Eigener Hinweis' } });
    const s = db.getSnapshot('s');
    assert.equal(s.session.tabContext, 'Tabtitel: The Vergecast');
    assert.equal(s.session.contextNotes, 'Eigener Hinweis');
    assert.equal(db.db().prepare('SELECT tab_context FROM sessions WHERE id = ?').get('s').tab_context, s.session.tabContext);
    db.persistOp('s', { type: 'session_meta', patch: { tabContext: 'Tabtitel: Podcast\nSeite: https://player.test/?token=sample' } });
    assert.equal(db.getSnapshot('s').session.tabContext, 'Tabtitel: Podcast');
  } finally {
    db.db().close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('automatic discovery ignores private URLs from legacy clients and page titles', () => {
  const url = 'https://player.test/private?token=sample#fragment';
  assert.equal(discovery.formatTabContext({ title: 'Folge 42 ' + url, site: 'player.test', url }),
    'Tabtitel: Folge 42\nWebseite: player.test');
  assert.equal(discovery.formatTabContext({ title: 'Folge 42', site: url }), 'Tabtitel: Folge 42');
  assert.equal(discovery.formatTabContext({ title: url }), '');
});

test('research reads the final JSON after search commentary and rejects conflicting answers', async () => {
  const answer = '{"status":"needs_link"}';
  const api = claude(async () => response([
    { type: 'text', text: 'Ich suche nach {"titel":"Folge 42"}.' },
    { type: 'web_search_tool_result', content: [] },
    { type: 'text', text: 'Keine eindeutige Folge gefunden.\n' + answer },
  ], 0, 'end_turn'));
  assert.equal((await api.researchContext(snapshot(), 'Intro', undefined, true)).discovery, null);
  assert.equal(discovery.parseDiscovery('Ich suche die Folge.\n```json\n' + answer + '\n```'), null);
  assert.throws(() => discovery.parseDiscovery(answer + '\n' + answer));
});

test('live analysis runs during discovery but waits for explicitly requested research', async () => {
  for (const automatic of [true, false]) {
    const research = deferred();
    const seen = [];
    const { api, snap, emitLive } = pipeline({ claude: {
      researchContext: () => research.promise,
      analyzeChunk: async s => {
        seen.push(s.session.contextDossier);
        return { analysis: emptyAnalysis, cost: [] };
      },
    } });
    snap.session.source = snap.session.mode = 'live';
    api.startResearch('s', 'Hinweis', automatic);
    try {
      emitLive([{ speaker: 0, start: 0, end: 30, text: 'Erster Abschnitt. '.repeat(24) }]);
      await flush();
      assert.equal(seen.length, automatic ? 1 : 0);
      research.resolve({ cost: [], dossier: 'Kontext', discovery: { title: 'Folge', dossier: 'Kontext' } });
      await flush();
      emitLive([{ speaker: 0, start: 30, end: 60, text: 'Zweiter Abschnitt. '.repeat(24) }]);
      await flush();
      assert.equal(seen.length, 2);
      assert.equal(seen.at(-1), 'Kontext');
    } finally {
      api.cancelSession('s');
    }
  }
});

test('mixed routing runs speaker assignment via Abo and fact checks via API concurrently', async () => {
  const calls = [];
  const routing = { version: 1, routes: {
    Sprecherzuordnung: { model: 'claude-opus-5-5', via: 'Abo', effort: 'medium' },
    Faktencheck: { model: 'claude-haiku-5-5', via: 'API', effort: 'low' },
  }};
  const api = claude(async req => {
    calls.push(['API', req.model, req.output_config.effort]);
    assert.equal(req.fallbacks, undefined);
    assert.equal(req.tools.find(t => t.name === 'web_search').max_uses, 5);
    return { ...response([verdict], 1), model: req.model };
  }, undefined, {
    settings: { routing, useSubscription: true, useSubscriptionAux: false, checkQuality: 'thorough' },
    cli: async req => {
      calls.push(['Abo', req.model, req.effort]);
      return { structured: { speaker_names: [], speaker_matches: [], segment_kinds: [] }, cost: [] };
    },
  });
  const [, checked] = await Promise.all([api.analyzeSpeakers(snapshot()), api.checkClaim(snapshot(), 'c')]);
  assert.deepEqual(calls.sort(), [['API', 'claude-haiku-5-5', 'low'], ['Abo', 'claude-opus-5-5', 'medium']].sort());
  assert.equal(checked.cost[0].plan.targets[0].via, 'API');
  assert.equal(checked.cost[0].plan.thorough, true);
});

test('invalid outline references trigger only the configured fallback before any result is applied', async () => {
  const routes = { Gliederung: { model: 'codex', via: 'Abo', effort: 'auto',
    fallback: { model: 'claude-sonnet-5-5', via: 'API' }, allowPaidFallback: true } };
  const api = claude(undefined, async req => {
    assert.equal(req.model, 'claude-sonnet-5-5');
    return { ...response([]), parsed_output: completeAnalysis };
  }, {
    settings: { routing: { version: 1, routes } },
    codex: async () => ({ analysis: { ...completeAnalysis, new_aspects: [{ ref: 'a', title: 'Topic', summary: '', topic: 'missing' }] },
      cost: [{ model: 'codex', tokens: 25 }] }),
  });
  const result = await api.analyzeChunk(snapshot(), [], [], false);
  assert.equal(result.analysis.new_aspects.length, 0);
  assert.equal(result.cost[0].tokens, 25);
  assert.equal(result.cost[1].attempt, 1);
});

test('explicit Abo selection does not inherit global paid fallback', async () => {
  const routes = { Faktencheck: { model: 'claude-sonnet-5-5', via: 'Abo', effort: 'auto' } };
  let apiCalls = 0;
  const api = claude(async () => { apiCalls++; }, undefined, {
    settings: { routing: { version: 1, routes }, subscriptionApiFallback: true },
    cli: async () => { throw Error('Abo-Limit'); },
  });
  await assert.rejects(api.checkClaim(snapshot(), 'c'), /Abo-Limit/);
  assert.equal(apiCalls, 0);
});

test('routing preserves defaults, caps Opus under throttle and never retries a cancelled job', async () => {
  const { resolveRoute, stageIds, executeRoute, routingSchema } = load('lib/model-router.ts', {}, { AbortSignal });
  const st = { useSubscription: true, useSubscriptionAux: false, checkQuality: 'thorough', anthropicKey: 'secret' };
  const expected = ['haiku', 'sonnet', 'haiku', 'haiku', 'sonnet', 'opus', 'sonnet', 'sonnet'];
  for (const [i, id] of stageIds.entries()) {
    const plan = resolveRoute(id, st);
    assert.equal(plan.targets[0].model, 'claude-' + expected[i] + '-5-5');
    assert.equal(plan.targets[0].via, id === 'Faktencheck' ? 'Abo' : 'API');
    assert.ok(!JSON.stringify(plan).includes('secret'));
  }
  const assignment = { via: 'Abo', model: 'claude-opus-5-5', effort: 'high',
    fallback: { via: 'API', model: 'claude-opus-5-5' } };
  const config = { version: 1, routes: { Faktencheck: assignment } };
  assert.equal(routingSchema.safeParse(config).success, false);
  assignment.allowPaidFallback = true;
  st.routing = routingSchema.parse(config);
  const plan = resolveRoute('Faktencheck', st, true);
  assert.equal(plan.effort, 'low');
  assert.ok(plan.targets.every(t => t.model === 'claude-sonnet-5-5'));
  const controller = new AbortController();
  let attempts = 0;
  await assert.rejects(executeRoute(plan, controller.signal, async () => {
    attempts++;
    controller.abort();
    throw Error('stopped');
  }), /stopped/);
  assert.equal(attempts, 1);
});

test('search budget only reduces the fact-check budget and is not accepted on editorial tasks', async () => {
  const { routingSchema } = load('lib/model-router.ts', {});
  const rule = { model: 'claude-sonnet-5-5', via: 'API', effort: 'auto', searches: 2 };
  assert.equal(routingSchema.safeParse({ version: 1, routes: { Übersicht: rule } }).success, false);
  for (const [searches, expected] of [[2, 2], [12, 3]]) {
    const routing = routingSchema.parse({ version: 1, routes: { Faktencheck: { ...rule, searches } } });
    const api = claude(async req => {
      assert.equal(req.tools.find(t => t.name === 'web_search').max_uses, expected);
      return response([verdict], 1);
    }, undefined, { settings: { routing } });
    await api.checkClaim(snapshot(), 'c');
  }
});

test('editorial providers isolate credentials, validate outputs and book malformed responses', async () => {
  const { z } = require('zod');
  const calls = [];
  let malformed = false;
  const provider = load('lib/providers.ts', { './prices': prices, './settings': { openaiKey: () => 'test-open' } }, {
    AbortSignal, process: { env: { OPENAI_API_KEY: 'test-open', GEMINI_API_KEY: 'test-google' } },
    fetch: async (url, opts) => {
      calls.push([url, opts.headers.Authorization, JSON.parse(opts.body).model]);
      return { ok: true, json: async () => ({ usage: { prompt_tokens: 80, completion_tokens: 10 },
        choices: [{ finish_reason: 'stop', message: { content: malformed ? '{}' : '{"ok":true}' } }] }) };
    },
  });
  const run = m => provider.structured(m, 'local:3b', z.object({ ok: z.boolean() }), 'schema', 'test', 30);
  assert.equal((await run('ollama')).cost[0].tokensUsd, 0);
  assert.equal((await run('gpt-6-luna')).analysis.ok, true);
  malformed = true;
  await assert.rejects(run('gemini-3.1-flash-lite'), e => e.cost[0].tokens === 90 && e.cost[0].tokensUsd > 0);
  assert.deepEqual(calls.map(c => c[1]), [undefined, 'Bearer test-open', 'Bearer test-google']);
  assert.ok(calls[0][0].startsWith('http://127.0.0.1:11434/'));
});

test('Decisions shadow output is isolated and an uncertain pair is not marked duplicate', async () => {
  let probability = 0.6;
  const d = new (require('node:sqlite').DatabaseSync)(':memory:');
  d.exec(/const SCHEMA = `([\s\S]*?)`;/.exec(fs.readFileSync(path.join(__dirname, '../lib/db.ts'), 'utf8'))[1]);
  const decisionsApi = load('lib/openai-decisions.ts', { './settings': { openaiKey: () => 'mock' } }, { AbortSignal, fetch: async () => ({ ok: true,
    json: async () => ({ answers: [{ type: 'predicate', name: 'duplicate', probability }], usage: { input_tokens: 100 } }) }) });
  const comparison = load('lib/compare-server.ts', { './db': { db: () => d }, './settings': {}, './providers': {}, './claude-cli': {}, './openai-decisions': decisionsApi }, { AbortSignal });
  assert.equal((await comparison.trial('sid', 'gpt-6-luna', 'a', 'b')).duplicate, false);
  probability = 0.98;
  assert.equal((await comparison.trial('', 'gpt-6-luna', 'a', 'a', undefined, true)).duplicate, true);
  assert.equal(d.prepare('SELECT count(*) n FROM comparisons WHERE expected IS NULL').get().n, 1);
  assert.equal(d.prepare('SELECT count(*) n FROM claims').get().n, 0);
  d.close();
});

// ---------------------------------------------------------------- Abo-Limit

function limited(overrides = {}) {
  let until = 0;
  const pause = () => until > Date.now() ? { until: until - 60_000, resumeAt: until } : null;
  const hit = () => { until = Date.now() + 3600_000; throw Object.assign(new Error('Claude-Abo pausiert bis 20:00 Uhr.'), { limitUntil: until }); };
  const ctx = pipeline({ ...overrides, claude: overrides.claude(hit), pause: { stagePause: pause, pauseActive: () => !!pause(), clearPause: () => { until = 0; } } });
  return { ...ctx, paused: () => !!pause() };
}

for (const mode of ['complete', 'follow', 'live']) {
  test(`a subscription limit in ${mode} mode waits once and continues without losing work`, async () => {
    let calls = 0, open = false;
    const { api, snap, emitLive } = limited({
      deepgram: { transcribeUrl: async () => ({ duration: 60, segments: [{ speaker: 0, start: 0, end: 60, text: 'Eins' }] }) },
      claude: hit => ({ analyzeChunk: async (_s, segs, _b, final) => {
        if (!open) { calls++; hit(); }
        return { analysis: emptyAnalysis, cost: [] };
      } }),
    });
    snap.session.mode = mode;
    snap.claims = [];
    if (mode === 'live') {
      snap.session.source = 'live';
      emitLive([{ speaker: 0, start: 0, end: 60, text: 'Eins' }]);
      api.stopLive('s');
    } else {
      await api.startEpisode('s');
      if (mode === 'follow') api.setPlayhead('s', 60);
    }
    await flush();
    assert.equal(snap.session.status, 'running');
    assert.match(snap.session.progress, /^Claude-Abo pausiert/);
    for (let i = 0; i < 3; i++) { if (mode === 'follow') api.setPlayhead('s', 60 + i); await flush(); }
    assert.equal(calls, 1);
    open = true;
    api.liftPause();
    api.retrySession('s', 60);
    await flush();
    await flush();
    assert.equal(snap.session.analyzedUntil, 60);
    assert.equal(snap.session.status, 'done');
    api.cancelSession('s');
  });
}

test('checks at the limit stay queued instead of failing and run again afterwards', async () => {
  let calls = 0, open = false;
  const { api, snap } = limited({ claude: hit => ({ checkClaim: async () => {
    calls++;
    if (!open) hit();
    return { result: verdict.input, cost: [] };
  } }) });
  snap.claims = [1, 2, 3, 4, 5].map(n => ({ ...snap.claims[0], id: 'c' + n }));
  for (const c of snap.claims) api.enqueueCheck('s', c.id);
  await flush();
  // Höchstens die drei schon gestarteten Aufträge scheitern, der Rest startet gar nicht erst.
  assert.ok(calls <= 3, String(calls));
  assert.ok(snap.claims.every(c => c.verdict === 'pending' && !/fehlgeschlagen/.test(c.reasoning)));
  assert.equal(api.getActivity().checks.length, 5);
  assert.ok(api.getActivity().pausedUntil > Date.now());
  const before = calls;
  open = true;
  api.liftPause();
  await flush();
  await flush();
  assert.equal(calls, before + 5);
  assert.ok(snap.claims.every(c => c.verdict === 'true'));
});

test('after a restart during the pause the episode and its checks continue without a click', async () => {
  let open = false;
  const { api, snap } = limited({ claude: () => ({
    analyzeChunk: async () => { assert.ok(open); return { analysis: emptyAnalysis, cost: [] }; },
    checkClaim: async () => { assert.ok(open); return { result: verdict.input, cost: [] }; },
  }) });
  open = true;
  Object.assign(snap.session, { status: 'running', progress: 'Claude-Abo pausiert bis 20:00 Uhr. Das Transkript läuft weiter, der Rest wird nachgeholt.', analyzedUntil: 0 });
  snap.claims[0].verdict = 'pending';
  api.resumePaused();
  await flush();
  await flush();
  assert.equal(snap.session.status, 'done');
  assert.equal(snap.claims[0].verdict, 'true');
});

test('foreign models lose only unusable claims, Claude keeps the usual tolerance', async () => {
  const claim = (quote, n) => ({ ref: 'c' + n, aspect: 'a1', research_group: null, segment_id: 'g', text: 'Aussage ' + n, quote, type: 'statistic', checkworthiness: .5, aside: false });
  const s = snapshot();
  s.aspects = [{ id: 'a1', topicId: 't', title: 'A', summary: '' }];
  s.segments = [{ id: 'g', speakerId: 'x', start: 0, end: 5, text: 'Der Umsatz stieg auf fünf Millionen.' }];
  const analysis = bad => ({ ...completeAnalysis, claims: [claim('Umsatz stieg', 1), claim('fünf Millionen', 2), claim('Der Umsatz', 3), ...Array.from({ length: bad }, (_, i) => claim('erfunden', 4 + i))] });
  const run = (model, bad) => claude(undefined, undefined, {
    settings: { routing: { version: 1, routes: { Gliederung: { model, via: 'Abo', effort: 'auto' } } } },
    codex: async () => ({ analysis: analysis(bad), cost: [] }), cli: async () => ({ structured: analysis(bad), cost: [] }),
  }).analyzeChunk(s, s.segments, [], false);
  assert.equal((await run('codex', 1)).analysis.claims.length, 3);
  await assert.rejects(run('codex', 3), /ungültige Verweise/);
  assert.equal((await run('claude-haiku-5-5', 3)).analysis.claims.length, 6);
});

// ---------------------------------------------------------------- Decisions API im Ablauf

const criticalResult = { verdict: 'false', confidence: .9, finding: 'Nein', reasoning: 'Beleg', sources: [{ title: 'Quelle', url: 'https://quelle.test/', snippet: 'Eine Belegstelle' }] };
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 1)); };

test('Zweitmeinung prüft genau einmal gründlicher nach und behält das Ergebnis bis dahin', async () => {
  const runs = [], visible = [];
  let ctx;
  ctx = pipeline({
    decisions: { doubtful: async () => true },
    claude: { checkClaim: async (s, id, _fast, _signal, extras) => {
      runs.push(!!extras.careful);
      visible.push(ctx.snap.claims[0].finding);
      return { result: { ...criticalResult, verdict: extras.careful ? 'partly' : 'false' }, cost: [] };
    } },
  });
  ctx.api.enqueueCheck('s', 'c');
  await settle();
  assert.deepEqual(runs, [false, true]);
  assert.equal(visible[1], 'Nein');
  assert.equal(ctx.snap.claims[0].verdict, 'partly');
});

test('Prüfung allein mit Auszügen läuft zur Kontrolle ein zweites Mal', async () => {
  const controls = [];
  const ctx = pipeline({
    decisions: { needsControl: () => true, recordControl: (_sid, id, before, after) => controls.push([id, before, after]) },
    claude: { checkClaim: async (_s, _id, _fast, _signal, extras) => ({ result: { ...criticalResult, verdict: extras.careful ? 'partly' : 'false' }, cost: [], excerptsOnly: !extras.careful }) },
  });
  ctx.api.enqueueCheck('s', 'c');
  await settle();
  assert.deepEqual(controls, [['c', 'false', 'partly']]);
});

test('Aussagen zum selben Sachverhalt teilen eine Recherche, geprüfte Partner geben ihre Quellen mit', async () => {
  const batches = [], linked = [];
  const partners = { a: ['b'], b: ['a'], d: ['a'] };
  const ctx = pipeline({
    decide: { partnersOf: (_sid, id) => partners[id] ?? [] },
    claude: {
      checkClaims: async (_s, ids) => { batches.push([...ids]); return { results: new Map(ids.map(id => [id, criticalResult])), cost: [] }; },
      checkClaim: async (_s, id, _fast, _signal, extras) => { linked.push([id, [...extras.linkedIds]]); return { result: criticalResult, cost: [] }; },
    },
  });
  const base = ctx.snap.claims[0];
  ctx.snap.session.status = 'running';
  ctx.snap.claims = ['a', 'b'].map((id, i) => ({ ...base, id, aspectId: 'x' + i, researchGroup: 'G' + i }));
  ctx.snap.session.throttle = 'on';
  ctx.api.undoThrottle('s');
  await settle();
  assert.deepEqual(batches.map(b => b.sort()), [['a', 'b']]);
  ctx.snap.claims.push({ ...base, id: 'd', aspectId: 'x0', verdict: 'unchecked' });
  ctx.api.enqueueCheck('s', 'd');
  await settle();
  assert.deepEqual(linked, [['d', ['a']]]);
});

test('eine präzisierte Aussage verliert ihren Wert der Prüfauswahl', async () => {
  const s = { claims: [{ id: 'c', text: 'alt', quote: 'q', checkworthiness: .8, checkScore: .2 }] };
  const next = tree.applyOp(s, { type: 'update_claim', claimId: 'c', text: 'neu', quote: 'q', checkworthiness: .9 });
  assert.equal(next.claims[0].checkScore, undefined);
});

test('genügende Auszüge werden zuerst ohne Webwerkzeuge geprüft, sonst regulär im Web', async () => {
  const calls = [];
  const text = 'Im Jahr 2025 wurden laut Tabelle genau 633 Fälle gezählt.';
  const answer = (verdictName, snippet) => ({ verdict: verdictName, confidence: .9, finding: 'Es waren 633.', reasoning: 'Die Tabelle nennt die Zahl.', sources: [{ title: 'Tabelle', url: 'https://quelle.test/tabelle', snippet }] });
  let insufficient = false;
  const api = claude(undefined, undefined, { settings: { useSubscription: true }, cli: async opts => {
    calls.push(opts.tools.length);
    const web = opts.tools.length > 0;
    return { structured: !web && insufficient ? answer('unsupported', text) : answer('true', text), cost: [], toolUses: web ? ['WebSearch'] : [],
      sourceUrls: web ? ['https://quelle.test/tabelle'] : [], sourceTexts: new Map(web ? [['https://quelle.test/tabelle', text]] : []) };
  } });
  const s = snapshot();
  s.session.id = 'abdeckung';
  s.claims = ['a', 'b', 'd'].map((id, i) => ({ ...s.claims[0], id, start: i * 10, aspectId: 'x', researchGroup: 'g', sources: [], checkedAt: null }));
  const asked = [];
  const covered = async cases => { asked.push(cases[0].excerpts.length); return true; };
  await api.checkClaim(s, 'a', false, undefined, { covered });
  assert.deepEqual([calls, asked], [[2], []], 'ohne Auszüge wird nicht gefragt');
  assert.equal((await api.checkClaim(s, 'b', false, undefined, { covered })).excerptsOnly, true);
  assert.deepEqual(calls, [2, 0]);
  insufficient = true;
  const result = await api.checkClaim(s, 'd', false, undefined, { covered });
  assert.deepEqual(calls, [2, 0, 0, 2]);
  assert.equal(result.excerptsOnly, false);
});

test('der Abbruchgrund schema_enforcement_failed ergibt eine klare Meldung', async () => {
  const api = claude(async () => response([verdict], 1, 'schema_enforcement_failed'));
  await assert.rejects(api.checkClaim(snapshot(), 'c'), e => !/undefined|Kein Prüfergebnis/.test(e.message) && e.cost.length === 1);
});

test('nur Haiku bekommt einen erzwungenen Werkzeugaufruf', async () => {
  for (const [model, type] of [['claude-haiku-5-5', 'tool'], ['claude-sonnet-5-5', 'auto']]) {
    let choice;
    const api = claude(async req => { choice = req.tool_choice.type; return response([analysisCall({ ...emptyAnalysis, claim_updates: [], conversation_contexts: [], segment_kinds: [], episode_summary: null, episode_title: null })]); }, undefined,
      { settings: { useSubscription: false, routing: { version: 1, routes: { Gliederung: { model, via: 'API', effort: 'auto' } } } } });
    await api.analyzeChunk(snapshot(), [], [], true).catch(() => {});
    assert.equal(choice, type);
  }
});

test('übersprungene Einordnung übernimmt den Stand und wird nach dem Ende einmal neu geschrieben', async () => {
  let now = 1_000_000, written = 0;
  const timers = [], asked = [];
  const draft = { thesis: 'Neu', points: [], kind: 'thesis', who: '', thesis_note: '', support: 'strong', support_note: '', key_claims: [] };
  const { api, snap } = pipeline({
    decisions: { needsAssessment: async (_sid, previous) => { asked.push(previous.thesis); return false; } },
    claude: { assessTopic: async () => { written++; return { draft, cost: [] }; } },
    globals: { Date: class extends Date { static now() { return now; } }, setTimeout: fn => { timers.push(fn); return fn; }, clearTimeout() {} } });
  snap.session.status = 'running';
  snap.aspects = [{ id: 'a', title: 'Thema', topicId: 't' }];
  Object.assign(snap.claims[0], { aspectId: 'a', researchGroup: 'Strang', verdict: 'true' });
  snap.claims.push({ ...snap.claims[0], id: 'd', start: 5 });
  snap.assessments = [{ ownerId: 'a', researchGroup: 'Strang', thesis: 'Alt', points: [], kind: 'thesis', who: '', thesisNote: '', support: 'strong', supportNote: '', keyClaimIds: [], basis: { c: 'true' }, through: 0, at: '2026-01-01' }];
  const tick = async () => { now += 200_000; for (const fn of timers.splice(0)) fn(); for (let i = 0; i < 8; i++) await flush(); };
  api.scheduleAssessments('s');
  await tick();
  assert.deepEqual([asked, written], [['Alt'], 0]);
  assert.equal(snap.assessments[0].carried, true);
  assert.deepEqual(Object.keys(snap.assessments[0].basis), ['c', 'd']);
  await tick();
  assert.equal(written, 0, 'solange der Strang läuft, bleibt es dabei');
  snap.session.status = 'done';
  api.scheduleAssessments('s');
  await tick();
  assert.equal(written, 1);
  assert.equal(snap.assessments[0].thesis, 'Neu');
  assert.ok(!snap.assessments[0].carried);
});
