// ADR 0663 §3: impact spray and the scripts' water events. Impacts are found by `updateWakes` (what the water's
// renderer calls each frame, with the tier's limits and the camera's focus) and read with `takeWaterImpacts`; the Water
// plugin's `water.Events` system delivers them, and the frame's entry splashes, to `onWaterImpact` / `onWaterSplash` in
// the next late update and lays the bursts the renderer plays (`takeWaterBursts`). A headless World draws no water, so
// each test calls `updateWakes` after each step, as the renderer would.
import { afterEach, describe, expect, it } from "vitest";
import { Assets, Engine, GameBehavior, GameObject, RigidBody, SceneManager, SphereCollider, WaterDisturber, WaterSurface, WaterWake, type WaterImpactEvent, type WaterSplashEvent } from "../../myco";
import type { World } from "../core/World";
import { WATER_QUALITY, type WaterQualityLimits } from "../core/graphics";
import { buildWaterDepthMap, setSurfaceDepthMap } from "../render/water/depthMap";
import { takeWaterImpacts, type WaterImpactHit } from "../render/water/waterImpacts";
import { takeWaterBursts } from "../render/water/waterEvents";
import { updateWakes } from "../render/water/wakes";

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  Assets.clearSources();
});

/** One wave running toward +X (into the wall below), crests along Z. */
const SWELL = [{ direction: 0, wavelength: 20, steepness: 0.9, speed: 0 }];

/** A headless World with 3D physics and a 64 m surface at y 0 with `waveScale` (0.05 calm, 1.5 a storm). */
async function headless(waveScale: number): Promise<{ engine: Engine; world: World; surface: WaterSurface }> {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", settings: { physics: "3d" }, nodes: [] } }));
  const engine = await Engine.create({ headless: true });
  engines.push(engine);
  await SceneManager.load("s.json");
  await import("../../plugins/physics/runtime");
  const surface = GameObject.create("sea").addBehavior(WaterSurface, { size: 64, waves: SWELL.map((w) => ({ ...w })), waveScale });
  return { engine, world: engine.world, surface };
}

/** A vertical rock wall at local x = 5 across the whole surface, 3 m above the water, in 4 m of water. */
const wallMap = () => buildWaterDepthMap({ size: 64, resolution: 128, groundAt: (x) => (x > 5 ? 3 : -4), hash: "wall" });

/** Runs `frames` frames as the water's renderer would (`updateWakes` after each step) and gathers each frame's impacts. */
function play(engine: Engine, world: World, frames: number, limits: WaterQualityLimits | null = WATER_QUALITY.high, focus = { x: 0, z: 0 }): WaterImpactHit[][] {
  const out: WaterImpactHit[][] = [];
  for (let i = 0; i < frames; i++) {
    engine.step(1 / 60);
    updateWakes(world, limits, focus);
    out.push(takeWaterImpacts(world).map((h) => ({ ...h })));
  }
  return out;
}

/** Runs `frames` frames as the water's renderer would, leaving the impacts for the Water plugin to deliver. */
function run(engine: Engine, world: World, frames: number, limits: WaterQualityLimits | null = WATER_QUALITY.high): void {
  for (let i = 0; i < frames; i++) {
    engine.step(1 / 60);
    updateWakes(world, limits, { x: 0, z: 0 });
  }
}

const flat = (frames: WaterImpactHit[][]) => frames.flat();

describe("wall impacts (ADR 0663 §3)", () => {
  it("fire along a baked map's walls under storm waves, facing out of the wall, and never in calm water", async () => {
    const storm = await headless(1.5);
    setSurfaceDepthMap(storm.surface, wallMap());
    const hits = flat(play(storm.engine, storm.world, 180)).filter((h) => h.kind === "wall");
    expect(hits.length).toBeGreaterThan(10);
    for (const h of hits) {
      expect(h.node).toBe(storm.surface.node);
      expect(h.surface).toBe(storm.surface);
      expect(h.x).toBeGreaterThan(4);
      expect(h.x).toBeLessThan(6);
      expect(h.nx).toBeCloseTo(-1, 1);
      expect(h.strength).toBeGreaterThan(1);
      expect(h.waveHeight).toBeGreaterThan(0);
      expect(h.size).toBeGreaterThan(0);
      expect(h.y).toBeGreaterThan(0); // a crest rising past the wall
    }

    const calm = await headless(0.05);
    setSurfaceDepthMap(calm.surface, wallMap());
    expect(flat(play(calm.engine, calm.world, 180))).toEqual([]);
  });

  it("follows the surface's transform: a moved and turned surface's wall points are in world space", async () => {
    const { engine, world, surface } = await headless(1.5);
    surface.node.transform!.position.set(100, 0, 0);
    setSurfaceDepthMap(surface, wallMap());
    // Turned half way round, the wall is at world x = 95 and faces +X; the waves turn with the surface, still into it.
    surface.node.transform!.rotation.setFromEuler(0, Math.PI, 0);
    const hits = flat(play(engine, world, 180, WATER_QUALITY.high, { x: 100, z: 0 }));
    expect(hits.length).toBeGreaterThan(10);
    for (const h of hits) {
      expect(h.x).toBeGreaterThan(94);
      expect(h.x).toBeLessThan(96);
      expect(h.nx).toBeCloseTo(1, 1);
    }
  });

  it("checks the tier's count of points a frame, round-robin, so every nearby point gets its turn; none beyond 60 m", async () => {
    const { engine, world, surface } = await headless(1.5);
    setSurfaceDepthMap(surface, wallMap());
    const low = play(engine, world, 240, WATER_QUALITY.low);
    expect(Math.max(...low.map((f) => f.length))).toBeLessThanOrEqual(WATER_QUALITY.low.wallImpactPoints);
    const zs = flat(low).map((h) => h.z);
    // The wall runs z −32…32 (about 64 points): over a few frames the low tier's 16 a frame reach all of it.
    expect(Math.min(...zs)).toBeLessThan(-25);
    expect(Math.max(...zs)).toBeGreaterThan(25);
    // A crest along the whole wall hits more points in one frame on high than low's budget allows.
    const high = play(engine, world, 240, WATER_QUALITY.high);
    expect(Math.max(...high.map((f) => f.length))).toBeGreaterThan(WATER_QUALITY.low.wallImpactPoints);
    expect(Math.max(...high.map((f) => f.length))).toBeLessThanOrEqual(WATER_QUALITY.high.wallImpactPoints);
    // Focus far away: the wall is out of reach.
    expect(flat(play(engine, world, 120, WATER_QUALITY.high, { x: 0, z: 200 }))).toEqual([]);
  });
});

describe("hull impacts (ADR 0663 §3)", () => {
  /** A boat with a WaterWake at (x, 0, z), its +Z the bow. */
  function boat(name: string, x: number, z: number): GameObject {
    const node = GameObject.create(name);
    node.transform!.position.set(x, 0, z);
    node.addBehavior(WaterWake, { bow: 3, stern: -3, width: 4 });
    return node;
  }

  it("a WaterWake's hull side facing steep waves throws spray, scaled by a disturber's impactSpray; none with it at 0", async () => {
    const { engine, world, surface } = await headless(1.5);
    // The waves run along X, so boats a wavelength apart in X, or anywhere along Z, see the same water.
    const full = boat("full", 0, 0);
    const half = boat("half", 0, 20);
    half.addBehavior(WaterDisturber, { impactSpray: 0.5 });
    const none = boat("none", 0, -20);
    none.addBehavior(WaterDisturber, { impactSpray: 0 });
    const frames = play(engine, world, 240);
    const hits = flat(frames).filter((h) => h.kind === "hull");
    const of = (n: GameObject) => hits.filter((h) => h.node === n);
    expect(of(full).length).toBeGreaterThan(0);
    expect(of(none)).toEqual([]);
    expect(of(half).length).toBe(of(full).length);
    for (const h of of(full)) {
      expect(h.surface).toBe(surface);
      expect(h.nx).toBeLessThan(0); // the side the waves come from
      expect(Math.hypot(h.nx, h.nz)).toBeCloseTo(1, 5);
      // On the waterline ellipse: 3 m fore and aft, 0.3 × width = 1.2 m abeam.
      expect((h.x / 1.2) ** 2 + (h.z / 3) ** 2).toBeCloseTo(1, 3);
    }
    for (const frame of frames) {
      const f = frame.filter((h) => h.node === full), hh = frame.filter((h) => h.node === half);
      for (let i = 0; i < f.length; i++) expect(hh[i]!.size).toBeCloseTo(f[i]!.size * 0.5, 5);
    }
  });

  it("a WaterDisturber with impactSpray throws spray around its footprint only while in the water", async () => {
    const { engine, world } = await headless(1.5);
    const buoy = GameObject.create("buoy");
    buoy.addBehavior(WaterDisturber, { radius: 1, impactSpray: 1 });
    const flying = GameObject.create("flying");
    flying.transform!.position.set(0, 20, 10);
    flying.addBehavior(WaterDisturber, { radius: 1, impactSpray: 1 });
    const hits = flat(play(engine, world, 240)).filter((h) => h.kind === "hull");
    expect(hits.filter((h) => h.node === buoy).length).toBeGreaterThan(0);
    expect(hits.filter((h) => h.node === flying)).toEqual([]);
    for (const h of hits) expect(Math.hypot(h.x, h.z)).toBeCloseTo(1, 1);
  });

  it("are checked on every tier alike, and not at all with interaction off (no limits)", async () => {
    const a = await headless(1.5);
    boat("a", 0, 0);
    const onLow = flat(play(a.engine, a.world, 240, WATER_QUALITY.low)).map((h) => [h.x, h.z, h.size]);
    const b = await headless(1.5);
    boat("b", 0, 0);
    const onHigh = flat(play(b.engine, b.world, 240, WATER_QUALITY.high)).map((h) => [h.x, h.z, h.size]);
    expect(onLow.length).toBeGreaterThan(0);
    expect(onLow).toEqual(onHigh);
    const c = await headless(1.5);
    boat("c", 0, 0);
    expect(flat(play(c.engine, c.world, 240, null))).toEqual([]);
  });
});

describe("onWaterImpact and onWaterSplash (ADR 0663 §3)", () => {
  class Listener extends GameBehavior {
    log: string[] = [];
    impacts: { kind: string; position: number[]; normal: number[]; strength: number; waveHeight: number; size: number; surface: unknown }[] = [];
    splashes: { position: number[]; speed: number; size: number; surface: unknown }[] = [];
    update(): void { this.log.push("update"); }
    lateUpdate(): void { this.log.push("late"); }
    onWaterImpact(e: WaterImpactEvent): void {
      this.log.push("impact");
      this.impacts.push({ kind: e.kind, position: [e.position.x, e.position.y, e.position.z], normal: [e.normal.x, e.normal.y, e.normal.z], strength: e.strength, waveHeight: e.waveHeight, size: e.size, surface: e.surface });
    }
    onWaterSplash(e: WaterSplashEvent): void {
      this.log.push("splash");
      this.splashes.push({ position: [e.position.x, e.position.y, e.position.z], speed: e.speed, size: e.size, surface: e.surface });
    }
  }

  it("a hull's impacts reach scripts on its node, with the impact's fields, after the scripts' own late update", async () => {
    const { engine, world, surface } = await headless(1.5);
    const node = GameObject.create("boat");
    node.addBehavior(WaterWake, { bow: 3, stern: -3, width: 4 });
    const ears = node.addBehavior(Listener);
    // Each frame's bursts (laid in late update, with the events) say where the impacts were and how big.
    const bursts: { x: number; y: number; z: number; nx: number; nz: number; size: number }[] = [];
    for (let i = 0; i < 240; i++) {
      engine.step(1 / 60);
      bursts.push(...takeWaterBursts(world).map(({ x, y, z, nx, nz, size }) => ({ x, y, z, nx, nz, size })));
      updateWakes(world, WATER_QUALITY.high, { x: 0, z: 0 });
    }
    expect(bursts.length).toBeGreaterThan(0);
    expect(ears.impacts).toHaveLength(bursts.length);
    ears.impacts.forEach((e, i) => {
      const b = bursts[i]!;
      expect(e).toEqual({ kind: "hull", position: [b.x, b.y, b.z], normal: [b.nx, 0, b.nz], strength: e.strength, waveHeight: e.waveHeight, size: b.size, surface });
      expect(e.strength).toBeGreaterThan(1);
      expect(e.waveHeight).toBeGreaterThan(0);
      expect(e.position[1]).toBeGreaterThan(0);
    });
    // Each impact is heard after that frame's lateUpdate and before the next frame's update.
    const log = ears.log.join(" ");
    expect(log).not.toMatch(/update impact/);
    expect(log).toMatch(/late impact/);
  });

  it("a wall's impacts reach scripts on the surface's node (on the low tier too)", async () => {
    const { engine, world, surface } = await headless(1.5);
    setSurfaceDepthMap(surface, wallMap());
    const ears = surface.node.addBehavior(Listener);
    run(engine, world, 240, WATER_QUALITY.low);
    expect(ears.impacts.length).toBeGreaterThan(0);
    for (const e of ears.impacts) {
      expect(e.kind).toBe("wall");
      expect(e.normal[0]).toBeCloseTo(-1, 1);
      expect(e.surface).toBe(surface);
    }
  });

  it("a fast drop's splash reaches the falling node's scripts, with where it went in, its speed and size, and lays a burst", async () => {
    const { engine, world, surface } = await headless(0);
    const ball = GameObject.create("ball");
    ball.transform!.position.set(2, 3, 0);
    ball.addBehavior(RigidBody, { bodyType: "dynamic", useGravity: true });
    ball.addBehavior(SphereCollider, { radius: 0.5 });
    const ears = ball.addBehavior(Listener);
    const bursts: { kind: string; effect: string; x: number; size: number }[] = [];
    for (let i = 0; i < 90; i++) {
      engine.step(1 / 60);
      bursts.push(...takeWaterBursts(world).map((b) => ({ kind: b.kind, effect: b.effect, x: b.x, size: b.size })));
      updateWakes(world, WATER_QUALITY.high, { x: 0, z: 0 });
    }
    expect(ears.splashes).toHaveLength(1);
    const s = ears.splashes[0]!;
    expect(s.position[0]).toBeCloseTo(2, 1);
    expect(s.position[1]).toBeCloseTo(0, 5);
    expect(s.speed).toBeGreaterThan(5);
    expect(s.size).toBeGreaterThan(0);
    expect(s.surface).toBe(surface);
    expect(bursts).toEqual([{ kind: "splash", effect: "", x: s.position[0], size: s.size }]);
  });

  it("nothing is heard while interaction is off", async () => {
    const { engine, world, surface } = await headless(1.5);
    setSurfaceDepthMap(surface, wallMap());
    const ears = surface.node.addBehavior(Listener);
    run(engine, world, 120, null);
    expect(ears.impacts).toEqual([]);
    expect(takeWaterBursts(world)).toEqual([]);
  });
});
