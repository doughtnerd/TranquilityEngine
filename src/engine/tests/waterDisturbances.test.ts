// ADR 0663 §1, §3: who disturbs the water, and entry splashes. Bodies push footprints through the systems a headless
// World runs (Buoyancy's and the Water plugin's), read back with `takeWaterFootprints`, what the field's driver reads;
// the field is driven through `updateWakes` (what the water's renderer calls each frame) and read from its texels;
// splashes through `takeWaterSplashes`. A headless World draws no water, so each test turns disturbances on itself, as
// the water's renderer does.
import { afterEach, describe, expect, it } from "vitest";
import {
  Assets,
  Buoyancy,
  BoxCollider,
  CapsuleCollider,
  CharacterController,
  Engine,
  GameObject,
  MeshCollider,
  Quaternion,
  RigidBody,
  SceneManager,
  SphereCollider,
  Vector2,
  WaterDisturber,
  WaterSurface,
} from "../../myco";
import type { World } from "../core/World";
import { WATER_QUALITY, type WaterQualityLimits } from "../core/graphics";
import { buildWaterDepthMap, setSurfaceDepthMap } from "../render/water/depthMap";
import { enableWaterDisturbances, pushWaterFootprint, takeWaterFootprints, type WaterFootprint } from "../render/water/disturbances";
import { takeWaterSplashes, type WaterSplash } from "../render/water/splashes";
import { updateWakes, type WakeFrame } from "../render/water/wakes";

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  Assets.clearSources();
});

/** A headless World with 3D physics and a calm surface at y 0 (no waves). */
async function headless(): Promise<{ engine: Engine; world: World; surface: WaterSurface }> {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", settings: { physics: "3d" }, nodes: [] } }));
  const engine = await Engine.create({ headless: true });
  engines.push(engine);
  await SceneManager.load("s.json");
  // The Water plugin loads the physics module on activation (an optional dependency); let it land.
  await import("../../plugins/physics/runtime");
  const surface = GameObject.create("sea").addBehavior(WaterSurface, { waveScale: 0 });
  return { engine, world: engine.world, surface };
}

/** A kinematic body at `y` with `setup` adding its collider. */
function body(name: string, y: number, setup: (node: GameObject) => void, type: "kinematic" | "dynamic" = "kinematic"): GameObject {
  const node = GameObject.create(name);
  node.transform!.position.set(0, y, 0);
  node.addBehavior(RigidBody, { bodyType: type, useGravity: type === "dynamic" });
  setup(node);
  return node;
}

/** One frame, and its footprints. */
function frame(engine: Engine, world: World): WaterFootprint[] {
  engine.step(1 / 60);
  return takeWaterFootprints(world).map((f) => ({ ...f }));
}

describe("Buoyancy bodies push a disc per submerged sample point (ADR 0663)", () => {
  it("only where disturbances are on, one disc per point under water, half the smaller side across and as deep as the point", async () => {
    const { engine, world } = await headless();
    const raft = body("raft", -0.3, (n) => n.addBehavior(Buoyancy, { size: new Vector2(2, 1) }));
    expect(frame(engine, world)).toEqual([]);
    enableWaterDisturbances(world);
    const prints = frame(engine, world);
    expect(prints).toHaveLength(4);
    const buoyancy = raft.getBehavior(Buoyancy)!;
    for (const f of prints) {
      expect(f.halfLength).toBeCloseTo(0.5, 5);
      expect(f.halfWidth).toBeCloseTo(0.5, 5);
      expect(f.depth).toBeCloseTo(0.3, 3);
      expect(f.profile).toBe("round");
      expect(f.group).toBe(buoyancy);
      expect(f.node).toBe(raft);
    }
    expect(new Set(prints.map((f) => f.key)).size).toBe(4);
    expect(prints.map((f) => [f.x, f.z]).sort()).toEqual([[-1, -0.5], [-1, 0.5], [1, -0.5], [1, 0.5]]);
    // The same keys next frame.
    const again = frame(engine, world);
    expect(again.map((f) => f.key)).toEqual(prints.map((f) => f.key));
  });

  it("pushes nothing above water, with disturbWater off, or with a WaterDisturber at strength 0; a disturber scales it", async () => {
    const { engine, world } = await headless();
    enableWaterDisturbances(world);
    const raft = body("raft", 2, (n) => n.addBehavior(Buoyancy));
    expect(frame(engine, world)).toEqual([]);
    raft.transform!.position.y = -0.2;
    expect(frame(engine, world)).toHaveLength(4);
    raft.getBehavior(Buoyancy)!.disturbWater = false;
    expect(frame(engine, world)).toEqual([]);
    raft.getBehavior(Buoyancy)!.disturbWater = true;
    const d = raft.addBehavior(WaterDisturber, { strength: 0 });
    expect(frame(engine, world)).toEqual([]);
    d.strength = 0.4;
    d.foam = 0.9;
    const prints = frame(engine, world);
    expect(prints.map((f) => [f.strength, f.foam])).toEqual(Array(4).fill([0.4, 0.9]));
  });

  it("presses as deep as each point really is, capped by its disturber's depth, so a bobbing hull eases in and out (ADR 0758)", async () => {
    const { engine, world } = await headless();
    enableWaterDisturbances(world);
    const ship = body("ship", 0.05, (n) => n.addBehavior(Buoyancy, { size: new Vector2(4, 8) }));
    ship.addBehavior(WaterDisturber, { strength: 0.6, radius: 3, depth: 2, foam: 0.3 });
    // From 5 cm above to 5 cm below the water, a millimetre a frame: the pressed depth grows from nothing, never jumps.
    let last = 0;
    for (let y = 0.05; y >= -0.05; y -= 0.001) {
      ship.transform!.position.y = y;
      const prints = frame(engine, world);
      const depth = prints.length ? Math.max(...prints.map((f) => f.depth)) : 0;
      expect(depth).toBeLessThanOrEqual(Math.max(-y, 0) + 1e-4);
      expect(Math.abs(depth - last)).toBeLessThan(0.0015);
      for (const f of prints) expect([f.halfLength, f.profile]).toEqual([3, "round"]);
      last = depth;
    }
    ship.transform!.position.y = -0.01;
    expect(frame(engine, world).every((f) => f.depth <= 0.01 + 1e-4)).toBe(true);
    ship.transform!.position.y = -5;
    expect(frame(engine, world).map((f) => f.depth)).toEqual(Array(4).fill(2));
  });
});

describe("moving colliders push their slice at the water line (ADR 0663)", () => {
  it("a sphere: the circle where it crosses, as deep as its bottom is under", async () => {
    const { engine, world } = await headless();
    enableWaterDisturbances(world);
    const ball = body("ball", 0.2, (n) => n.addBehavior(SphereCollider, { radius: 0.5 }));
    const [f, ...rest] = frame(engine, world);
    expect(rest).toEqual([]);
    expect(f!.profile).toBe("round");
    expect(f!.halfLength).toBeCloseTo(Math.sqrt(0.25 - 0.04), 5);
    expect(f!.depth).toBeCloseTo(0.3, 5);
    expect(f!.key).toBe(ball.getBehavior(SphereCollider));
    expect(f!.group).toBe(ball.getBehavior(RigidBody));
    expect(f!.node).toBe(ball);
  });

  it("a box: its turned rectangle as an ellipse of the same area, flat", async () => {
    const { engine, world } = await headless();
    enableWaterDisturbances(world);
    const crate = body("crate", 0, (n) => n.addBehavior(BoxCollider).size.set(4, 1, 2));
    crate.transform!.rotation = Quaternion.rotateY(Math.PI / 2);
    const [f] = frame(engine, world);
    const k = 2 / Math.sqrt(Math.PI);
    expect(f!.profile).toBe("flat");
    expect(f!.halfLength).toBeCloseTo(2 * k, 4);
    expect(f!.halfWidth).toBeCloseTo(1 * k, 4);
    expect(Math.abs(f!.hz)).toBeCloseTo(1, 4); // its long side (local x) turned onto z
    expect(f!.depth).toBeCloseTo(0.5, 5);
  });

  it("an upright capsule is a circle of its radius; a lying one its box; a character controller a circle", async () => {
    const { engine, world } = await headless();
    enableWaterDisturbances(world);
    body("post", 0.5, (n) => n.addBehavior(CapsuleCollider, { radius: 0.5, height: 2 }));
    const log = body("log", 0, (n) => n.addBehavior(CapsuleCollider, { radius: 0.5, height: 3, direction: "x" }));
    const walker = GameObject.create("walker");
    walker.transform!.position.set(5, 0.4, 0);
    walker.addBehavior(CharacterController, { radius: 0.4, height: 1.8 });
    const prints = frame(engine, world);
    const post = prints.find((f) => f.profile === "round" && f.x < 1)!;
    expect(post.halfLength).toBeCloseTo(0.5, 5);
    expect(post.depth).toBeCloseTo(0.5, 5);
    const lying = prints.find((f) => f.key === log.getBehavior(CapsuleCollider))!;
    expect(lying.profile).toBe("flat");
    expect(lying.halfLength).toBeGreaterThan(lying.halfWidth);
    const cc = prints.find((f) => f.node === walker)!;
    expect(cc.profile).toBe("round");
    expect(cc.halfLength).toBeCloseTo(0.4, 5);
    expect(cc.depth).toBeCloseTo(0.5, 4); // its bottom is 0.9 below its centre, at 0.4
  });

  it("nothing for colliders above the water, static colliders, triggers or colliders on a Buoyancy body", async () => {
    const { engine, world } = await headless();
    enableWaterDisturbances(world);
    body("high", 3, (n) => n.addBehavior(SphereCollider));
    GameObject.create("rock").addBehavior(BoxCollider).size.set(2, 4, 2);
    body("ghost", 0, (n) => n.addBehavior(SphereCollider, { isTrigger: true }));
    const raft = body("raft", -0.1, (n) => {
      n.addBehavior(BoxCollider);
      n.addBehavior(Buoyancy);
    });
    const prints = frame(engine, world);
    expect(prints).toHaveLength(4);
    expect(prints.every((f) => f.group === raft.getBehavior(Buoyancy))).toBe(true);
  });

  it("a mesh collider: the box around its mesh; one still loading pushes nothing", async () => {
    const { engine, world } = await headless();
    enableWaterDisturbances(world);
    const hull = body("hull", 0, (n) => n.addBehavior(MeshCollider, { mesh: "builtin:cube", convex: true }));
    hull.transform!.scale.set(4, 1, 2);
    body("loading", 0, (n) => n.addBehavior(MeshCollider, { mesh: "asset:models/missing.obj", convex: true })).transform!.position.x = 10;
    const prints = frame(engine, world);
    expect(prints).toHaveLength(1);
    const k = 2 / Math.sqrt(Math.PI);
    expect(prints[0]!.profile).toBe("flat");
    expect(prints[0]!.halfLength).toBeCloseTo(2 * k, 4);
    expect(prints[0]!.halfWidth).toBeCloseTo(1 * k, 4);
    expect(prints[0]!.depth).toBeCloseTo(0.5, 4);
  });

  it("a kinematic body's velocity is measured from its motion", async () => {
    const { engine, world } = await headless();
    enableWaterDisturbances(world);
    const ball = body("ball", 0, (n) => n.addBehavior(SphereCollider));
    frame(engine, world);
    ball.transform!.position.x = 0.1;
    const [f] = frame(engine, world);
    expect(f!.vx).toBeCloseTo(6, 1);
  });
});

describe("WaterDisturber without a collider (ADR 0663)", () => {
  it("presses a round footprint of its radius while it crosses the water line, none above it", async () => {
    const { engine, world } = await headless();
    enableWaterDisturbances(world);
    const node = GameObject.create("spirit");
    node.transform!.position.set(3, 0, 0);
    const d = node.addBehavior(WaterDisturber, { radius: 1.5, depth: 0.5, foam: 0.2 });
    const [f, ...rest] = frame(engine, world);
    expect(rest).toEqual([]);
    expect([f!.x, f!.halfLength, f!.halfWidth, f!.depth, f!.foam, f!.profile]).toEqual([3, 1.5, 1.5, 0.5, 0.2, "round"]);
    expect(f!.key).toBe(d);
    node.transform!.position.y = 2;
    expect(frame(engine, world)).toEqual([]);
  });
});

/** The field's height at world (x, z), from the texels `updateWakes` packed. */
function fieldHeight(f: WakeFrame, x: number, z: number): number {
  const n = f.fieldResolution, cell = f.fieldSize / n;
  const i = Math.floor((x - f.fieldOrigin[0]) / cell), j = Math.floor((z - f.fieldOrigin[1]) / cell);
  return f.field![(j * n + i) * 4]!;
}

/** The largest |height| within `r` m of (x, z). */
function stir(f: WakeFrame, x: number, z: number, r = 1.5): number {
  let most = 0;
  for (let dx = -r; dx <= r; dx += 0.25) for (let dz = -r; dz <= r; dz += 0.25) most = Math.max(most, Math.abs(fieldHeight(f, x + dx, z + dz)));
  return most;
}

const print = (key: object, x: number, depth: number, vy = 0): WaterFootprint => ({ key, x, z: 0, hx: 1, hz: 0, halfLength: 0.6, halfWidth: 0.6, depth, profile: "round", vx: 0, vy, vz: 0, strength: 1, foam: 0.5 });

describe("the field stamps the nearest disturbers and reflects off the baked shore (ADR 0663)", () => {
  it("stamps only the `disturbers` bodies nearest the focus", async () => {
    const { engine, world } = await headless();
    const limits: WaterQualityLimits = { ...WATER_QUALITY.low, disturbers: 2 };
    updateWakes(world, limits, { x: 0, z: 0 });
    const keys = [{}, {}, {}, {}];
    const xs = [2, -4, 14, -16];
    let out!: WakeFrame;
    for (let i = 0; i < 20; i++) {
      // Each body sinks in, so the water moves every frame.
      keys.forEach((k, b) => pushWaterFootprint(world, print(k, xs[b]!, 0.05 * (i + 1))));
      engine.step(1 / 60);
      out = updateWakes(world, limits, { x: 0, z: 0 });
    }
    expect(stir(out, 2, 0, 0.5)).toBeGreaterThan(1e-3);
    expect(stir(out, -4, 0, 0.5)).toBeGreaterThan(1e-3);
    expect(stir(out, 14, 0, 0.5)).toBeLessThan(1e-6);
    expect(stir(out, -16, 0, 0.5)).toBeLessThan(1e-6);
  });

  it("holds the water still in the map's solid ground every frame, and takes a new map when it changes", async () => {
    const { engine, world, surface } = await headless();
    const limits = WATER_QUALITY.low;
    setSurfaceDepthMap(surface, buildWaterDepthMap({ size: 100, resolution: 128, groundAt: (x) => (x > 4 ? 3 : -5), hash: "wall" }));
    updateWakes(world, limits, { x: 0, z: 0 });
    const key = {};
    let out!: WakeFrame;
    const run = (frames: number, from: number) => {
      for (let i = 0; i < frames; i++) {
        pushWaterFootprint(world, print(key, 0, Math.min(1, 0.05 * (from + i + 1))));
        engine.step(1 / 60);
        out = updateWakes(world, limits, { x: 0, z: 0 });
      }
    };
    run(150, 0);
    expect(stir(out, -6, 0, 1)).toBeGreaterThan(1e-4);
    expect(stir(out, 6, 0, 1)).toBe(0);
    // Open water everywhere: the ripples now reach past where the wall was.
    setSurfaceDepthMap(surface, buildWaterDepthMap({ size: 100, resolution: 128, groundAt: () => null, hash: "open" }));
    for (let i = 0; i < 150; i++) {
      pushWaterFootprint(world, print(key, 0, 1 + 0.4 * Math.sin(i / 4)));
      engine.step(1 / 60);
      out = updateWakes(world, limits, { x: 0, z: 0 });
    }
    expect(stir(out, 6, 0, 1)).toBeGreaterThan(1e-4);
  });
});

describe("entry splashes (ADR 0663 §3)", () => {
  /** Runs `frames` frames as the water's renderer would and gathers the splashes. */
  function play(engine: Engine, world: World, frames: number): WaterSplash[] {
    const all: WaterSplash[] = [];
    for (let i = 0; i < frames; i++) {
      engine.step(1 / 60);
      updateWakes(world, WATER_QUALITY.high, { x: 0, z: 0 });
      all.push(...takeWaterSplashes(world));
    }
    return all;
  }

  it("a fast drop splashes once, at the entry point, sized by speed and area", async () => {
    const { engine, world } = await headless();
    updateWakes(world, WATER_QUALITY.high, { x: 0, z: 0 });
    const ball = body("ball", 3, (n) => n.addBehavior(SphereCollider, { radius: 0.5 }), "dynamic");
    ball.transform!.position.x = 2;
    const splashes = play(engine, world, 90);
    expect(splashes).toHaveLength(1);
    const s = splashes[0]!;
    expect(s.node).toBe(ball);
    expect(s.x).toBeCloseTo(2, 1);
    expect(s.speed).toBeGreaterThan(5);
    expect(s.size).toBeGreaterThan(0);
    expect(s.disturber).toBeNull();
    expect(takeWaterSplashes(world)).toEqual([]);
  });

  it("one splash for a Buoyancy body's points; none with its disturber's splash at 0", async () => {
    const { engine, world } = await headless();
    updateWakes(world, WATER_QUALITY.high, { x: 0, z: 0 });
    const raft = body("raft", 3, (n) => n.addBehavior(Buoyancy, { size: new Vector2(2, 2) }), "dynamic");
    const quiet = body("quiet", 3, (n) => n.addBehavior(Buoyancy, { size: new Vector2(2, 2) }), "dynamic");
    quiet.transform!.position.x = 10;
    quiet.addBehavior(WaterDisturber, { splash: 0 });
    const splashes = play(engine, world, 90);
    expect(splashes.map((s) => s.node)).toEqual([raft]);
  });

  it("no splash for a slow wade or a body already in the water", async () => {
    const { engine, world } = await headless();
    updateWakes(world, WATER_QUALITY.high, { x: 0, z: 0 });
    const wader = body("wader", 0.6, (n) => n.addBehavior(SphereCollider, { radius: 0.5 }));
    body("floater", 0, (n) => n.addBehavior(SphereCollider, { radius: 0.5 })).transform!.position.x = 5;
    const all: WaterSplash[] = [];
    for (let i = 0; i < 90; i++) {
      wader.transform!.position.y -= 0.5 / 60;
      all.push(...play(engine, world, 1));
    }
    expect(all).toEqual([]);
  });
});
