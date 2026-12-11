const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const path = require("node:path");
const { createInterface } = require("node:readline");
const { test } = require("node:test");
const { WebSocket, WebSocketServer } = require("ws");

test("the relay requires the original browser origin and forwards a single recording", { timeout: 5000 }, async (t) => {
  const upstream = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  t.after(() => upstream.close());
  await once(upstream, "listening");
  upstream.on("connection", (peer) => {
    peer.on("message", (data, binary) => {
      if (binary) peer.send(JSON.stringify({ audio: data.toString() }));
      else if (data.toString() === '{"type":"CloseStream"}') peer.close(1000);
    });
  });
  const relay = spawn(process.execPath, [path.join(__dirname, "../scripts/live-relay.cjs")], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const exited = once(relay, "exit");
  t.after(() => relay.kill());
  const output = createInterface({ input: relay.stdout });
  const origin = "http://localhost:3000";
  relay.stdin.end(JSON.stringify({
    key: "private-server-key", upstreamUrl: `ws://127.0.0.1:${upstream.address().port}`, origin,
  }));
  const [line] = await once(output, "line");
  const { url } = JSON.parse(line);
  assert.ok(!line.includes("private-server-key"));

  const stranger = new WebSocket(url, { origin: "http://localhost:3001" });
  const [denial] = await once(stranger, "error");
  assert.match(denial.message, /403/);
  assert.equal(upstream.clients.size, 0);

  const client = new WebSocket(url, { origin });
  t.after(() => client.terminate());
  await once(client, "open");
  const message = once(client, "message");
  client.send(Buffer.from("audio bytes"));
  assert.deepEqual(JSON.parse((await message)[0].toString()), { audio: "audio bytes" });

  const reuse = new WebSocket(url, { origin });
  await once(reuse, "error");

  const closed = once(client, "close");
  client.send('{"type":"CloseStream"}');
  assert.equal((await closed)[0], 1000);
  assert.equal((await exited)[0], 0);
});
