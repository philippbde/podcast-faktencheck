const { createServer } = require("node:http");
const { randomBytes } = require("node:crypto");
const { WebSocket, WebSocketServer } = require("ws");

async function main() {
  // stdin is private to the parent and child. The API key never appears in argv or the browser.
  let config = "";
  for await (const chunk of process.stdin) config += chunk;
  const { key, upstreamUrl, origin } = JSON.parse(config);
  const ticket = "/" + randomBytes(32).toString("base64url");
  const server = createServer((_req, res) => res.writeHead(404).end());
  const downstream = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
  const expiry = setTimeout(() => server.close(), 30_000);
  let claimed = false;

  server.on("upgrade", (req, stream, head) => {
    if (claimed || req.url !== ticket || req.headers.origin !== origin) {
      stream.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    claimed = true;
    clearTimeout(expiry);
    server.close();

    const upstream = new WebSocket(upstreamUrl, ["token", key], { handshakeTimeout: 5000 });
    const abort = () => upstream.terminate();
    stream.once("error", abort);
    stream.once("close", abort);
    upstream.on("error", () => {});
    upstream.once("close", (code) => {
      if (!stream.destroyed) stream.end(code === 1006 ? "HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n" : undefined);
    });

    upstream.once("open", () => {
      upstream.removeAllListeners("close");
      downstream.handleUpgrade(req, stream, head, (client) => {
        stream.removeListener("error", abort);
        stream.removeListener("close", abort);
        const forward = (from, to) => from.on("message", (data, binary) => {
          if (to.readyState !== WebSocket.OPEN) return;
          if (to.bufferedAmount > 4 * 1024 * 1024) {
            from.close(1011);
            to.close(1011);
            return;
          }
          to.send(data, { binary }, (error) => { if (error) to.terminate(); });
        });
        forward(client, upstream);
        forward(upstream, client);
        client.on("error", () => {});
        client.once("close", abort);
        upstream.once("close", (code) => {
          // A status-less close is also used after a successful CloseStream.
          client.close(code === 1005 ? 1000 : code === 1006 ? 1011 : code);
        });
      });
      if (!downstream.clients.size) upstream.terminate();
    });
  });
  server.once("error", () => process.exit(1));
  server.listen(0, "127.0.0.1", () => process.stdout.write(JSON.stringify({
    url: `ws://127.0.0.1:${server.address().port}${ticket}`,
  }) + "\n"));
}

main().catch(() => process.exit(1));
