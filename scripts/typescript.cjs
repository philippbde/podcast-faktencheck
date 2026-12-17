const { API, JsxEmit, ModuleKind, ScriptTarget } = require('typescript/sync');

// Share one compiler process across all transpilation calls in this worker.
const compiler = new API();
process.once('exit', () => compiler.close());

module.exports = {
  JsxEmit,
  ModuleKind,
  ScriptTarget,
  transpileModule: (source, options) => compiler.transpileModule(source, options),
};
