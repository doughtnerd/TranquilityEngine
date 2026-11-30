// The Node WebSocket transport's listening edges (ADR 0035, 0067, 0489): the URL it reports reaches its own path, and
// a transport closed while its server is still binding settles its listen (closing an unbound server cancelled the
// bind, so neither "listening" nor "error" came and listen hung) and leaves no port held.
import { createServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createTransport, type Transport, type TransportEvent } from "../engine/net/Transport";
import { WebSocketTransport } from "../engine/net/transport/websocket";
import type { ListenAddress } from "./websocketServer";
import "./websocketServer"; // registers the Node "websocket" transport, which can listen

type NodeWebSocketTransport = Transport & { readonly address: ListenAddress | null };

const open: Transport[] = [];
afterEach(() => {
  for (const t of open.splice(0)) t.close();
});

function server(): NodeWebSocketTransport {
  const t = createTransport("websocket", {}) as NodeWebSocketTransport;
  open.push(t);
  return t;
}

async function pollUntil(transports: Transport[], done: (events: TransportEvent[][]) => boolean): Promise<TransportEvent[][]> {
  const events: TransportEvent[][] = transports.map(() => []);
  const deadline = Date.now() + 3000;
  for (;;) {
    transports.forEach((t, i) => events[i].push(...t.poll()));
    if (done(events) || Date.now() > deadline) return events;
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A port nothing is listening on right now. */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((r) => probe.close(() => r()));
  return port;
}

/** Whether a plain TCP server can bind `port` on `host` now. */
async function canBind(port: number, host: string): Promise<boolean> {
  const probe = createServer();
  const ok = await new Promise<boolean>((r) => {
    probe.once("error", () => r(false));
    probe.listen(port, host, () => r(true));
  });
  if (ok) await new Promise<void>((r) => probe.close(() => r()));
  return ok;
}

describe("the Node WebSocket transport", () => {
  it("reports a URL that reaches a path holding ? and #", async () => {
    const s = server();
    await s.listen("ws://127.0.0.1:0/room%3F1%23a"); // the path "/room?1#a"
    expect(s.address!.path).toBe("/room?1#a");
    const c = new WebSocketTransport();
    open.push(c);
    c.connect(s.address!.url);
    const [se, ce] = await pollUntil([s, c], ([a, b]) => a.some((e) => e.kind === "open") && b.some((e) => e.kind === "open"));
    expect(ce.map((e) => e.kind)).toContain("open");
    expect(se.map((e) => e.kind)).toContain("open");
  });

  it("settles listen and frees the port when closed while its server is still binding", async () => {
    const port = await freePort();
    const s = server();
    const listening = s.listen(`ws://localhost:${port}`).catch(() => {}); // a named host binds after a lookup
    s.close();
    await listening;
    await new Promise((r) => setTimeout(r, 100));
    expect(await canBind(port, "localhost")).toBe(true);
  });
});
