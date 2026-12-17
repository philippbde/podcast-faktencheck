const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('../scripts/typescript.cjs');

const source = ts.transpileModule(fs.readFileSync('app/api/sessions/route.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

async function start(body) {
  const calls = [];
  let session;
  const mocks = {
    '@/lib/db': { createSession: s => { session = s; calls.push('save'); } },
    '@/lib/pipeline': {
      startResearch: (id, notes) => calls.push({ research: id, notes }),
      startEpisode: id => calls.push({ episode: id }),
    },
    '@/lib/settings': { claudeReady: () => true, getSettings: () => ({ deepgramKey: 'test', anthropicKey: 'test' }) },
    '@/lib/tree': { newId: () => 's_test' },
  };
  const context = { exports: {}, Response, require: name => {
    assert.ok(mocks[name], `Unexpected import: ${name}`);
    return mocks[name];
  } };
  vm.runInNewContext(source, context);
  const response = await context.exports.POST(new Request('https://app.test/api/sessions', {
    method: 'POST', body: JSON.stringify(body),
  }));
  assert.equal(response.status, 200);
  return { session, calls };
}

for (const mode of ['follow', 'complete']) {
  test(`episode start persists title, link and notes and starts research before transcription in ${mode} mode`, async () => {
    const { session, calls } = await start({
      source: 'episode', title: 'Podcast: Folge', sourceUrl: 'https://show.test/episode',
      audioUrl: 'https://audio.test/episode.mp3', notes: 'Zusätzliche Hinweise', mode,
    });
    assert.equal(session.contextNotes, 'Podcast: Folge\n\nhttps://show.test/episode\n\nZusätzliche Hinweise');
    assert.deepEqual(calls, ['save', { research: 's_test', notes: session.contextNotes }, { episode: 's_test' }]);
  });
}

test('episode start researches the source even without manually entered notes', async () => {
  const { session, calls } = await start({ source: 'episode', title: 'Folge', sourceUrl: 'https://show.test/episode', audioUrl: 'https://audio.test/episode.mp3', notes: '' });
  assert.equal(session.contextNotes, 'Folge\n\nhttps://show.test/episode');
  assert.equal(calls[1].notes, session.contextNotes);
});

test('live start researches supplied notes but leaves an empty live session without research', async () => {
  const empty = await start({ source: 'live' });
  assert.deepEqual(empty.calls, ['save']);
  const withNotes = await start({ source: 'live', notes: 'Meine Sendung' });
  assert.deepEqual(withNotes.calls, ['save', { research: 's_test', notes: 'Meine Sendung' }]);
});

test('RSS show notes and publication date supply context without a research call', async () => {
  const { session, calls } = await start({ source: 'episode', title: 'Folge', sourceUrl: 'https://show.test/e',
    audioUrl: 'https://audio.test/e.mp3', feedDescription: 'Ein Gespräch mit dem Gast.', feedDate: '2021-01-30' });
  assert.match(session.contextNotes, /Veröffentlicht laut Feed: 2021-01-30/);
  assert.match(session.contextNotes, /Ein Gespräch mit dem Gast/);
  assert.deepEqual(calls, ['save', { episode: 's_test' }]);
});
