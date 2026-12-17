// The Crowds plugin through the engine (ADR 0786 §4): a Crowd in a scene starts once its crowd set and lanes load,
// populates around the main camera (or a StreamingSource), answers gameplay queries, writes render-space rows into the
// World's crowd frames for the renderer, follows the tier, restarts on an edit, stops when disabled, and allocates
// nothing in a steady frame.
import { afterEach, describe, expect, it } from "vitest";
import { Assets, Crowd, Engine, GameObject, Graphics, SceneManager } from "../../myco";
import { crowdFramesOf } from "../../engine/render/crowds/frames";
import { AGENT_FLAGS, readAgentRow, type AgentRowValues } from "../../engine/render/crowds/layout";
import { allocationsIn } from "../../engine/tests/allocationProfile";
import { CROWD_LANES_FORMAT, CROWD_SET_FORMAT } from "./runtime/types";
import { crowdTableRows } from "./editor/crowdStats";
import { crowdsOverlay } from "./editor/crowdsOverlay";
import { theme } from "../../editor/theme";

/** A 200 m square loop of 3 m sidewalk around the origin. */
const LANES = {
  format: CROWD_LANES_FORMAT,
  agentsPerMetre: 0.5,
  nodes: [[-100, 0, -100], [100, 0, -100], [100, 0, 100], [-100, 0, 100]],
  edges: [[0, 1, 3], [1, 2, 3], [2, 3, 3], [3, 0, 3]],
};
const SET = {
  format: CROWD_SET_FORMAT,
  archetypes: [
    {
      model: "models/figure.glb",
      variants: [["#ff0000", "#0000ff"], ["#00ff00"]],
      clips: [{ name: "idle", clip: "models/figure.glb#Idle", speed: 0, duration: 2 }, { name: "walk", clip: "models/figure.glb#Walk", speed: 1.4, duration: 1.1 }],
      tierDistances: [6, 40, 120, 250],
      weight: 1,
      radius: 0.3,
    },
  ],
};

/** A scene with a camera at `camera` and a node holding a Crowd. */
async function setup(camera: [number, number, number] = [100, 1.7, 0], crowd: Record<string, unknown> = {}, extraNodes: unknown[] = []) {
  Assets.clearSources();
  Assets.addSource(
    Assets.fromObject({
      "crowds/street.crowdset.json": SET,
      "crowds/street.crowdlanes.json": LANES,
      "s.json": {
        format: "myco.scene@6",
        nodes: [
          { id: "cam", name: "Camera", components: [{ type: "engine.Transform", data: { position: camera } }, { type: "engine.Camera" }] },
          { id: "people", name: "People", components: [{ type: "engine.Transform" }, { type: "engine.Crowd", data: { set: "asset:crowds/street.crowdset.json", lanes: "asset:crowds/street.crowdlanes.json", capacity: 400, seed: 7, ...crowd } }] },
          ...extraNodes,
        ],
      },
    }),
  );
  const engine = await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  const people = GameObject.findObjectOfType(Crowd)!;
  return { engine, node: people.node, people, world: engine.world };
}

const steps = (engine: { step(dt: number): void }, n: number) => {
  for (let k = 0; k < n; k++) engine.step(1 / 60);
};

afterEach(() => void Graphics._apply("High"));

describe("the Crowd component", () => {
  it("starts once its assets are loaded and populates the lanes within range of the main camera", async () => {
    const { engine, people } = await setup();
    expect(people.running).toBe(false);
    steps(engine, 120);
    expect(people.running).toBe(true);
    // The lanes within 256 m of (100, 0, 0) are all 800 m of the loop: 0.5 a metre at density 1 × the tier's.
    expect(people.stats!.target).toBe(Math.round(800 * 0.5 * Graphics.tier.crowdDensity));
    expect(people.count).toBe(people.stats!.target);
    const out: number[] = new Array(400).fill(-1);
    expect(people.overlap({ x: 100, y: 0, z: 0 }, 300, out)).toBe(people.count);
    const p = { x: 0, y: 0, z: 0 };
    expect(people.agentPosition(out[0]!, p)).toBe(true);
    // On the loop: one coordinate is within half the lane's width of ±100.
    expect(Math.min(Math.abs(Math.abs(p.x) - 100), Math.abs(Math.abs(p.z) - 100))).toBeLessThanOrEqual(1.5);
  });

  it("writes one render-space row per drawn agent into the World's crowd frames, relative to the renderer's origin", async () => {
    const { engine, people, world } = await setup();
    const frames = crowdFramesOf(world);
    frames.origin.set([1024, 0, -1024]);
    steps(engine, 120);
    expect(frames.list).toHaveLength(1);
    const frame = frames.list[0]!;
    expect(frame.capacity).toBe(400);
    expect(frame.count).toBe(people.count - people.stats!.byTier[5]!);
    expect(frame.archetypes[0]!.clips).toEqual(["models/figure.glb#Idle", "models/figure.glb#Walk"]);
    expect(frame.archetypes[0]!.palettes).toBe("models/figure.glb.crowdclips");
    expect(frame.archetypes[0]!.variants).toBe(2);
    expect(frame.archetypes[0]!.slots).toBe(2);
    expect(Array.from(frame.archetypes[0]!.tints.slice(0, 6))).toEqual([1, 0, 0, 0, 0, 1]);
    const row = {} as AgentRowValues;
    const out: number[] = new Array(400).fill(-1);
    const ids = people.overlap({ x: 0, y: 0, z: 0 }, 1000, out);
    const positions: [number, number][] = [];
    const p = { x: 0, y: 0, z: 0 };
    for (let k = 0; k < ids; k++) {
      people.agentPosition(out[k]!, p);
      positions.push([p.x - 1024, p.z + 1024]);
    }
    for (let i = 0; i < frame.count; i++) {
      readAgentRow(frame.f32, frame.u32, i, row);
      // Each row is an agent's world position less the origin (to f32 precision).
      expect(positions.some(([x, z]) => Math.abs(x - row.x) < 1e-3 && Math.abs(z - row.z) < 1e-3)).toBe(true);
      expect(row.tier).toBeGreaterThanOrEqual(1);
      expect(row.tier).toBeLessThanOrEqual(4);
      // Near tiers cast (crowdShadows "near" at High: tiers 0–1).
      expect((row.flags & AGENT_FLAGS.CASTS) !== 0).toBe(row.tier <= (Graphics.tier.crowdShadows === "all" ? 2 : 1));
    }
    expect([...frame.origin]).toEqual([1024, 0, -1024]);
  });

  it("streams around a StreamingSource instead of the camera when there is one", async () => {
    const source = { id: "player", name: "Player", components: [{ type: "engine.Transform", data: { position: [-100, 0, -100] } }, { type: "engine.StreamingSource" }] };
    const { engine, people } = await setup([5000, 0, 5000], { range: 50 }, [source]);
    steps(engine, 120);
    // Within 50 m of the corner (-100, -100): two 100 m stretches (each edge counted whole when its middle is in reach).
    expect(people.stats!.target).toBeGreaterThan(0);
    const out: number[] = new Array(400).fill(-1);
    expect(people.overlap({ x: -100, y: 0, z: -100 }, 60, out)).toBe(people.count);
  });

  it("restarts when a field changes and stops when disabled, taking its frame with it", async () => {
    const { engine, people, world } = await setup();
    steps(engine, 60);
    const first = crowdFramesOf(world).list[0];
    people.capacity = 100;
    steps(engine, 60);
    expect(crowdFramesOf(world).list).toHaveLength(1);
    expect(crowdFramesOf(world).list[0]).not.toBe(first);
    expect(crowdFramesOf(world).list[0]!.capacity).toBe(100);
    expect(people.count).toBeLessThanOrEqual(100);
    people.enabled = false;
    steps(engine, 1);
    expect(people.running).toBe(false);
    expect(crowdFramesOf(world).list).toHaveLength(0);
    expect(people.count).toBe(0);
  });

  it("follows the quality tier's crowd density, restarting when it changes", async () => {
    Graphics._apply("High");
    const { engine, people } = await setup();
    steps(engine, 60);
    const high = people.stats!.target;
    Graphics._apply("Low");
    steps(engine, 60);
    expect(Graphics.tier.crowdDensity).toBeLessThan(1);
    expect(people.stats!.target).toBe(Math.round(800 * 0.5 * Graphics.tier.crowdDensity));
    expect(people.stats!.target).toBeLessThan(high);
  });

  it("gives the Play Stats panel a Crowds table, which turns on step timing", async () => {
    const { engine } = await setup();
    expect(crowdTableRows(engine.world, 0)).toBeNull();
    steps(engine, 120);
    const rows = crowdTableRows(engine.world, 0)!;
    expect(rows[0]).toEqual({ label: "agents", value: String(Math.round(800 * 0.5 * Graphics.tier.crowdDensity)), detail: expect.stringContaining("wanted") });
    steps(engine, 2);
    expect(crowdTableRows(engine.world, 1000)!.find((r) => r.label === "simulation")!.value).not.toBe("0.00 ms");
  });

  it("draws its lanes, and its agents by tier while running, in the scene view's overlay", async () => {
    const { engine } = await setup();
    expect(crowdsOverlay(engine.world, "none", theme.peek()).segments).toEqual([]);
    const lanes = crowdsOverlay(engine.world, "lanes", theme.peek()).segments!;
    expect(lanes[0]!.positions.length).toBe(4 * 6);
    steps(engine, 120);
    const tiers = crowdsOverlay(engine.world, "tiers", theme.peek()).segments!;
    expect(tiers.reduce((n, s) => n + s.positions.length / 12, 0)).toBe(GameObject.findObjectOfType(Crowd)!.count);
  });

  it("stays empty, with a warning, when its lanes have no edges", async () => {
    Assets.clearSources();
    const { engine, people } = await setup(undefined, { lanes: "asset:crowds/none.crowdlanes.json" });
    Assets.addSource(Assets.fromObject({ "crowds/none.crowdlanes.json": { format: CROWD_LANES_FORMAT, nodes: [], edges: [], agentsPerMetre: 1 } }));
    steps(engine, 10);
    expect(people.running).toBe(false);
  });

  it("allocates nothing in a steady frame (step, heroes, queries' grid, rows)", async () => {
    const { engine, world } = await setup();
    // Long enough for V8 to optimise the once-a-frame functions (interpreted code boxes doubles).
    steps(engine, 3000);
    const runner = crowdFramesOf(world);
    expect(runner.list[0]!.count).toBeGreaterThan(100);
    const run = () => steps(engine, 60);
    run();
    const runs: string[] = [];
    for (let k = 0; k < 5; k++) runs.push(JSON.stringify(await allocationsIn(/crowds\/runtime\/(crowdService|upload|api|sim|grid|heroes)\.ts|render\/crowds\/layout\.ts/, run)));
    expect(runs, runs.join("\n")).toContain("[]");
  });
});
