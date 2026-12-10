const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Prompt-Bauer für Gliederung und Faktencheck: echter Code, Abo-Aufruf abgefangen, keine Anfragen nach außen.
function load(file, mocks) {
  const context = {
    exports: {}, Error, AbortController, URL, URLSearchParams, console, setTimeout, clearTimeout,
    require: (name) => (Object.hasOwn(mocks, name) ? mocks[name] : require(name)),
  };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, context, { filename: file });
  return context.exports;
}
const tree = load('lib/tree.ts', {});
const prices = load('lib/prices.ts', {});
const calltrace = load('lib/calltrace.ts', {});
function claude(settings, answer) {
  const calls = [];
  const api = load('lib/claude.ts', {
    '@anthropic-ai/sdk': class {},
    '@anthropic-ai/sdk/helpers/beta/zod': { betaZodOutputFormat: () => ({}) },
    './settings': { getSettings: () => ({ anthropicKey: '', checkQuality: 'fast', useSubscription: true, ...settings }) },
    './limits': { recordingFetch: undefined },
    './tree': tree,
    './calltrace': calltrace,
    './prices': prices,
    './claude-cli': {
      CliError: Error,
      runClaudeCli: async (opts) => { calls.push(opts); return { structured: answer(opts), toolUses: ['WebSearch'], sourceUrls: [], cost: [] }; },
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
  const fast = claude({}, () => ({ ...verdict, verdict: 'unsupported' }));
  const s = session('s8');
  await fast.api.checkClaim(s, 'c1');
  assert.match(fast.calls[0].system, /höchstens 3 Suchen mit WebSearch \(Modus standard\) und höchstens 1 Seitenabruf mit WebFetch/);
  assert.equal(fast.calls[0].maxTurns, 7);

  s.claims[0].userNote = 'Bitte prüfe die Bezugsgröße.';
  await fast.api.checkClaim(s, 'c1');
  assert.match(fast.calls[1].system, /höchstens 3 gezielte Suchen/);
  s.claims[0].userNote = '';
  s.claims[0].type = 'legal';
  await fast.api.checkClaim(s, 'c1');
  assert.match(fast.calls[2].system, /höchstens 3 gezielte Suchen/);
  s.claims[0].type = 'statistic';

  const thorough = claude({ checkQuality: 'thorough' }, () => ({ ...verdict, verdict: 'unsupported' }));
  await thorough.api.checkClaim(s, 'c1');
  assert.match(thorough.calls[0].system, /höchstens 5 gezielte Suchen/);

  const group = claude({}, () => ({ results: [{ ...verdict, verdict: 'unsupported', claimId: 'c1' }] }));
  await group.api.checkClaims(s, ['c1', 'c2']);
  assert.match(group.calls[0].system, /höchstens 4 gezielte Suchen/);
});
