// Local, opt-in comparison on saved podcast claims. Only --run sends model requests, through the selected billing path.
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const Anthropic = require('@anthropic-ai/sdk').default;
const { HAIKU, SONNET } = require('./pure-modules.cjs')('./models');
const root = path.join(__dirname, '..');

const supported = [
  '2965uq69', '17zx23bd', '5if5kguw', '2yufs8b2', '4an7wphb', '512nfpzv',
  'mb04o4gt', 'ui4j93u4', 'mk08e099', 'k6gnekcx', 'o6vpvfs6', 'gxsfoy1n',
  'igeewcsr', '6j5sw0fu', '9g4jgp00', 'r4z7p9ci',
];
const needsResearch = [
  '02k14dap', 'v6rmivnt', '37r51yjw', '6xzcaw7k', 'ekmbllmy', 'f5m3zb6w',
  'j4vy4vgn', 'af737orm', '44whh1jr', '8bl4p209', '2iyuj6d9', '3t6lkxn6',
];
// Original expectations from before the model run. On inspection, the Twilio
// variant is ambiguous: one February close does not exclude other prices that
// month. Keep its original label visible in the raw score for reproducibility.
const changes = [
  ['17zx23bd', '443 Dollar', '343 Dollar'], ['5if5kguw', '99 US-Dollar', '199 US-Dollar'],
  ['4an7wphb', '15,7 Milliarden', '15,7 Millionen'], ['512nfpzv', 'fast doppelt', 'fast dreimal'],
  ['ui4j93u4', '20 Milliarden', '30 Milliarden'], ['k6gnekcx', '47 der 120', '57 der 120'],
  ['9g4jgp00', 'verloren gegangen', 'hinzugekommen'], ['r4z7p9ci', 'fiel', 'stieg'],
];

function corpus(file = path.join(root, 'data/app.db')) {
  const db = new DatabaseSync(file, { readOnly: true });
  const row = db.prepare('SELECT text, sources FROM claims WHERE id = ?');
  function item(id, expected, edit) {
    const saved = row.get('c_' + id);
    if (!saved) throw Error('Gespeicherter Testfall fehlt: c_' + id);
    const { title, snippet } = JSON.parse(saved.sources)[0];
    if (!title || !snippet || (edit && !saved.text.includes(edit[0]))) throw Error('Testfall geändert: ' + id);
    return { id, expected, claim: edit ? saved.text.replace(...edit) : saved.text, title, snippet };
  }
  try {
    const cases = [...supported.map(id => item(id, 'belegt')), ...needsResearch.map(id => item(id, 'weiter')),
      ...changes.map(([id, ...edit]) => item(id, 'widerlegt', edit))];
    // Deterministic shuffle. Identifiers and gold decisions never enter the prompt.
    let seed = 41;
    for (let i = cases.length - 1; i > 0; i--) {
      seed = (seed * 16807) % 2147483647;
      const j = seed % (i + 1);
      [cases[i], cases[j]] = [cases[j], cases[i]];
    }
    return cases;
  } finally { db.close(); }
}

const prompt = 'Prüfe für jede Aussage ausschließlich, was Titel und Belegstelle dieses Falls hergeben. Nutze kein Vorwissen und keine anderen Fälle. belegt = alle wesentlichen Teile ausdrücklich gestützt, übliche Rundung zulässig. widerlegt = die Stelle widerspricht einem wesentlichen Teil ausdrücklich, bei gleicher Bezugsgröße und gleichem Zeitraum. weiter = Belege fehlen, z. B. andere Firma, andere Einheit, fehlender Teil oder ungeklärter Stichtag. Antworte nur mit einem JSON-Array von Objekten mit nr, urteil und zitat. Für belegt und widerlegt gib als zitat eine entscheidende wörtliche Teilstelle aus Belegstelle an, für weiter einen leeren String.';
const models = [
  { id: HAIKU, input: 0.1, output: 0.5 },
  { id: SONNET, input: 2, output: 10 },
];

async function main() {
  const cases = corpus();
  if (!process.argv.includes('--run')) {
    console.log(cases.length + ' lokale Testfälle bereit. Mit --run werden beide Modelle über den ausgewählten Zugang verglichen.');
    return;
  }
  const settings = JSON.parse(fs.readFileSync(path.join(root, 'data/settings.json'), 'utf8'));
  const subscription = settings.useSubscription ?? true;
  const runClaudeCli = subscription ? (await import('../lib/claude-cli.ts')).runClaudeCli : null;
  const client = subscription ? null : new Anthropic({ apiKey: settings.anthropicKey || process.env.ANTHROPIC_API_KEY, maxRetries: 0, timeout: 60000 });
  for (const model of models) {
    let input = 0, output = 0, aboTokens = 0, ok = 0, falseDecisions = 0, deferred = 0;
    const mistakes = [];
    for (let i = 0; i < cases.length; i += 12) {
      const group = cases.slice(i, i + 12);
      const payload = group.map((c, j) => ({ nr: j + 1, aussage: c.claim, titel: c.title, belegstelle: c.snippet }));
      let text, complete;
      if (subscription) {
        const run = await runClaudeCli({ model: model.id, tools: [], effort: 'low', maxTurns: 1,
          timeoutMs: 120000, system: prompt, prompt: JSON.stringify(payload) });
        text = run.text.trim();
        complete = true;
        aboTokens += run.cost.reduce((n, m) => n + m.tokens, 0);
      } else {
        const res = await client.messages.create({
          model: model.id, max_tokens: 2000, output_config: { effort: 'low' }, system: prompt,
          messages: [{ role: 'user', content: JSON.stringify(payload) }],
        });
        input += res.usage.input_tokens;
        output += res.usage.output_tokens;
        text = res.content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
        complete = res.stop_reason === 'end_turn';
      }
      let answers = [];
      try { answers = JSON.parse(text.replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\s*\x60{3}$/, '')); } catch {}
      for (const [j, c] of group.entries()) {
        const matches = Array.isArray(answers) ? answers.filter(a => a?.nr === j + 1) : [];
        const answer = matches.length === 1 && complete ? matches[0] : {};
        const label = answer.urteil;
        const quoteOk = typeof answer.zitat === 'string' && answer.zitat.trim() && c.snippet.includes(answer.zitat.trim());
        const valid = label === 'weiter' || (['belegt','widerlegt'].includes(label) && quoteOk);
        if (valid && label === c.expected) ok++;
        else mistakes.push({ id: c.id, expected: c.expected, actual: label ?? null, quote: answer.zitat, valid: !!valid });
        if (valid && label !== 'weiter' && label !== c.expected) falseDecisions++;
        if (!valid || label === 'weiter') deferred++;
      }
    }
    console.log(JSON.stringify({ model: model.id, cases: cases.length, ok, falseDecisions, deferred,
      ...(subscription ? { aboTokens } : { input, output, usd: (input * model.input + output * model.output) / 1e6 }), mistakes }, null, 2));
  }
}
module.exports = { corpus };
if (require.main === module) main().catch(e => { console.error('Vergleich abgebrochen:', e.status ?? '', e.error?.error?.message ?? e.message); process.exitCode = 1; });
