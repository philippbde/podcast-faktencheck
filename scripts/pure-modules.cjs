// Reine Module aus lib/ (ohne Daten- oder Netzzugriff) laufen in Tests und Messskripten immer im Original.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('./typescript.cjs');

const PURE = new Set(['models', 'decisions', 'decision-questions', 'check-rule', 'checklevels']);
const cache = new Map();

/** Wie `require`, kennt aber zusätzlich „./models“ oder „@/lib/models“. */
module.exports = function requirePure(name) {
  const base = /^(?:\.\/|@\/lib\/)([\w-]+)$/.exec(name)?.[1];
  if (base === 'tree') return load('tree');
  return base && PURE.has(base) ? load(base) : require(name);
};

function load(base) {
  if (cache.has(base)) return cache.get(base);
  const exports = {};
  cache.set(base, exports);
  const file = path.join(__dirname, '../lib', base + '.ts');
  new Function('exports', 'require', ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText)(exports, module.exports);
  return exports;
}
