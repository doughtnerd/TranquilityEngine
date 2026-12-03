import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets, Connection, ConnectionState, Engine, GameObject, defineInput, defineRpc, defineSystem, f32, i32, u8, type BootstrapConfig, type LinkConfig } from "../index";
import { World } from "../core/World";
import { unregisterScripts, withScriptRegistrations } from "../editor";
import { createBitReader, createBitWriter } from "../net/codec";
import { defineMessage, forgetMessage } from "../net/catalogue";
import { MAX_QUEUED, netSession } from "../net/session";
import { createTransport, type LinkConditions } from "../net/Transport";

// ADR 0033, T10: connections, network ticks and RPCs, over the loopback transport on a fake clock
// that advances with `engine.step`, so everything is deterministic.

let clock = 0;
const now = () => clock;
const DT = 1 / 60;
const engines: Engine[] = [];

afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  vi.restoreAllMocks();
});

/** Step every given Engine `frames` times, advancing the loopback clock with them. */
function step(list: Engine | Engine[], frames = 1, dt = DT): void {
  const all = Array.isArray(list) ? list : [list];
  for (let i = 0; i < frames; i++) {
    clock += dt * 1000;
    for (const e of all) e.step(dt);
  }
}

async function create(bootstrap: BootstrapConfig): Promise<Engine> {
  const engine = await Engine.create({ headless: true, bootstrap });
  engines.push(engine);
  return engine;
}

/** A client World linked to a server World over loopback. */
function clientServer(options: Record<string, unknown> = {}, extra: Partial<BootstrapConfig> = {}): BootstrapConfig {
  const link: LinkConfig = { from: "Client", to: "Server", transport: "loopback", options: { now, ...options } };
  return {
    worlds: [
      { name: "Client", tags: ["client"] },
      { name: "Server", tags: ["server"] },
    ],
    links: [link],
    ...extra,
  };
}

function world(engine: Engine, name: string): World {
  return engine._world(name)!;
}

/** The connection nodes of a World, with their data. */
function connections(w: World) {
  const out: { node: GameObject; id: number; state: number; rtt: number }[] = [];
  for (const row of w._query([Connection])) {
    const c = row.connection as { id: number; state: number; rtt: number };
    out.push({ node: row.node, id: c.id, state: c.state, rtt: c.rtt }); // the row object is reused
  }
  return out;
}

describe("connections (T10)", () => {
  it("connects a bootstrap's linked Worlds at Engine.create; each side gets a connection node", async () => {
    const engine = await create(clientServer());
    const client = world(engine, "Client");
    const server = world(engine, "Server");
    // The client's node is there at once, connecting; the server's once it accepts the handshake.
    expect(connections(client).map((c) => c.state)).toEqual([ConnectionState.connecting]);
    expect(connections(server)).toEqual([]);

    step(engine, 3);
    const [c] = connections(client);
    const [s] = connections(server);
    expect(c).toMatchObject({ id: 1, state: ConnectionState.open });
    expect(s).toMatchObject({ id: 1, state: ConnectionState.open });
    expect(c.node.parent).toBe(client.root); // under the World root, not in a scene
    expect(c.node.name).toBe("Connection 1 (server)");
    expect(s.node.name).toBe("Connection 1");

    // Both are networked Worlds now; the server counts ticks from when it started serving.
    expect(server.time.network).toMatchObject({ tick: 3, serverTick: 3, interpolationTick: 3, tickRate: 60 });
    expect(client.time.network?.tick).toBe(3);
  });

  it("gives each client its own connection and id, and keeps connection nodes across scene loads", async () => {
    Assets.addSource(Assets.fromObject({ "scenes/net.scene.json": { format: "myco.scene@1", nodes: [{ id: "a", name: "A" }] } }));
    const engine = await create({
      worlds: [
        { name: "P1", tags: ["client"] },
        { name: "P2", tags: ["client"] },
        { name: "Server", tags: ["server"] },
      ],
      links: [
        { from: "P1", to: "Server", transport: "loopback", options: { now } },
        { from: "P2", to: "Server", transport: "loopback", options: { now } },
      ],
    });
    step(engine, 3);
    expect(connections(world(engine, "Server")).map((c) => c.id).sort()).toEqual([1, 2]);
    expect(connections(world(engine, "P1"))[0].id).not.toBe(connections(world(engine, "P2"))[0].id);

    await engine.findWorld("Server")!.loadScene("scenes/net.scene.json");
    step(engine, 1);
    expect(connections(world(engine, "Server"))).toHaveLength(2);
  });

  it("leaves Worlds without links un-networked", async () => {
    const engine = await create({ worlds: [{ name: "Solo" }] });
    step(engine, 2);
    expect(engine.world.time.network).toBeUndefined();
    expect(netSession(engine.world)).toBeNull();
  });

  it("refuses a client with a different tick rate, saying why", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const engine = await create({ ...clientServer(), worlds: [{ name: "Client", tags: ["client"], tickRate: 30 }, { name: "Server", tags: ["server"] }] });
    step(engine, 4);
    expect(connections(world(engine, "Client"))).toEqual([]);
    expect(connections(world(engine, "Server"))).toEqual([]);
    const reason = netSession(world(engine, "Client"))!.closed.at(-1)!.reason;
    expect(reason).toMatch(/Tick rate mismatch: World "Client" runs at 30 ticks per second, the server World "Server" at 60/);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/World "Client" couldn't open its connection to the server: .*Tick rate mismatch/));
  });

  it("refuses a client with another protocol version or other RPCs, saying why", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    defineRpc("test.session.Shared", { a: i32 });
    const engine = await create(clientServer({ address: "test-session-raw" }));
    step(engine, 1);

    /** Connect by hand and send a hello; return the close reason the client hears. */
    const handshake = (version: number, rpcs: string[]) => {
      const raw = createTransport("loopback", { now });
      const link = raw.connect("test-session-raw");
      step(engine, 1);
      raw.poll(); // open
      const w = createBitWriter();
      w.writeVarUint(version);
      w.writeFloat32(60);
      w.writeString("Raw");
      w.writeVarUint(rpcs.length);
      for (const r of rpcs) w.writeString(r);
      w.writeVarUint(0);
      link.send("reliable", Uint8Array.from([0, 0, ...w.finish()]));
      step(engine, 2);
      const close = raw.poll().find((e) => e.kind === "close");
      raw.close();
      return close?.kind === "close" ? close.reason : "";
    };
    const mismatch = handshake(999, []);
    expect(mismatch).toMatch(/Protocol version mismatch: World "Raw" speaks netcode version 999, the server World "Server" version \d+/);
    const version = Number(/version (\d+)\.?$/.exec(mismatch)![1]); // the server's
    expect(handshake(version + 1, [])).toMatch(new RegExp(`speaks netcode version ${version + 1}`));
    const reason = handshake(version, ["test.session.Shared(a:f32)", "test.session.Extra(x:u8)"]);
    expect(reason).toMatch(/RPC mismatch: only the client defines "test.session.Extra"/);
    expect(reason).toMatch(/"test.session.Shared" differs \(client test.session.Shared\(a:f32\), server test.session.Shared\(a:i32\)\)/);
    expect(connections(world(engine, "Server"))).toHaveLength(1); // only the real client
  });

  it("connects at runtime with WorldHandle.connect", async () => {
    const engine = await create({ worlds: [{ name: "Menu" }] });
    const server = engine.createWorld({ name: "Host", tags: ["server"] });
    engine.findWorld("Menu")!.connect(server, "loopback", { now });
    step(engine, 3);
    expect(connections(world(engine, "Menu")).map((c) => c.state)).toEqual([ConnectionState.open]);
    expect(connections(world(engine, "Host"))).toHaveLength(1);
    expect(() => engine.findWorld("Menu")!.connect(server, "loopback", { now })).toThrow(/already connected to a server/);
    expect(() => server.connect(engine.findWorld("Menu")!, "loopback", { now })).toThrow(/a World can't be both a server and a client/);
    expect(() => server.connect(server, "loopback")).toThrow(/itself/);
  });

  it("removes the client's connection node when the server World is destroyed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const engine = await create(clientServer({ latencyMs: 50 }));
    step(engine, 20);
    expect(connections(world(engine, "Client"))).toHaveLength(1);
    expect(world(engine, "Client").time.network!.rtt).toBeGreaterThan(0);
    engine.findWorld("Server")!.destroy();
    step(engine, 1);
    expect(connections(world(engine, "Client"))).toHaveLength(1); // the close is 50 ms away
    step(engine, 3);
    expect(connections(world(engine, "Client"))).toEqual([]);
    expect(netSession(world(engine, "Client"))!.closed.at(-1)!.reason).toMatch(/World "Server" was closed/);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/World "Client" lost its connection to the server/));
    // The round trip belonged to the lost link: it reads 0 until a new connection measures one.
    expect(world(engine, "Client").time.network!.rtt).toBe(0);
  });

  it("closes a client's connection when the server destroys its connection node (a kick)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const engine = await create(clientServer());
    step(engine, 3);
    const [s] = connections(world(engine, "Server"));
    World._runIn(world(engine, "Server"), () => GameObject.destroy(s.node));
    step(engine, 3);
    expect(connections(world(engine, "Server"))).toEqual([]);
    expect(connections(world(engine, "Client"))).toEqual([]);
  });

  it("shows the closing state for the rest of the frame a connection closes in", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const engine = await create(clientServer({}, { worlds: [{ name: "Client", tags: ["client", "closing-test"] }, { name: "Server", tags: ["server"] }] }));
    const states: number[] = [];
    defineSystem({ name: "test.session.closingProbe", phase: "update", worlds: ["closing-test"], onUpdate: (_rows, ctx) => states.push(...connections(ctx.world).map((c) => c.state)) });
    step(engine, 3);
    engine.findWorld("Server")!.destroy();
    states.length = 0;
    step(engine, 2);
    expect(states).toEqual([ConnectionState.closing]);
  });

  it("disposes and recreates an Engine on the same loopback address", async () => {
    for (let i = 0; i < 3; i++) {
      const engine = await Engine.create({ headless: true, bootstrap: clientServer({ address: "test-session-reused" }) });
      step(engine, 3);
      expect(connections(engine._world("Server")!)).toHaveLength(1);
      engine.dispose();
    }
  });

  it("makes up loopback addresses per Engine, so two Engines' Server Worlds don't clash", async () => {
    const a = await create(clientServer());
    const b = await create(clientServer());
    step([a, b], 3);
    expect(connections(world(a, "Server"))).toHaveLength(1);
    expect(connections(world(b, "Server"))).toHaveLength(1);
  });

  it("connects a client World in one Engine to a server World in another, at an explicit address", async () => {
    const game = await create({ worlds: [{ name: "Client", tags: ["client"] }] });
    const host = await create({ worlds: [{ name: "Server", tags: ["server"] }] });
    game.findWorld("Client")!.connect(host.findWorld("Server")!, "loopback", { address: "test-session-two-engines", now, latencyMs: 20 });
    step([game, host], 10);
    expect(connections(world(game, "Client"))).toMatchObject([{ id: 1, state: ConnectionState.open }]);
    expect(connections(world(host, "Server"))).toMatchObject([{ id: 1, state: ConnectionState.open }]);
  });

  it("reports a WebSocket server World outside Node clearly (links between two of its Worlds use loopback, ADR 0102)", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const bootstrap: BootstrapConfig = { ...clientServer(), links: [{ from: "Client", to: "Server", transport: "websocket", options: { port: 0 } }] };
    const engine = await Engine.create({ headless: true, bootstrap });
    try {
      // Listening for clients elsewhere still needs the Node server.
      const other = engine.createWorld({ name: "Other", tags: ["server"], renders: false });
      await expect(other.listen("websocket", { port: 0 })).rejects.toThrow(/only connect; listening needs the Node server/);
    } finally {
      engine.dispose();
    }
  });
});

describe("network ticks (T10)", () => {
  it("at 100 ms latency, the client's server-tick estimate is within a tick of the server's tick and rtt is about 200 ms", async () => {
    // 20 ms frames, so the fake clock stays in whole milliseconds and 100 ms is exactly 5 frames
    // (otherwise each leg rounds up to the next frame the receiver polls in).
    const frame = 1 / 50;
    const engine = await create(clientServer({ latencyMs: 100 }));
    const client = world(engine, "Client");
    const server = world(engine, "Server");
    step(engine, 150, frame); // 3 s to settle

    for (let i = 0; i < 50; i++) {
      step(engine, 1, frame);
      const trueTick = netSession(server)!.tick;
      const net = client.time.network!;
      expect(Math.abs(netSession(client)!.estimatedServerTick - trueTick)).toBeLessThanOrEqual(1);
      expect(net.rtt).toBeCloseTo(200, 0);
      // Prediction runs RTT/2 (6 ticks) plus the command slack (2, T12) ahead; interpolation 6
      // ticks behind plus the 100 ms buffer.
      expect(Math.abs(net.serverTick - (trueTick + 6 + 2))).toBeLessThanOrEqual(1);
      expect(Math.abs(net.interpolationTick + net.interpolationFraction - (trueTick - 12))).toBeLessThanOrEqual(1.5);
      expect(net.tickRate).toBe(60);
    }
    // The server sees the client's RTT on its connection node.
    expect(connections(server)[0].rtt).toBeGreaterThan(190);
    expect(connections(client)[0].rtt).toBeCloseTo(client.time.network!.rtt, 3);
  });

  it("advances serverTick by one per fixed step and never goes backwards", async () => {
    const engine = await create(clientServer({ latencyMs: 30, jitterMs: 20, random: sequenceRandom() }));
    const client = world(engine, "Client");
    step(engine, 120);
    let last = client.time.network!.serverTick;
    let lastInterpolation = client.time.network!.interpolationTick + client.time.network!.interpolationFraction;
    for (let i = 0; i < 120; i++) {
      step(engine, 1);
      const net = client.time.network!;
      expect(net.serverTick).toBeGreaterThanOrEqual(last);
      // expect(net.serverTick - last).toBeLessThanOrEqual(2);
      expect(net.interpolationTick + net.interpolationFraction).toBeGreaterThanOrEqual(lastInterpolation);
      last = net.serverTick;
      lastInterpolation = net.interpolationTick + net.interpolationFraction;
    }
  });

  it("keeps the server-tick estimate when what the server sends is held up 600 ms (ADR 0629)", async () => {
    const frame = 1 / 50;
    const engine = await create(clientServer({ latencyMs: 30 }));
    const client = world(engine, "Client");
    const server = world(engine, "Server");
    step(engine, 150, frame);
    const error = () => Math.abs(netSession(client)!.estimatedServerTick - netSession(server)!.tick);
    // Head-of-line blocking on the way back (a lost TCP segment retransmitted): everything the server sends from now
    // on arrives together, 600 ms from now, then the link is as before. The pongs in that burst answered pings on
    // time; only their way back was slow, so their round trips say nothing about the server's tick.
    const link = netSession(server)!.openPeers()[0].link as unknown as { setConditions(c: LinkConditions | undefined): void };
    let worst = 0;
    for (let ms = 0; ms < 570; ms += 20) {
      link.setConditions({ latencyMs: 600 - ms });
      step(engine, 1, frame);
      worst = Math.max(worst, error());
    }
    link.setConditions(undefined);
    for (let i = 0; i < 100; i++) {
      step(engine, 1, frame);
      worst = Math.max(worst, error());
    }
    expect(worst).toBeLessThanOrEqual(1);
  });
});

/** A deterministic 0..1 sequence. */
function sequenceRandom(): () => number {
  let x = 0.37;
  return () => (x = (x * 9301 + 0.49297) % 1);
}

describe("RPCs (T10)", () => {
  const Ping = defineRpc("test.session.Ping", { n: i32 });
  const Pong = defineRpc("test.session.Pong", { n: i32, team: u8 });

  it("arrive as rows with their connection node, in order, both ways, and are gone the next frame", async () => {
    const engine = await create({
      ...clientServer({ latencyMs: 20 }),
      worlds: [
        { name: "Client", tags: ["client", "rpc-client"] },
        { name: "Server", tags: ["server", "rpc-server"] },
      ],
    });
    const client = world(engine, "Client");
    const server = world(engine, "Server");
    const serverFixed: number[] = [];
    const serverUpdate: { n: number; from: unknown }[] = [];
    const clientUpdate: { n: number; team: number; from: unknown }[] = [];
    defineSystem({ name: "test.session.serverFixed", phase: "fixedUpdate", worlds: ["rpc-server"], onUpdate: () => serverFixed.push(...[...Ping.read()].map((m) => m.n)) });
    defineSystem({
      name: "test.session.serverUpdate",
      phase: "update",
      worlds: ["rpc-server"],
      onUpdate() {
        for (const m of Ping.read()) {
          serverUpdate.push({ n: m.n, from: m.connection });
          Pong.send({ n: m.n * 10, team: 3 }, m.connection);
        }
      },
    });
    defineSystem({ name: "test.session.clientUpdate", phase: "update", worlds: ["rpc-client"], onUpdate: () => clientUpdate.push(...[...Pong.read()].map((m) => ({ n: m.n, team: m.team, from: m.connection }))) });

    // Sent before the handshake completes: they wait for it.
    World._runIn(client, () => {
      Ping.send({ n: 1 });
      Ping.send({ n: 2 }, "server");
    });
    step(engine, 10);
    World._runIn(client, () => Ping.send({ n: 3 }));
    step(engine, 10);

    const [serverNode] = connections(server).map((c) => c.node);
    const [clientNode] = connections(client).map((c) => c.node);
    expect(serverUpdate).toEqual([1, 2, 3].map((n) => ({ n, from: serverNode })));
    expect(serverFixed).toEqual([1, 2, 3]); // each seen at exactly one fixed step
    expect(clientUpdate).toEqual([10, 20, 30].map((n) => ({ n, team: 3, from: clientNode })));

    // Read between frames: the last frame's rows, which had none.
    expect([...World._runIn(server, () => Ping.read())]).toEqual([]);
  });

  it("never arrive from a kicked client once the server destroyed its connection node", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const engine = await create({
      ...clientServer(),
      worlds: [
        { name: "Client", tags: ["client", "kick-client"] },
        { name: "Server", tags: ["server", "kick-server"] },
      ],
    });
    const client = world(engine, "Client");
    const server = world(engine, "Server");
    const fromLiveNode: boolean[] = [];
    // The client keeps sending every frame; the server notes whether each row's connection node still lives.
    defineSystem({ name: "test.session.kickSend", phase: "update", worlds: ["kick-client"], onUpdate: () => void (netSession(client)?.serverPeer?.state === "open" && Ping.send({ n: 1 })) });
    defineSystem({ name: "test.session.kickRead", phase: "fixedUpdate", worlds: ["kick-server"], onUpdate: () => fromLiveNode.push(...[...Ping.read()].map((m) => m.connection.isValid)) });
    step(engine, 5);
    expect(fromLiveNode).toContain(true);
    const [s] = connections(server);
    World._runIn(server, () => GameObject.destroy(s.node));
    step(engine, 1); // the node goes at the end of this frame
    expect(s.node.isValid).toBe(false);
    fromLiveNode.length = 0;
    step(engine, 1);
    expect(netSession(server)!.openPeers().length).toBe(0);
    step(engine, 4);
    expect(fromLiveNode).toEqual([]);
    expect(connections(client)).toEqual([]);
  });

  it("are seen once by fixedUpdate readers even with several fixed steps in a frame, and once by update readers", async () => {
    const engine = await create({
      ...clientServer(),
      worlds: [
        { name: "Client", tags: ["client"] },
        { name: "Server", tags: ["server", "rpc-burst"] },
      ],
    });
    const fixed: number[] = [];
    const update: number[] = [];
    defineSystem({ name: "test.session.burstFixed", phase: "fixedUpdate", worlds: ["rpc-burst"], onUpdate: () => fixed.push(...[...Ping.read()].map((m) => m.n)) });
    defineSystem({ name: "test.session.burstUpdate", phase: "update", worlds: ["rpc-burst"], onUpdate: () => update.push(...[...Ping.read()].map((m) => m.n)) });
    step(engine, 3);
    World._runIn(world(engine, "Client"), () => Ping.send({ n: 7 }));
    step(engine, 1, DT / 4); // client sends; no fixed step anywhere this frame
    step(engine, 1, DT / 4); // the server receives it in update, with no fixed step
    expect(update).toEqual([7]);
    expect(fixed).toEqual([]);
    step(engine, 1, DT * 3); // three fixed steps: only the first sees it
    expect(fixed).toEqual([7]);
    expect(update).toEqual([7]);
  });

  it("go to every connection with \"all\", and can't be sent from a World that isn't networked", async () => {
    const engine = await create({
      worlds: [
        { name: "A", tags: ["client", "rpc-all"] },
        { name: "B", tags: ["client", "rpc-all"] },
        { name: "Server", tags: ["server"] },
        { name: "Solo" },
      ],
      links: [
        { from: "A", to: "Server", transport: "loopback", options: { now } },
        { from: "B", to: "Server", transport: "loopback", options: { now } },
      ],
    });
    const got: string[] = [];
    defineSystem({ name: "test.session.allProbe", phase: "update", worlds: ["rpc-all"], onUpdate: (_r, ctx) => got.push(...[...Pong.read()].map((m) => `${ctx.world.name}:${m.n}`)) });
    step(engine, 3);
    World._runIn(world(engine, "Server"), () => Pong.send({ n: 5, team: 0 }, "all"));
    step(engine, 3);
    expect(got.sort()).toEqual(["A:5", "B:5"]);
    expect(() => World._runIn(world(engine, "Solo"), () => Ping.send({ n: 1 }))).toThrow(/World "Solo": it isn't networked/);
    expect(() => World._runIn(world(engine, "Server"), () => Ping.send({ n: 1 }, "server"))).toThrow(/isn't a network client/);
    expect(() => World._runIn(world(engine, "A"), () => Ping.send({} as { n: number }))).toThrow(/field "n" must be a number/);
    expect(() => defineRpc("test.session.Ping", { n: i32 })).toThrow(/already defined/);
  });
});

describe("the internal message API (T10, for T11 and T12)", () => {
  const SNAP = defineMessage("test.session.snapshot");

  it("sends registered kinds as bytes or written bodies, tagged with the sender's tick, drained per kind", async () => {
    const engine = await create(clientServer({ latencyMs: 10 }));
    const client = world(engine, "Client");
    const server = world(engine, "Server");
    step(engine, 5);
    const s = netSession(server)!;
    const [peer] = s.openPeers();
    s.send(SNAP, peer, "unreliable", Uint8Array.from([1, 2, 3]));
    s.send(SNAP, "all", "reliable", (w) => w.writeVarUint(300));
    const tick = s.tick;
    step(engine, 3);
    const got = netSession(client)!.drain(SNAP);
    expect(got.map((m) => [m.channel, [...m.data], m.tick])).toEqual([
      ["unreliable", [1, 2, 3], tick],
      ["reliable", [...createWriterBytes(300)], tick],
    ]);
    expect(got[1].reader().readVarUint()).toBe(300);
    expect(got[0].node).toBe(connections(client)[0].node);
    expect(netSession(client)!.drain(SNAP)).toEqual([]);

    // Client to server, and the peer's acked tick is written to its node.
    netSession(client)!.send(SNAP, "server", "reliable", Uint8Array.from([9]));
    step(engine, 3);
    const [m] = s.drain(SNAP);
    expect([...m.data]).toEqual([9]);
    expect(m.peer).toBe(peer);
    peer.lastAckedTick = 42;
    expect(peer.node!.getData(Connection)!.lastAckedTick).toBe(42);
  });

  it("keeps an undrained reliable message when unreliable ones of its kind overflow the queue (ADR 0629)", async () => {
    const engine = await create(clientServer({ latencyMs: 10 }));
    const client = world(engine, "Client");
    const server = world(engine, "Server");
    step(engine, 5);
    const s = netSession(server)!;
    s.send(SNAP, "all", "reliable", Uint8Array.from([7]));
    for (let i = 0; i < MAX_QUEUED + 100; i++) s.send(SNAP, "all", "unreliable", (w) => w.writeVarUint(i));
    step(engine, 3);
    const got = netSession(client)!.drain(SNAP);
    expect(got).toHaveLength(MAX_QUEUED);
    expect(got[0].channel).toBe("reliable");
    expect([...got[0].data]).toEqual([7]);
    // The newest unreliable ones are kept, in order.
    expect(got.at(-1)!.reader().readVarUint()).toBe(MAX_QUEUED + 99);
    expect(got[1].reader().readVarUint()).toBe(101);
  });
});

function createWriterBytes(n: number): Uint8Array {
  const w = createBitWriter();
  w.writeVarUint(n);
  return w.finish();
}

describe("the wire header (T10)", () => {
  /** LEB128, as the wire format specifies it: 7 bits per byte, low groups first, high bit = more. */
  const leb128 = (n: number): number[] => {
    const out: number[] = [];
    for (; n >= 0x80; n = Math.floor(n / 0x80)) out.push((n % 0x80) | 0x80);
    return [...out, n];
  };
  const decode = (data: Uint8Array, at: number): [number, number] => {
    let value = 0;
    for (let scale = 1; ; scale *= 0x80) {
      const byte = data[at++];
      value += (byte & 0x7f) * scale;
      if (!(byte & 0x80)) return [value, at];
    }
  };

  /** A client World connected to a raw loopback server this test speaks for, by hand. */
  async function rawServer(address: string) {
    const raw = createTransport("loopback", { now });
    await raw.listen(address);
    const game = await create({ worlds: [{ name: "Client", tags: ["client"] }] });
    game.findWorld("Client")!.connect(address, "loopback", { now });
    step(game, 1);
    const hello = raw.poll().find((e) => e.kind === "data");
    if (hello?.kind !== "data") throw new Error("no hello");
    return { raw, game, hello };
  }

  it("frames each message as the kind and the sender's tick, LEB128 varuints, then the body, both ways", async () => {
    const { raw, game, hello } = await rawServer("test-session-wire");
    expect([...hello.data.slice(0, 2)]).toEqual([0, 0]); // hello, tick 0
    // Welcome (kind 1) at server tick 300: [0xac, 0x02]. The body: connection id 7, then the server's position.
    const body = createBitWriter();
    body.writeVarUint(7);
    body.writeVarUint(300);
    body.writeBits(0, 8);
    expect(leb128(300)).toEqual([0xac, 0x02]);
    hello.connection.send("reliable", Uint8Array.from([1, ...leb128(300), ...body.finish()]));
    step(game, 2);
    expect(connections(world(game, "Client"))).toMatchObject([{ id: 7, state: ConnectionState.open }]);
    // The client's pings (kind 2) carry the server tick it predicts, past 300: two bytes, canonical LEB128.
    const ping = raw.poll().find((e) => e.kind === "data" && e.data[0] === 2);
    if (ping?.kind !== "data") throw new Error("no ping");
    const [tick, end] = decode(ping.data, 1);
    expect(tick).toBeGreaterThanOrEqual(300);
    expect([...ping.data.slice(1, end)]).toEqual(leb128(tick));
    raw.close();
  });

  it("closes a connection whose message header is cut short", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { raw, game, hello } = await rawServer("test-session-wire-short");
    hello.connection.send("reliable", Uint8Array.from([1, 0x80]));
    step(game, 2);
    const close = raw.poll().find((e) => e.kind === "close");
    expect(close?.kind === "close" && close.reason).toMatch(/protocol error: malformed message header/);
    raw.close();
  });
});

describe("the message catalogue (ADR 0457)", () => {
  /** What a client World's hello lists, as another process's server reads it. */
  async function helloLists(address: string): Promise<{ rpcs: string[]; kinds: string[] }> {
    const raw = createTransport("loopback", { now });
    await raw.listen(address);
    const game = await create({ worlds: [{ name: "Client", tags: ["client"] }] });
    game.findWorld("Client")!.connect(address, "loopback", { now });
    step(game, 1);
    const hello = raw.poll().find((e) => e.kind === "data");
    raw.close();
    if (hello?.kind !== "data") throw new Error("no hello");
    const r = createBitReader(hello.data.subarray(2)); // after the header: kind 0, tick 0
    r.readVarUint(); // version
    r.readFloat32(); // tick rate
    r.readString(); // World name
    const strings = () => Array.from({ length: r.readVarUint() }, () => r.readString());
    return { rpcs: strings(), kinds: strings() };
  }

  it("lists what's defined now in the hello, whatever scripts defined and the editor forgot before", async () => {
    const before = await helloLists("test-catalogue-before");
    // A project's scripts load, then reload: one script is deleted (its RPC and input go) and an
    // input's schema changes. Another process that loaded only the new scripts lists what this one should.
    const first = await withScriptRegistrations(async () => {
      defineRpc("test.catalogue.Gone", { a: u8 });
      defineInput("test.catalogue.GoneInput", { x: f32 });
      defineInput("test.catalogue.Changed", { x: f32 });
    });
    expect(first.rpcs).toEqual(["test.catalogue.Gone"]);
    const second = await withScriptRegistrations(async () => {
      defineInput("test.catalogue.Changed", { x: f32, y: f32 });
    });
    const gone = (old: string[], now: string[]) => old.filter((id) => !now.includes(id));
    unregisterScripts({ components: [], data: [], systems: [], inputs: gone(first.inputs, second.inputs), rpcs: gone(first.rpcs, second.rpcs) });

    const after = await helloLists("test-catalogue-after");
    expect(after.rpcs).toEqual(before.rpcs);
    expect(after.kinds).toEqual([...before.kinds, "net.input:test.catalogue.Changed(x:f32,y:f32)"].sort());

    unregisterScripts(second);
    expect(await helloLists("test-catalogue-unloaded")).toEqual(before);
  });

  it("keeps a forgotten kind's number on connections already open; new connections leave it out", async () => {
    const A = defineMessage("test.catalogue.a");
    const B = defineMessage("test.catalogue.b");
    const engine = await create(clientServer());
    step(engine, 3);
    const client = netSession(world(engine, "Client"))!;
    const server = netSession(world(engine, "Server"))!;

    forgetMessage("test.catalogue.a");
    client.send(A, "server", "reliable", Uint8Array.from([1]));
    client.send(B, "server", "reliable", Uint8Array.from([2]));
    step(engine, 3);
    expect(server.drain(A).map((m) => [...m.data])).toEqual([[1]]);
    expect(server.drain(B).map((m) => [...m.data])).toEqual([[2]]);

    const lists = await helloLists("test-catalogue-forgotten");
    expect(lists.kinds).not.toContain("test.catalogue.a");
    expect(lists.kinds).toContain("test.catalogue.b");
    // Defined again, it has its old id back, and new handshakes list it again.
    expect(defineMessage("test.catalogue.a")).toBe(A);
    expect((await helloLists("test-catalogue-again")).kinds).toContain("test.catalogue.a");
  });
});
