const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('../scripts/typescript.cjs');

function setup() {
  let now = 0, next = 0;
  const timers = new Map(), sources = [], snapshots = [], ops = [], connected = [];
  class EventSource {
    listeners = {};
    closed = false;
    constructor(url) { this.url = url; sources.push(this); }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    close() { this.closed = true; }
    emit(name, data) { this.listeners[name]?.({ data: JSON.stringify(data) }); }
  }
  const context = {
    exports: {}, EventSource,
    setTimeout(fn, delay) { const id = ++next; timers.set(id, { fn, at: now + delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../lib/session-events.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context);
  const stop = context.exports.connectSessionEvents('test', {
    snapshot: value => snapshots.push(value), op: value => ops.push(value), connected: value => connected.push(value),
  });
  function advance(ms) {
    const end = now + ms;
    for (;;) {
      const due = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]); now = due[1].at; due[1].fn();
    }
    now = end;
  }
  return { sources, snapshots, ops, connected, advance, stop, timers };
}

test('retries failed connections through a restart and loads a fresh snapshot', () => {
  const s = setup();
  s.sources[0].onerror();
  assert.equal(s.sources[0].closed, true);
  s.advance(1000);
  s.sources[1].onerror();
  s.advance(2000);
  s.sources[2].emit('snapshot', { session: { id: 'test', title: 'Recovered' } });
  assert.equal(s.snapshots[0].session.title, 'Recovered');
  assert.equal(s.connected.at(-1), true);
  // Delayed events from the old stream must not overwrite recovered state.
  s.sources[0].emit('snapshot', { session: { title: 'Old' } });
  s.sources[0].emit('op', { type: 'old' });
  assert.equal(s.snapshots.length, 1);
  assert.equal(s.ops.length, 0);
  s.sources[2].emit('op', { type: 'new' });
  assert.equal(s.ops[0].type, 'new');
  s.sources[2].onerror();
  s.advance(1000);
  assert.equal(s.sources.length, 4, 'successful recovery resets retry delay');
  s.stop();
});

test('reconnects when the initial snapshot never arrives', () => {
  const s = setup();
  s.advance(15000);
  assert.equal(s.sources[0].closed, true);
  s.advance(1000);
  assert.equal(s.sources.length, 2);
  s.stop();
});

test('heartbeats keep idle sessions alive; a silent stream is replaced', () => {
  const s = setup();
  s.sources[0].emit('snapshot', {});
  for (let i = 0; i < 4; i++) {
    s.advance(25000);
    s.sources[0].emit('ping', 1);
  }
  assert.equal(s.sources.length, 1);
  assert.equal(s.sources[0].closed, false);
  s.advance(60000);
  assert.equal(s.sources[0].closed, true);
  assert.equal(s.connected.at(-1), false);
  s.advance(1000);
  assert.equal(s.sources.length, 2);
  s.stop();
});

test('unmount cancels pending retries and ignores late events', () => {
  const s = setup();
  s.sources[0].onerror();
  s.stop();
  s.sources[0].emit('snapshot', {});
  s.sources[0].onerror();
  s.advance(60000);
  assert.equal(s.sources.length, 1);
  assert.equal(s.snapshots.length, 0);
  assert.equal(s.timers.size, 0);
});
