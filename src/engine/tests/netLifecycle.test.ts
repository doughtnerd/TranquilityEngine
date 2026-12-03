// ADR 0615: a networked World that doesn't step (held, activating, paused) stays connected, and comes back with fresh
// state. Loopback on a fake clock that advances with `engine.step`, as in replication.test.ts.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets, Engine, GameBehavior, GameObject, Replicated, behavior, defineRpc, defineSystem, i32, type BootstrapConfig } from "../index";
import { World } from "../core/World";
import { _undefineSystem } from "../core/systems";
import { netSession } from "../net/session";

let clock = 0;
const now = () => clock;
const DT = 1 / 60;
const SPEED = 0.05;
const engines: Engine[] = [];
const systems: string[] = [];

afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  for (const s of systems.splice(0)) _undefineSystem(s);
  vi.restoreAllMocks();
});

function step(engine: Engine, frames = 1): void {
  for (let i = 0; i < frames; i++) {
    clock += DT * 1000;
    engine.step(DT);
  }
}

/** Moves its node in a line with the server's tick, on the server only. */
@behavior("test.netLife.Mover", { worlds: ["server"] })
class Mover extends GameBehavior {
  fixedUpdate() {
    this.transform.position.x = (this.time.network?.tick ?? 0) * SPEED;
  }
}
void Mover;

const Note = defineRpc("test.netLife.Note", { n: i32 });

Assets.addSource(
  Assets.fromObject({
    "prefabs/netlife-ball.json": {
      format: "myco.scene@1",
      nodes: [{ id: "ball", name: "Ball", components: [{ type: "net.Replicated" }, { type: "test.netLife.Mover" }] }],
    },
    "prefabs/netlife-crate.json": { format: "myco.scene@1", nodes: [{ id: "crate", name: "Crate", components: [{ type: "net.Replicated" }] }] },
    "scenes/netlife-empty.scene.json": { format: "myco.scene@1", nodes: [] },
  }),
);

async function create(clients: string[], options: Record<string, unknown> = {}): Promise<Engine> {
  const bootstrap: BootstrapConfig = {
    worlds: [...clients.map((name) => ({ name, tags: ["client", "netlife-client"] })), { name: "Server", tags: ["server"] }],
    links: clients.map((n) => ({ from: n, to: "Server", transport: "loopback", options: { now, latencyMs: 20, ...options } })),
  };
  const engine = await Engine.create({ headless: true, bootstrap });
  engines.push(engine);
  return engine;
}

const world = (engine: Engine, name: string): World => engine._world(name)!;
const inWorld = <T>(w: World, fn: () => T): T => World._runIn(w, fn);

/** A client World's ghosts by name. */
function ghostNames(w: World): string[] {
  return w._componentsOfType(Replicated).filter((r) => r.isGhost && r.node.isValid).map((r) => r.node.name).sort();
}
function ghost(w: World, name: string): GameObject {
  return w._componentsOfType(Replicated).find((r) => r.isGhost && r.node.isValid && r.node.name === name)!.node;
}

describe("networked Worlds across the lifecycle (ADR 0615)", () => {
  it("a client World created a minute into play still finishes its handshake (real time is the Engine's from its start)", async () => {
    const engine = await create([]);
    step(engine, 60 * 60); // a minute in the menu before the match World exists
    const late = engine.createWorld({ name: "Late", tags: ["client", "netlife-client"] });
    late.connect(engine.findWorld("Server")!, "loopback", { now, latencyMs: 20 });
    step(engine, 60);
    const session = netSession(world(engine, "Late"))!;
    expect(session.closed).toEqual([]);
    expect(session.serverPeer?.state).toBe("open");
  });

  it("held and paused client Worlds stay connected past the idle timeout", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const engine = await create(["Held", "Paused"]);
    step(engine, 30);
    await engine.findWorld("Held")!.load("scenes/netlife-empty.scene.json", { hold: true });
    engine.findWorld("Paused")!.pause();
    step(engine, 30);
    expect(engine.findWorld("Held")!.state).toBe("held");
    expect(engine.findWorld("Paused")!.state).toBe("paused");

    step(engine, 17 * 60); // past DEFAULT_IDLE_TIMEOUT_MS (15 s)
    for (const name of ["Held", "Paused"]) {
      const session = netSession(world(engine, name))!;
      expect(session.closed).toEqual([]);
      expect(session.serverPeer?.state).toBe("open");
    }
    const server = netSession(world(engine, "Server"))!;
    expect(server.closed).toEqual([]);
    expect(server.openPeers()).toHaveLength(2);
  });

  it("a client World held before the server spawns has the ghosts at their newest state, and despawns follow", async () => {
    const engine = await create(["P1"]);
    const server = world(engine, "Server");
    const client = world(engine, "P1");
    step(engine, 10);
    const handle = engine.findWorld("P1")!;
    await handle.load("scenes/netlife-empty.scene.json", { hold: true });
    expect(handle.state).toBe("held");

    const ball = inWorld(server, () => GameObject.instantiate("prefabs/netlife-ball.json"));
    const crate = inWorld(server, () => GameObject.instantiate("prefabs/netlife-crate.json"));
    step(engine, 60);
    expect(ghostNames(client)).toEqual(["Ball", "Crate"]);
    // Its newest state, not an interpolated past one: within the link's latency (20 ms, ~2 ticks) of the server.
    expect(ghost(client, "Ball").transform!.position.x).toBeGreaterThan(ball.transform!.position.x - 4 * SPEED);

    inWorld(server, () => GameObject.destroy(crate));
    step(engine, 30);
    expect(ghostNames(client)).toEqual(["Ball"]);

    const activated = handle.activate();
    step(engine, 2);
    await activated;
    expect(handle.state).toBe("playing");
    step(engine, 30);
    const net = client.time.network!;
    expect(ghost(client, "Ball").transform!.position.x).toBeCloseTo((net.interpolationTick + net.interpolationFraction) * SPEED, 2);
  });

  for (const seconds of [2, 6]) {
    it(`after a ${seconds} s pause, interpolation continues from fresh state, and what came reliably arrives in order`, async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const received: number[] = [];
      const name = `test.netLife.read${seconds}`;
      systems.push(name);
      defineSystem({ name, phase: "update", worlds: ["netlife-client"], onUpdate: () => void received.push(...[...Note.read()].map((m) => m.n)) });
      const engine = await create(["P1"]);
      const server = world(engine, "Server");
      const client = world(engine, "P1");
      step(engine, 10);
      const ball = inWorld(server, () => GameObject.instantiate("prefabs/netlife-ball.json"));
      step(engine, 60);
      const shown = ghost(client, "Ball");
      const before = shown.transform!.position.x;

      const handle = engine.findWorld("P1")!;
      handle.pause();
      step(engine, 10);
      inWorld(server, () => [1, 2, 3].forEach((n) => Note.send({ n }, "all")));
      inWorld(server, () => GameObject.instantiate("prefabs/netlife-crate.json"));
      step(engine, seconds * 60 - 10);
      expect(received).toEqual([]);
      expect(shown.transform!.position.x).toBe(before); // paused: kept, not applied
      expect(ghostNames(client)).toEqual(["Ball"]);

      handle.resume();
      step(engine, 1);
      expect(received).toEqual([1, 2, 3]);
      expect(ghostNames(client)).toEqual(["Ball", "Crate"]);
      // The first frame back already shows the present (the pause's snapshots aren't replayed), then it moves on smoothly.
      const net = client.time.network!;
      const serverTick = netSession(server)!.tick;
      expect(net.interpolationTick).toBeGreaterThan(serverTick - 15);
      let last = shown.transform!.position.x;
      expect(last).toBeGreaterThan(before + (seconds * 60 - 15) * SPEED);
      let worst = 0;
      for (let frame = 0; frame < 60; frame++) {
        step(engine, 1);
        const x = shown.transform!.position.x;
        expect(x).toBeGreaterThanOrEqual(last);
        last = x;
        worst = Math.max(worst, Math.abs(x - (net.interpolationTick + net.interpolationFraction) * SPEED));
      }
      expect(worst).toBeLessThan(0.01);
      expect(ball.isValid).toBe(true);
    });
  }
});
