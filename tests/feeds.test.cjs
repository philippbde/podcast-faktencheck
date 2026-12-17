const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('../scripts/typescript.cjs');

const source = ts.transpileModule(fs.readFileSync('app/api/feeds/route.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const feed = '<rss><channel><title>Podcast</title><item><title>Folge</title><enclosure url="https://audio.test/episode.mp3?a=1&amp;b=2"/></item></channel></rss>';
function handler(responses) {
  const calls = [];
  const context = { exports: {}, URL, Response, AbortSignal, fetch: async (url) => {
    calls.push(String(url));
    const result = responses[String(url)];
    assert.ok(result, `Unexpected request: ${url}`);
    if (result instanceof Error) throw result;
    return typeof result === 'string' ? new Response(result) : result;
  } };
  vm.runInNewContext(source, context);
  return { calls, post: async (url) => context.exports.POST(new Request('https://app.test/api/feeds', {
    method: 'POST', body: JSON.stringify({ url }),
  })) };
}
const apple = 'https://podcasts.apple.com/de/podcast/show/id123?i=456';
const lookup = 'https://itunes.apple.com/lookup?id=123&entity=podcast&country=de';
const lookupResult = JSON.stringify({ results: [{ collectionId: 123, feedUrl: 'https://feed.test/rss' }] });

test('website Apple link resolves via the show ID to RSS, ignoring episode ID', async () => {
  const { post, calls } = handler({
    'https://site.test/episode': `<a href="${apple}&amp;at=track">Apple</a>`,
    [lookup]: lookupResult, 'https://feed.test/rss': feed,
  });
  const res = await post('https://site.test/episode');
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.episodes[0].audioUrl, 'https://audio.test/episode.mp3?a=1&b=2');
  assert.deepEqual(calls, ['https://site.test/episode', lookup, 'https://feed.test/rss']);
});

test('direct Apple links resolve without downloading the Apple webpage', async () => {
  const { post } = handler({ [lookup]: lookupResult, 'https://feed.test/rss': feed });
  assert.equal((await (await post(apple)).json()).kind, 'feed');
});

test('RSS autodiscovery resolves relative URLs against the final redirected URL', async () => {
  const page = new Response('<link href="../rss" TYPE="application/rss+xml" rel="alternate">');
  Object.defineProperty(page, 'url', { value: 'https://redirect.test/show/episode' });
  const { post } = handler({ 'https://site.test/': page, 'https://redirect.test/rss': feed });
  assert.equal((await post('https://site.test/')).status, 200);
});

test('falls back to RSS when Apple lookup fails', async () => {
  const { post } = handler({
    'https://site.test/': `<a href="${apple}">Apple</a><link type='application/rss+xml' href='/rss'>`,
    [lookup]: new Response('', { status: 503 }), 'https://site.test/rss': feed,
  });
  assert.equal((await post('https://site.test/')).status, 200);
});

test('cycles stop and unrelated links and unsafe schemes are ignored', async () => {
  const { post, calls } = handler({ 'https://site.test/':
    '<link type="application/rss+xml" href="/"><link type="application/rss+xml" href="file:///etc/passwd"><a href="https://other.test/">Other</a>' });
  assert.equal((await post('https://site.test/')).status, 400);
  assert.equal(calls.length, 1);
});

test('direct RSS and audio inputs still work', async () => {
  const { post, calls } = handler({ 'https://feed.test/rss': feed });
  assert.equal((await (await post('https://feed.test/rss')).json()).episodes.length, 1);
  assert.equal((await (await post('https://audio.test/file.mp3')).json()).kind, 'audio');
  assert.equal(calls.length, 1);
});

test('invalid inputs and unreadable responses return a controlled error', async () => {
  const { post } = handler({ 'https://site.test/': new Error('offline') });
  for (const value of [null, 123, 'file:///etc/passwd', 'https://site.test/']) {
    assert.equal((await post(value)).status, 400);
  }
});

test('an episode page selects its matching RSS episode directly, beyond the first 50 items', async () => {
  const items = Array.from({ length: 60 }, (_, i) => `<item><title>Folge ${i}</title><link>https://site.test/episodes/${i}</link><enclosure url="https://audio.test/${i}.mp3"/></item>`).join('');
  const { post } = handler({
    'https://site.test/episodes/55/?utm_source=share#player': '<link type="application/rss+xml" href="/rss">',
    'https://site.test/rss': `<rss><channel><title>Podcast</title>${items}</channel></rss>`,
  });
  const data = await (await post('https://site.test/episodes/55/?utm_source=share#player')).json();
  assert.equal(data.kind, 'audio');
  assert.equal(data.title, 'Podcast: Folge 55');
  assert.equal(data.audioUrl, 'https://audio.test/55.mp3');
  assert.equal(data.sourceUrl, 'https://site.test/episodes/55');
});

test('episode matching uses the redirected page URL and resolves relative RSS links', async () => {
  const page = new Response('<link type="application/rss+xml" href="/rss">');
  Object.defineProperty(page, 'url', { value: 'https://site.test/episode' });
  const { post } = handler({
    'https://short.test/e': page,
    'https://site.test/rss': feed.replace('<title>Folge</title>', '<title>Folge</title><link>/episode</link>'),
  });
  const data = await (await post('https://short.test/e')).json();
  assert.equal(data.kind, 'audio');
  assert.equal(data.sourceUrl, 'https://site.test/episode');
});

test('a show page without an exact episode match keeps the episode picker', async () => {
  const { post } = handler({
    'https://site.test/': '<link type="application/rss+xml" href="/rss">',
    'https://site.test/rss': feed.replace('<title>Folge</title>', '<title>Folge</title><link>https://site.test/episode</link>'),
  });
  assert.equal((await (await post('https://site.test/')).json()).kind, 'feed');
});
