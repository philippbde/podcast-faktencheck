// Vergleicht zwei Claude-Versionen über das Abo an gespeicherten Aussagen und Gliederungsabschnitten.
//   node scripts/compare-models.cjs --old claude-sonnet-5-5 --new claude-sonnet-5-6 [--claims 8] [--reviews 3] [--db data/app.db] [--out data/messung/x.json] --run
// Ohne --run wird nur die Auswahl gezeigt. Die Datenbank wird nur gelesen, gearbeitet wird auf einer Kopie im Temp-Ordner.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { DatabaseSync } = require('node:sqlite');
const ts = require('./typescript.cjs');

const args = process.argv.slice(2);
const opt = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
const root = path.join(__dirname, '..');
const source = path.resolve(opt('--db', path.join(root, 'data/app.db')));
const out = path.resolve(opt('--out', path.join(root, 'data/messung/modellvergleich.json')));
const versions = [opt('--old', 'claude-sonnet-5-5'), opt('--new', 'claude-sonnet-5-6')];

Module._extensions['.ts'] = (module, file) => module._compile(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, resolveJsonModule: true },
}).outputText, file);

const PROBLEM = ['partly', 'misleading', 'false'];

/** Je zur Hälfte Problemfälle und „Stimmt“, reihum aus verschiedenen Folgen. */
function pickClaims(d, n) {
  const rows = d.prepare(`SELECT c.id, c.session_id sid, c.verdict FROM claims c JOIN sessions s ON s.id = c.session_id
    WHERE s.source <> 'demo' AND c.checked_at IS NOT NULL AND c.user_note = '' AND c.verdict IN ('true','partly','misleading','false') ORDER BY s.created_at DESC, c.start`).all();
  const picked = [];
  for (const wanted of [v => PROBLEM.includes(v), v => v === 'true']) {
    const sids = new Set();
    for (const r of rows) {
      if (sids.size >= n / 2) break;
      if (!wanted(r.verdict) || sids.has(r.sid)) continue;
      sids.add(r.sid);
      picked.push(r);
    }
  }
  return picked;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'modellvergleich-'));
  try {
    fs.mkdirSync(path.join(dir, 'data'));
    const original = new DatabaseSync(source, { readOnly: true });
    original.prepare('VACUUM INTO ?').run(path.join(dir, 'data/app.db'));
    original.close();
    process.chdir(dir);
    const { db, getSnapshot } = require('../lib/db.ts');
    const { checkClaim, reviewOutline } = require('../lib/claude.ts');
    const claims = pickClaims(db(), Number(opt('--claims', 8)));
    const reviews = [...new Set(claims.map(c => c.sid))].map(getSnapshot)
      .filter(s => s.segments.length && s.segments.at(-1).end >= 600).slice(0, Number(opt('--reviews', 3)));
    console.log(`${claims.length} Aussagen und ${reviews.length} Gliederungsabschnitte, ${versions.join(' gegen ')}`);
    if (!args.includes('--run')) return console.log('Mit --run starten. Der Vergleich nutzt das Kontingent des Claude-Abos.');

    const profile = model => {
      const rule = { model, via: 'Abo', effort: 'auto' };
      return { useSubscription: true, useSubscriptionAux: true, subscriptionApiFallback: false, checkQuality: /opus/.test(model) ? 'thorough' : 'fast',
        routing: { version: 1, routes: { Faktencheck: rule, Kontrollgang: rule } } };
    };
    const usage = cost => ({ searches: cost.reduce((n, x) => n + x.searches, 0), fetches: cost.reduce((n, x) => n + (x.fetches ?? 0), 0),
      tokens: cost.reduce((n, x) => n + x.tokens, 0), listUsd: cost.reduce((n, x) => n + (x.cliCostUsd ?? 0), 0) });
    const results = [];
    const jobs = [];
    for (const { id, sid, verdict } of claims) for (const model of versions) jobs.push(async () => {
      const s = getSnapshot(sid);
      s.session.aiProfile = profile(model);
      const claim = s.claims.find(c => c.id === id);
      // Frühere Ergebnisse dürfen keinem der beiden helfen. checkedAt bleibt gesetzt und schaltet so den Quellen-Zwischenspeicher ab.
      s.claims = s.claims.map(c => ({ ...c, sources: [], finding: '', reasoning: '' }));
      const { result, cost } = await checkClaim(s, id);
      return { kind: 'Faktencheck', id, text: claim.text, saved: verdict, verdict: result.verdict, finding: result.finding, reasoning: result.reasoning, sources: result.sources, ...usage(cost) };
    });
    for (const snap of reviews) for (const model of versions) jobs.push(async () => {
      const segs = snap.segments.filter(x => x.end <= 600);
      const s = { ...snap, session: { ...snap.session, aiProfile: profile(model) }, claims: snap.claims.filter(c => c.start <= 600) };
      const { review, cost } = await reviewOutline(s, segs);
      const text = new Map(segs.map(x => [x.id, x.text.replace(/\s+/g, ' ')]));
      const ids = new Set(s.claims.map(c => c.id));
      return { kind: 'Gliederungsprüfung', id: snap.session.id, claims: review.claims.length,
        badQuotes: review.claims.filter(c => !text.get(c.segment_id)?.includes(c.quote.replace(/\s+/g, ' ').trim())).length,
        moves: review.move_claims.length, merges: review.merge_claims.length,
        unknown: [...review.move_claims.map(m => m.claim), ...review.merge_claims.flatMap(m => [m.from, m.into])].filter(x => !ids.has(x)).length, ...usage(cost) };
    });
    const order = jobs.map((run, i) => ({ run, model: versions[i % 2] }));
    let stop = false;
    await Promise.all([0, 1].map(async () => {
      while (order.length && !stop) {
        const { run, model } = order.shift();
        const t0 = Date.now();
        try {
          const done = await run();
          results.push({ model, ms: Date.now() - t0, ...done });
        } catch (e) {
          results.push({ model, ms: Date.now() - t0, error: e.message });
          if (e.limitUntil) stop = true;
        }
        const last = results.at(-1);
        console.log(`${last.model} ${last.kind ?? ''} ${last.id ?? ''} ${last.verdict ?? ''} ${last.error ?? ''} ${Math.round(last.ms / 1000)} s`);
      }
    }));
    const mean = (xs, key) => xs.length ? xs.reduce((n, x) => n + x[key], 0) / xs.length : null;
    const summary = versions.map(model => {
      const checks = results.filter(r => r.model === model && r.kind === 'Faktencheck');
      return { model, checks: checks.length, wieGespeichert: checks.filter(c => c.verdict === c.saved).length,
        suchen: mean(checks, 'searches'), abrufe: mean(checks, 'fetches'), sekunden: mean(checks, 'ms') / 1000, listUsd: mean(checks, 'listUsd'),
        fehler: results.filter(r => r.model === model && r.error).length };
    });
    const pairs = claims.map(c => versions.map(m => results.find(r => r.id === c.id && r.model === m && r.kind === 'Faktencheck')));
    const same = pairs.filter(([a, b]) => a && b && a.verdict === b.verdict).length;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ versions, at: new Date().toISOString(), summary, same, results }, null, 2), { mode: 0o600 });
    console.table(summary);
    console.table(results.filter(r => r.kind === 'Gliederungsprüfung').map(({ tokens, searches, fetches, kind, ...r }) => r));
    console.log(`${same} von ${claims.length} Urteilen gleich. Einzelheiten: ${out}`);
  } finally {
    process.chdir(root);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
