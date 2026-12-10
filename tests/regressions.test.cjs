const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Load the real TypeScript with isolated dependencies; never touch local data or APIs.
function load(file, mocks, extra = {}) {
  const context = {
    exports: {}, Error, AbortController, URL, URLSearchParams, console,
    setTimeout, clearTimeout, setInterval: () => 1, clearInterval: () => {},
    require: (name) => Object.hasOwn(mocks, name) ? mocks[name] : require(name),
    ...extra,
  };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, context, { filename: file });
  return context.exports;
}
const tree = load('lib/tree.ts', {});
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
    '@anthropic-ai/sdk': SDK,
    '@anthropic-ai/sdk/helpers/beta/zod': { betaZodOutputFormat: () => ({}) },
    './settings': { getSettings: () => ({ anthropicKey: 'mock', checkQuality: 'fast', ...options.settings }), llmProviderFor: (s, purpose) => s?.[(purpose === 'aux' ? 'llmProviderAux' : 'llmProvider')] ?? (((purpose === 'aux' ? s?.useSubscriptionAux ?? s?.useSubscription : s?.useSubscription)) ? 'claude-cli' : 'anthropic'), openCodeModelFor: (s, purpose) => (purpose === 'aux' ? s?.opencodeAuxModel ?? s?.opencodeModel : s?.opencodeModel) || 'opencode/deepseek-v4.1-flash-free' },
    './tree': tree,
    './limits': { recordingFetch: undefined },
    './claude-cli': { runClaudeCli: options.cli ?? (() => { throw new Error('CLI im Test nicht erwartet'); }), CliError: Error },
    './opencode-cli': { runOpenCodeCli: options.openCodeCli ?? (() => { throw new Error('OpenCode im Test nicht erwartet'); }), extractJsonValue: (t) => { const s = String(t).trim(); try { return JSON.parse(s); } catch { const a = Math.min(...[s.indexOf('{'), s.indexOf('[')].filter(i => i >= 0), Infinity); const b = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']')); if (!Number.isFinite(a) || b <= a) return undefined; try { return JSON.parse(s.slice(a, b + 1)); } catch { return undefined; } } } },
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
    './claude': { friendlyError: String, analyzeChunk: async () => ({ analysis: emptyAnalysis, cost: [] }),
      reviewOutline: async () => ({ review: { ...emptyAnalysis, move_claims: [], merge_claims: [], group_contexts: [], weights: [], profile: null }, cost: [] }), ...overrides.claude },
    './db': {
      saveStructure: (_sid, next) => Object.assign(snap, next),
      getSnapshot: () => snap,
      applyAndPublish: (_sid, op) => {
        ops.push(op);
        if (op.type === 'session_meta') Object.assign(snap.session, op.patch);
        if (op.type === 'set_check') Object.assign(snap.claims.find(c => c.id === op.claimId), op);
        if (op.type === 'add_speaker') snap.speakers.push(op.speaker);
        if (op.type === 'add_segment') snap.segments.push(op.segment);
        if (op.type === 'add_claim') snap.claims.push(op.claim);
        if (op.type === 'conversation_context') snap.contexts = tree.applyOp(snap, op).contexts;
        if (op.type === 'add_topic') snap.topics.push(op.topic);
        if (op.type === 'add_aspect') snap.aspects.push(op.aspect);
      },
      savedTranscript: () => undefined, saveTranscript() {}, ...overrides.db,
      recordUsage: (_sid, rows) => usage.push(...rows), claudeCostOf: () => 0,
    },
    './bus': { publish: () => {}, listenerCount: () => 0 },
    './debugstats': { bootedAt: 0, statsOf: () => ({ audioChunks: 0, audioBytes: 0, calls: [], analyses: [], ops: 0, opTypes: {}, interims: 0 }), traceAnalysis() {}, traceAudio() {}, traceCall() {} },
    './settings': { claudeReady: () => true, getSettings: () => ({ autoCheckThreshold: .75, checkQuality: 'fast' }) },
    './tree': { ...tree, newId: () => `seg${++nextId}` },
    './checklevels': { stricter: t => t >= .75 ? t : t >= .6 ? .75 : .6 },
    // Kein Download im Test: Deepgram bekommt wie früher die Adresse
    './episodefile': { episodeFile: () => null, downloadEpisode: async () => { throw new Error('offline'); }, ...overrides.episodefile },
    './deepgram': { DEEPGRAM_USD_PER_MIN: { prerecorded: 0 },
      transcribeUrl: async () => ({ segments: [{ speaker: 0, start: 0, end: 240, text: 'Test' }], duration: 240 }),
      ...overrides.deepgram },
  }, overrides.globals);
  return { api, snap, ops, usage };
}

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

test('live cancellation discards buffered audio and detaches result callbacks', () => {
  let socket;
  class Socket {
    constructor() { socket = this; }
    close() { this.didClose = true; }
  }
  const { DeepgramLive } = load('lib/deepgram.ts', {
    './settings': { getSettings: () => ({ deepgramKey: 'mock' }) },
  }, { WebSocket: Socket });
  const live = new DeepgramLive(() => assert.fail('Unexpected result'), () => assert.fail('Unexpected error'));
  live.send(new ArrayBuffer(4));
  live.cancel();
  assert.equal(live.closed, true);
  assert.equal(socket.didClose, true);
  assert.equal(socket.onmessage, null);
  assert.equal(socket.onopen, null);
  assert.equal(socket.onclose, null);
});

test('a live connection failure aborts concurrent analysis before removing its runner', async () => {
  const analysis = deferred();
  let failLive, signal;
  class Live {
    constructor(onSegments, onError) {
      failLive = onError;
      this.closed = false;
      this.emit = onSegments;
    }
    cancel() { this.closed = true; }
  }
  const { api, snap } = pipeline({
    deepgram: { DeepgramLive: Live },
    claude: { analyzeChunk: (_s, _segs, _before, _final, s) => { signal = s; return analysis.promise; } },
  });
  snap.session.source = 'live';
  snap.session.mode = 'live';
  const runner = api.startLive('s');
  runner.live.emit([{ speaker: 0, start: 0, end: 40, text: 'Test' }]);
  const originalError = console.error;
  try {
    console.error = () => {};
    failLive('Connection lost');
  } finally {
    console.error = originalError;
  }
  assert.equal(signal.aborted, true);
  assert.equal(runner.live.closed, true);
  assert.equal(api.runnerOf('s'), undefined);
  analysis.resolve({ analysis: emptyAnalysis, cost: [] });
  await flush();
  assert.equal(snap.session.status, 'error');
});


test('a fresh recording replaces an open stream and an old stop cannot finish the new recording', async () => {
  const closing = deferred();
  class Live {
    constructor(onSegments) { this.emit = onSegments; this.closed = false; this.startedAt = Date.now(); }
    cancel(preserve) { this.closed = true; this.preserved = preserve; }
    finish() { return closing.promise; }
  }
  const { api, snap } = pipeline({ deepgram: { DeepgramLive: Live } });
  snap.session.source = 'live';
  snap.session.mode = 'live';
  const runner = api.startLive('s');
  const old = runner.live;
  api.stopLive('s');
  api.startLive('s');
  assert.notEqual(runner.live, old);
  assert.equal(old.closed, true);
  assert.equal(old.preserved, true);
  closing.resolve();
  await flush();
  assert.equal(runner.ended, false);
  assert.equal(snap.session.status, 'running');
  assert.equal(api.runnerOf('s'), runner);
  api.cancelSession('s');
});

test('live restart restores stored transcript that has not been analyzed', () => {
  class Live { constructor() { this.closed = false; } cancel() { this.closed = true; } }
  const { api, snap } = pipeline({ deepgram: { DeepgramLive: Live } });
  snap.session.source = 'live';
  snap.session.mode = 'live';
  snap.session.analyzedUntil = 20;
  snap.segments.push({ id: 'done', start: 0, end: 20 }, { id: 'waiting', start: 21, end: 30 });
  const runner = api.startLive('s');
  assert.deepEqual(Array.from(runner.backlog, x => x.id), ['waiting']);
  assert.equal(runner.shown.size, 2);
  api.cancelSession('s');
});

test('historical refinement adds facts serially, prioritizes live audio and preserves current state', async () => {
  class Live { constructor() { this.closed = false; } cancel() { this.closed = true; } }
  const pending = deferred();
  const calls = [];
  const { api, snap, ops } = pipeline({ deepgram: { DeepgramLive: Live }, claude: {
    analyzeChunk: async (_s, segs, _before, _final, _signal, refine) => {
      calls.push({ ids: segs.map(s => s.id), refine });
      if (calls.length === 1) return pending.promise;
      return { analysis: completeAnalysis, cost: [] };
    },
  } });
  Object.assign(snap.session, { source: 'live', mode: 'live', analyzedUntil: 250, currentTopicId: 't' });
  snap.aspects.push({ id: 'a', topicId: 't', title: 'Thema' });
  snap.segments.push(...[0, 130, 230].map((start, i) => ({ id: `old${i}`, speakerId: 's_sp0', start, end: start + 20, text: 'Ein Detail' })));
  const runner = api.startLive('s');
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
  class Live { constructor() { this.closed = false; } cancel() { this.closed = true; } }
  const { api, snap } = pipeline({ deepgram: { DeepgramLive: Live }, claude: {
    analyzeChunk: async () => { throw new Error('offline'); },
  } });
  Object.assign(snap.session, { source: 'live', mode: 'live', analyzedUntil: 20 });
  snap.segments.push({ id: 'old', speakerId: 's_sp0', start: 0, end: 20, text: 'Detail' });
  const runner = api.startLive('s');
  api.refineSession('s');
  await flush();
  assert.equal(runner.refinement.length, 1);
  assert.ok(runner.refinementRetryAt > Date.now());
  assert.equal(runner.live.closed, false);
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

test('resumed live voices are merged automatically and dismissed voices stay separate', async () => {
  class Live {
    constructor(onSegments) { this.emit = onSegments; this.closed = false; }
    cancel() { this.closed = true; }
  }
  for (const dismissed of [false, true]) {
    const { api, snap, ops } = pipeline({
      deepgram: { DeepgramLive: Live },
      claude: { analyzeChunk: async (s) => {
        const voice = s.speakers.find(x => x.id !== 's_sp0');
        if (dismissed) voice.guess = ''; // user correction while analysis is running
        return { analysis: { ...emptyAnalysis, speaker_matches: [{ speaker_id: voice.id, same_as: 's_sp0' }] }, cost: [] };
      } },
    });
    snap.session.source = 'live';
    snap.session.mode = 'live';
    snap.speakers.push({ id: 's_sp0', label: 'Host', color: 0 });
    snap.segments.push({ id: 'old', speakerId: 's_sp0', start: 0, end: 5, text: 'Eine Frage' });
    api.startLive('s').live.emit([{ speaker: 0, start: 0, end: 40, text: 'Noch eine Frage' }]);
    await flush();
    assert.equal(ops.some(x => x.type === 'merge_speakers'), !dismissed);
    api.cancelSession('s');
  }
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

test('live results keep the running statement open and release it at a pause or speaker turn', () => {
  let socket;
  class Socket { constructor() { socket = this; } close() {} }
  const { DeepgramLive } = load('lib/deepgram.ts', {
    './settings': { getSettings: () => ({ deepgramKey: 'mock' }) },
  }, { WebSocket: Socket });
  const segments = [], interim = [];
  const live = new DeepgramLive(s => segments.push(...s), assert.fail, (text, speaker) => interim.push({ text, speaker }));
  const emit = msg => socket.onmessage({ data: JSON.stringify(msg) });
  emit({ type: 'Results', is_final: true, channel: { alternatives: [{ words: [{ word: 'Ich', start: 0, end: .3, speaker: 0 }] }] } });
  emit({ type: 'Results', is_final: true, channel: { alternatives: [{ words: [{ word: 'meine', start: .4, end: .7, speaker: 0 }] }] } });
  assert.equal(segments.length, 0);
  assert.equal(interim.at(-1).text, 'Ich meine');
  emit({ type: 'Results', is_final: false, channel: { alternatives: [{ words: [{ word: 'das', start: .8, end: 1, speaker: 0 }] }] } });
  assert.equal(interim.at(-1).text, 'Ich meine das');
  assert.equal(interim.at(-1).speaker, 0);
  emit({ type: 'Results', is_final: true, channel: { alternatives: [{ words: [{ word: 'Antwort', start: 1.1, end: 1.5, speaker: 1 }] }] } });
  assert.equal(segments.map(s => s.text).join('|'), 'Ich meine');
  emit({ type: 'UtteranceEnd' });
  assert.equal(segments.map(s => s.text + ':' + s.speaker).join('|'), 'Ich meine:0|Antwort:1');
  assert.equal(interim.at(-1).text, '');
  live.cancel();
});

test('live analysis starts early and continues during uninterrupted speech', async () => {
  let calls = 0;
  class Live { constructor(emit) { this.emit = emit; } cancel() {} }
  const { api, snap } = pipeline({
    deepgram: { DeepgramLive: Live },
    claude: { analyzeChunk: async () => { calls++; return { analysis: emptyAnalysis, cost: [] }; } },
  });
  snap.session.mode = 'live';
  snap.session.source = 'live';
  snap.topics = [];
  const runner = api.startLive('s');
  runner.live.emit([{ speaker: 0, start: 0, end: 12, text: 'Erster Gedanke.' }]);
  await flush();
  assert.equal(calls, 1);
  snap.topics.push({ id: 't', title: 'Thema' });
  runner.live.emit([{ speaker: 0, start: 12, end: 24, text: 'Fortsetzung.' }]);
  await flush();
  assert.equal(calls, 1);
  runner.live.emit([{ speaker: 0, start: 24, end: 37, text: 'Weiter ohne Pause.' }]);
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
  let interim;
  class Live { constructor(_emit, _error, onInterim) { interim = onInterim; } cancel() {} }
  const { api, snap } = pipeline({ deepgram: { DeepgramLive: Live } });
  snap.session.mode = 'live';
  snap.session.source = 'live';
  api.startLive('s');
  interim('Noch vorläufig', 7);
  assert.equal(snap.speakers.length, 0);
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
  class Live { constructor(emit) { this.emit = emit; } cancel() {} }
  const batches = [];
  const { api, snap } = pipeline({
    deepgram: { DeepgramLive: Live },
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
  const runner = api.startLive('s');
  async function emit(start, end, text) {
    runner.live.emit([{ speaker: 0, start, end, text }]);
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
  class Live { constructor(emit) { this.emit = emit; } cancel() {} }
  let makeAnalysis;
  const { api, snap } = pipeline({ deepgram: { DeepgramLive: Live }, claude: {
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
  const runner = api.startLive('s');
  async function emit(start, text, analysis) {
    makeAnalysis = analysis;
    runner.live.emit([{ speaker: 0, start, end: start + 26, text }]);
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
  const open = () => load('lib/db.ts', { './tree': tree, './bus': { publish() {} }, './seed': { DEMO_ID: 'demo', seedDemo() {} }, './episodefile': { removeEpisodeFile() {} } },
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
  class Live { constructor() { this.closed = false; } cancel() { this.closed = true; } }
  let fail = true;
  const reviewed = [];
  const empty = { ...emptyAnalysis, move_claims: [], merge_claims: [], group_contexts: [], weights: [], profile: null };
  const { api, snap } = pipeline({ deepgram: { DeepgramLive: Live }, claude: {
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
  const runner = api.startLive('s');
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
  assert.equal(runner.live.closed, false);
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

test('topic assessments wait for checks and stop retrying an unchanged failed input', async () => {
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
  await tick();
  assert.equal(calls, 0);
  snap.claims[0].verdict = 'unchecked';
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
  const cli = load('lib/claude-cli.ts', {
    'node:child_process': { spawn: (_bin, argv) => { args = argv; return child; } },
    'node:fs': { existsSync: () => false, mkdirSync() {} },
  }, { process: { env: {} } });
  const result = cli.runClaudeCli({ tools: ['WebSearch', 'WebFetch'], model: 'test', system: '', prompt: '', maxTurns: 7 });
  const send = ev => child.stdout.write(JSON.stringify(ev) + '\n');
  send({ type: 'assistant', message: { content: [
    { type: 'tool_use', id: 'a', name: 'WebSearch' },
    { type: 'tool_use', id: 'b', name: 'WebFetch', input: { url: 'https://quelle.test/abruf' } },
    { type: 'tool_use', id: 'c', name: 'WebFetch', input: { url: 'https://quelle.test/fehler' } },
  ] } });
  send({ type: 'user', message: { content: [
    { type: 'tool_result', tool_use_id: 'a', content: '[Treffer](https://quelle.test/suche)' },
    { type: 'tool_result', tool_use_id: 'b' },
    { type: 'tool_result', tool_use_id: 'c', is_error: true },
  ] } });
  send({ type: 'result', subtype: 'success' });
  child.emit('close', 0);
  const run = await result;
  assert.equal(args[args.indexOf('--max-turns') + 1], '7');
  assert.deepEqual(Array.from(run.sourceUrls), ['https://quelle.test/suche', 'https://quelle.test/abruf']);
});

test('free mode outlines via OpenCode without touching the API or the Claude CLI', async () => {
  let apiCalls = 0;
  let cliCalls = 0;
  let openCodeCalls = 0;
  const api = claude(async () => { apiCalls++; }, async () => { apiCalls++; }, {
    settings: { llmProvider: 'anthropic', llmProviderAux: 'opencode', useSubscription: false, useSubscriptionAux: false, opencodeAuxModel: 'opencode/big-pickle' },
    cli: async () => { cliCalls++; },
    openCodeCli: async (opts) => {
      openCodeCalls++;
      assert.equal(opts.model, 'opencode/big-pickle');
      assert.equal(opts.web, false);
      assert.match(opts.system, /JSON-Objekt/);
      return { text: JSON.stringify(completeAnalysis), structured: completeAnalysis, toolUses: [], sourceUrls: [], cost: [{ model: 'opencode/big-pickle (Free)', tokens: 42, tokensUsd: 0, searches: 0, searchUsd: 0 }] };
    },
  });
  const result = await api.analyzeChunk(snapshot(), [], [], false);
  assert.equal(openCodeCalls, 1);
  assert.equal(cliCalls, 0);
  assert.equal(apiCalls, 0);
  assert.equal(result.analysis.claims.length, 0);
  assert.equal(result.cost[0].tokens, 42);
  assert.equal(result.cost[0].tokensUsd, 0);
});

test('free mode retries structured output once on invalid JSON shape', async () => {
  let attempts = 0;
  const api = claude(async () => { throw new Error('API must not run'); }, undefined, {
    settings: { llmProviderAux: 'opencode', useSubscriptionAux: false },
    openCodeCli: async () => {
      attempts++;
      const text = attempts === 1 ? '{"claims":"kaputt"}' : JSON.stringify(completeAnalysis);
      return { text, structured: undefined, toolUses: [], sourceUrls: [], cost: [{ model: 'x (Free)', tokens: 1, tokensUsd: 0, searches: 0, searchUsd: 0 }] };
    },
  });
  const result = await api.analyzeChunk(snapshot(), [], [], false);
  assert.equal(attempts, 2);
  assert.equal(result.cost.length, 2);
});

test('free mode checks claims via webfetch and binds sources to fetched URLs', async () => {
  let apiCalls = 0;
  const seen = [];
  const api = claude(async () => { apiCalls++; }, undefined, {
    settings: { llmProvider: 'opencode', useSubscription: false },
    openCodeCli: async (opts) => {
      seen.push(opts);
      return { text: JSON.stringify(verdict.input), structured: verdict.input, toolUses: ['webfetch'], sourceUrls: ['https://quelle.test/tabelle'], cost: [{ model: 'x (Free)', tokens: 7, tokensUsd: 0, searches: 0, searchUsd: 0 }] };
    },
  });
  const result = await api.checkClaim(snapshot(), 'c');
  assert.equal(apiCalls, 0);
  assert.equal(seen[0].web, true);
  assert.match(seen[0].system, /bing\.com\/search/);
  assert.equal(result.result.verdict, 'true');
  assert.equal(result.result.sources[0].url, 'https://quelle.test/tabelle');
});

test('free mode rejects invented sources and results without webfetch', async () => {
  const invented = claude(async () => { throw new Error('API must not run'); }, undefined, {
    settings: { llmProvider: 'opencode', useSubscription: false },
    openCodeCli: async () => ({ text: JSON.stringify({ ...verdict.input, sources: [{ title: 'Erfunden', url: 'https://gibt-es.test/nicht', snippet: 'x' }] }), structured: undefined, toolUses: ['webfetch'], sourceUrls: ['https://quelle.test/tabelle'], cost: [] }),
  });
  await assert.rejects(invented.checkClaim(snapshot(), 'c'), /Befund/);
  const noFetch = claude(async () => { throw new Error('API must not run'); }, undefined, {
    settings: { llmProvider: 'opencode', useSubscription: false },
    openCodeCli: async () => ({ text: JSON.stringify(verdict.input), structured: verdict.input, toolUses: [], sourceUrls: [], cost: [] }),
  });
  await assert.rejects(noFetch.checkClaim(snapshot(), 'c'), /ohne Webrecherche/);
});

test('free mode failures stay local unless the paid API fallback is explicitly enabled', async () => {
  let apiCalls = 0;
  const failing = async () => { throw Object.assign(new Error('Free-Limit'), { cost: [{ model: 'x (Free)', tokens: 3, tokensUsd: 0, searches: 0, searchUsd: 0 }] }); };
  const api = claude(async () => { apiCalls++; return response([verdict], 1); }, undefined, {
    settings: { llmProvider: 'opencode', useSubscription: false, subscriptionApiFallback: false },
    openCodeCli: failing,
  });
  await assert.rejects(api.checkClaim(snapshot(), 'c'), /Free-Limit/);
  assert.equal(apiCalls, 0);
  const withFallback = claude(async () => { apiCalls++; return response([verdict], 1); }, undefined, {
    settings: { llmProvider: 'opencode', useSubscription: false, subscriptionApiFallback: true },
    openCodeCli: failing,
  });
  const result = await withFallback.checkClaim(snapshot(), 'c');
  assert.equal(apiCalls, 1);
  assert.equal(result.result.verdict, 'true');
  assert.equal(result.cost.length, 2);
});

test('OpenCode stream collects text, webfetch URLs (incl. search pages) and zero-cost usage', async () => {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), exitCode: 0 });
  child.stdin.end = () => {};
  let args; let written;
  const oc = load('lib/opencode-cli.ts', {
    'node:child_process': { spawn: (_bin, argv) => { args = argv; return child; }, execFile: () => {} },
    'node:fs': { existsSync: () => false, mkdirSync() {}, writeFileSync(_p, data) { written = data; } },
    'node:os': { homedir: () => '/nonexistent', tmpdir: () => '/tmp' },
    './claude-cli': { CliError: Error },
  }, { process: { env: {} } });
  const result = oc.runOpenCodeCli({ prompt: 'Prüfe das', system: 'System', model: 'opencode/deepseek-v4.1-flash-free', web: true });
  const send = ev => child.stdout.write(JSON.stringify(ev) + '\n');
  send({ type: 'text', part: { text: '{"ok":true}' } });
  send({ type: 'tool_use', part: { tool: 'webfetch', state: { status: 'completed', input: { url: 'https://www.bing.com/search?q=Berlin' }, output: 'Treffer: [Amt] (https://amt.test/bevölkerung)' } } });
  send({ type: 'tool_use', part: { tool: 'webfetch', state: { status: 'completed', input: { url: 'https://amt.test/bevölkerung' }, output: 'Text' } } });
  send({ type: 'tool_use', part: { tool: 'webfetch', state: { status: 'error', input: { url: 'https://fehler.test/x' } } } });
  send({ type: 'step_finish', part: { reason: 'stop', cost: 0, tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 30, write: 2 } } } });
  child.emit('close', 0);
  const run = await result;
  assert.ok(args.includes('--agent') && args.includes('faktencheck'));
  assert.ok(args.includes('--model') && args.includes('opencode/deepseek-v4.1-flash-free'));
  assert.match(written, /"webfetch": true/);
  assert.match(written, /"execute": false/);
  assert.match(written, /"bash": false/);
  assert.equal(run.text, '{"ok":true}');
  assert.equal(JSON.stringify(run.structured), '{"ok":true}');
  assert.equal(JSON.stringify(run.toolUses), JSON.stringify(['webfetch', 'webfetch']));
  assert.ok(run.sourceUrls.includes('https://www.bing.com/search?q=Berlin'));
  assert.ok(run.sourceUrls.includes('https://amt.test/bevölkerung'));
  assert.ok(!run.sourceUrls.some(u => u.includes('fehler.test')));
  assert.equal(run.cost.length, 1);
  assert.equal(run.cost[0].tokens, 157);
  assert.equal(run.cost[0].tokensUsd, 0);
  assert.match(run.cost[0].model, /\(Free\)$/);
});

test('OpenCode free-limit surfaces as a friendly German cost error', async () => {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), exitCode: 0 });
  child.stdin.end = () => {};
  child.kill = () => true;
  const oc = load('lib/opencode-cli.ts', {
    'node:child_process': { spawn: () => child, execFile: () => {} },
    'node:fs': { existsSync: () => false, mkdirSync() {}, writeFileSync() {} },
    'node:os': { homedir: () => '/nonexistent', tmpdir: () => '/tmp' },
    './claude-cli': { CliError: class CliError extends Error { constructor(m, cost = []) { super(m); this.cost = cost; } } },
  }, { process: { env: {} } });
  const result = oc.runOpenCodeCli({ prompt: 'x', system: '', model: 'opencode/big-pickle', web: false });
  const assertion = require('node:assert/strict').rejects(result, /kostenlose OpenCode-Kontingent ist erreicht/);
  child.stdout.write(JSON.stringify({ type: 'error', error: { type: 'provider.free-limit', message: 'Free usage limit reached', retryAfterMs: 3_600_000 } }) + '\n');
  child.emit('close', 1);
  await assertion;
});

test('settings resolve providers with legacy fallback and validate free models', () => {
  const freeModels = Array.from({ length: 12 }, (_, i) => ({ id: `opencode/m${i}`, label: `M${i}` }));
  freeModels[0] = { id: 'opencode/deepseek-v4.1-flash-free', label: 'DeepSeek' };
  freeModels[1] = { id: 'opencode/big-pickle', label: 'Big Pickle' };
  const settingsWith = (saved) => load('lib/settings.ts', {
    'node:fs': { readFileSync: () => JSON.stringify(saved), mkdirSync() {}, writeFileSync() {} },
    './opencode-cli': { DEFAULT_FREE_MODEL: 'opencode/deepseek-v4.1-flash-free', FREE_OPENCODE_MODELS: freeModels, isFreeOpenCodeModel: (id) => typeof id === 'string' && freeModels.some(m => m.id === id) },
  }, { process: { env: {}, cwd: () => '/tmp' } });
  const legacy = settingsWith({ useSubscription: false, useSubscriptionAux: true, anthropicKey: 'sk-test-1234' });
  assert.equal(legacy.llmProviderFor(legacy.getSettings(), 'check'), 'anthropic');
  assert.equal(legacy.llmProviderFor(legacy.getSettings(), 'aux'), 'claude-cli');
  assert.equal(legacy.claudeReady(legacy.getSettings(), 'check'), true);
  const free = settingsWith({ llmProvider: 'opencode', llmProviderAux: 'opencode', opencodeModel: 'opencode/big-pickle', opencodeAuxModel: 'kein-modell' });
  assert.equal(free.llmProviderFor(free.getSettings(), 'check'), 'opencode');
  assert.equal(free.openCodeModelFor(free.getSettings(), 'check'), 'opencode/big-pickle');
  // Ungültiges Aux-Modell fällt auf das Faktencheck-Modell zurück.
  assert.equal(free.openCodeModelFor(free.getSettings(), 'aux'), 'opencode/big-pickle');
  assert.equal(free.claudeReady(free.getSettings(), 'check'), true);
  const pub = free.publicSettings();
  assert.equal(pub.llmProvider, 'opencode');
  assert.equal(pub.useSubscription, false);
  assert.equal(pub.opencodeModels.length, 12);
});
