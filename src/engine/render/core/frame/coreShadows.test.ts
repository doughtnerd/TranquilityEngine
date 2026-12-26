// A World's shadows on the core frame (ADR 0834; milestone CM2's tasks F8, C17 and J1), through what the engine runs: a
// `CoreSurface` over the core's null-device build with the engine's parts (`parts.ts`), a World like the reference
// harness's `shadows3d` fixture (a casting sun, a spot and a point light that cast, casting cubes on a floor that does
// not, one camera), on a tier with shadows and more than one cascade. What the core drew is read where the engine's own
// diagnostics read it: `diagnostics().draws`, the null device's draw log (`DrawLog.ts`), whose shadow passes are named
// by the light they draw (`PASS_NAME_SHADOW_FIRST + i`, `pass 16` for the first), a cascade a render pass of its own
// (`passIndex`). The plan's rows for the local lights, which another pass draws, are read from the pass table after
// the plan, as a row writer reads the core's tables (`coreAnswers.test.ts`).
//
// The plan's rows on a hand-written scene are `render-core/tests/shadows_pass.rs`'; here, that a real World's rows,
// capacities and frame flags reach them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseGraphics } from "../../../core/graphics";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { Camera } from "../../camera";
import { Light } from "../../components";
import { Graphics } from "../../Graphics";
import { MeshRenderer } from "../../meshRenderer";
import { PASS, PASS_KIND_CASCADE, PASS_KIND_CASTERS, PASS_KIND_GEOMETRY, PASS_KIND_LOCAL_POINT_FACE, PASS_KIND_LOCAL_SPOT, PASS_NAME_SHADOW_FIRST } from "../abi";
import type { CoreHost, PlanResult } from "../CoreHost";
import type { CoreDraw } from "../DrawLog";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type RowWriter } from "./hooks";
import "./parts";

/** Just enough DOM for a surface in Node (as `draws.test.ts`): an 800 × 450 CSS canvas at ratio 1. */
function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 800, height: 450, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  return { clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement;
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

/** The kinds of the frame's pass rows, the host's and the plan's (`PlanSummary.pass_count` counts both). */
function passKinds(host: CoreHost, summary: PlanResult): number[] {
  const kind = host.table(PASS).kind;
  return Array.from(kind.subarray(0, Math.min(summary.passCount, kind.length)));
}

let surface: CoreSurface | null = null;
let tier = "";
let unregister: (() => void)[] = [];
/** The kinds of each frame's pass rows after its plan (the pass table, 8, read where a row writer reads it: `apply`). */
let planned: number[][] = [];

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  planned = [];
  unregister = [
    registerRowWriter(() => (context): RowWriter => ({ sync() {}, apply: (summary) => void planned.push(passKinds(context.host, summary)) })),
  ];
});

afterEach(() => {
  surface?.dispose();
  surface = null;
  for (const off of unregister) off();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function start(world: World): Promise<CoreSurface> {
  const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
  expect(await s.started).toBe(true);
  return s;
}

/** One frame of `world`, a frame number of its own; its draws, as the diagnostics give them. */
async function frame(s: CoreSurface, world: World): Promise<CoreDraw[]> {
  world.advanceClock(1 / 60);
  s.sync(world);
  s.render(world);
  await tick();
  return [...((s.diagnostics().draws ?? []) as readonly CoreDraw[])];
}

/** The sun's draws in a frame: its shadow passes' (the first shadowed light's name). */
const sunDraws = (draws: readonly CoreDraw[]): CoreDraw[] => draws.filter((d) => d.passName === PASS_NAME_SHADOW_FIRST);

/** The render passes the sun's shadows drew in: one a cascade drawn whole, two a cascade drawn with its movers apart. */
const sunPasses = (draws: readonly CoreDraw[]): number => new Set(sunDraws(draws).map((d) => d.passIndex)).size;

const at = (node: GameObject, x: number, y: number, z: number): GameObject => {
  node.transform!.position.set(x, y, z);
  return node;
};

/**
 * `shadows3d`'s layout, cut down: the camera 2.5 m up at z −8 looking along +Z; the sun from its upper left; the spot
 * and point lights in a bay behind the camera with their casters; casting cubes along the view. Below the floor, which
 * casts nothing, a block of ground 400 m deep that casts: the cascade cache keeps a cascade only while the casters'
 * depth range reaches past its ball (`cachedCascade.ts`' `holds`, `render_plan::shadows::cache`, the same rule on both
 * paths), as the fixture's pillar and far casters make it there.
 */
function shadows3d(): { mover: GameObject } {
  const camera = at(GameObject.create("camera"), 0, 2.5, -8);
  camera.transform!.eulerAngles = [0.21, 0, 0];
  camera.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 200 } as never);
  const sun = GameObject.create("Sun");
  sun.transform!.eulerAngles = [0.9, -0.5, 0];
  sun.addBehavior(Light, { type: "directional", intensity: 1.4, castShadows: true, sun: true } as never);
  const spot = at(GameObject.create("Spot"), 2.5, 4, -16);
  spot.transform!.eulerAngles = [Math.PI / 2, 0, 0];
  spot.addBehavior(Light, { type: "spot", spotAngle: 90, range: 7, castShadows: true } as never);
  at(GameObject.create("Bulb"), -2.5, 1.5, -16).addBehavior(Light, { type: "point", range: 3.5, castShadows: true } as never);
  const floor = at(GameObject.create("floor"), 0, -0.5, 0);
  floor.transform!.scale.set(40, 1, 40);
  floor.addBehavior(MeshRenderer, { mesh: "builtin:cube", castShadows: false } as never);
  const ground = at(GameObject.create("ground"), 0, -201, 0);
  ground.transform!.scale.set(400, 400, 400);
  ground.addBehavior(MeshRenderer, { mesh: "builtin:cube" } as never);
  const cube = (name: string, x: number, y: number, z: number): GameObject => {
    const node = at(GameObject.create(name), x, y, z);
    node.addBehavior(MeshRenderer, { mesh: "builtin:cube" } as never);
    return node;
  };
  cube("near-caster", 0.5, 1.5, -6.6);
  cube("mid-caster", -0.5, 0.5, -3);
  const mover = cube("mover-sun", 1, 0.5, 2);
  cube("far-caster", -2, 1, 13);
  cube("spot-caster", 2.5, 0.5, -16);
  cube("point-caster-px", -1, 1.5, -16);
  return { mover };
}

describe("a World's shadows on the core frame", () => {
  it("draws the casting sun's cascades, the tier's count, then keeps them on a still frame and redraws them when a caster moves", async () => {
    expect(Graphics.tier.shadows).not.toBe("off");
    const cascades = Graphics.tier.shadowCascades;
    expect(cascades).toBeGreaterThan(1);
    const world = World.require();
    const { mover } = shadows3d();
    const s = await start(world);
    // The cascades' pipelines are asked on the first frame and ready from the next (the null device's rule): a layer
    // drawn without its casters is drawn again the frame after (`ShadowPlanner::forget_layers`), every cascade.
    let drawn = 0;
    for (let i = 0; i < 3 && drawn === 0; i++) drawn = sunPasses(await frame(s, world));
    expect(drawn).toBe(cascades);
    // still: every cascade kept whole by the cache, nothing drawn into it
    for (let i = 0; i < 3; i++) expect(sunPasses(await frame(s, world))).toBe(0);
    // a caster moves: the cascades it is in are drawn again, the still casters apart from the mover (which is drawn
    // over a copy of them), as a mover's settle frames make it
    mover.transform!.position.set(1.5, 0.5, 2.5);
    const moved = sunDraws(await frame(s, world));
    expect(moved.length).toBeGreaterThan(0);
    expect(moved.some((d) => d.instances === 1)).toBe(true);
    // it moves on: those cascades are restored from their copies and the mover alone is drawn over them (no still
    // caster drawn again: the plan kept its caches, with the caster feed's boxes in the room it has)
    mover.transform!.position.set(2, 0.5, 3);
    const over = sunDraws(await frame(s, world));
    expect(over.length).toBeGreaterThan(0);
    expect(over.every((d) => d.instances === 1)).toBe(true);
  });

  it("plans the casters' row, the sun's cascades, the spot light's map and the point light's six faces on the first frame", async () => {
    const cascades = Graphics.tier.shadowCascades;
    const world = World.require();
    shadows3d();
    const s = await start(world);
    await frame(s, world);
    // the host's geometry row, then the plan's: the casters', a cascade each drawn whole, the spot map, six faces
    const kinds = planned[0]!;
    const count = (k: number): number => kinds.filter((x) => x === k).length;
    expect(kinds[0]).toBe(PASS_KIND_GEOMETRY);
    expect([count(PASS_KIND_CASTERS), count(PASS_KIND_CASCADE), count(PASS_KIND_LOCAL_SPOT), count(PASS_KIND_LOCAL_POINT_FACE)]).toEqual([1, cascades, 1, 6]);
  });

  it("gives the suns past the tier's cascaded lights room for their plain maps: one planned each, at most four", async () => {
    // High: two cascaded lights of three cascades; six casting suns, so four plain maps (task C18) after the cascades
    expect([Graphics.tier.cascadedLights, Graphics.tier.shadowCascades]).toEqual([2, 3]);
    const world = World.require();
    // no local light: the cascade view rows are the suns' alone
    const camera = at(GameObject.create("camera"), 0, 2, -10);
    camera.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 200 } as never);
    at(GameObject.create("cube"), 0, 0.5, 0).addBehavior(MeshRenderer, { mesh: "builtin:cube" } as never);
    for (let i = 0; i < 6; i++) {
      const sun = GameObject.create(`Sun ${i}`);
      sun.transform!.eulerAngles = [0.8 + 0.05 * i, 0.3 * i, 0];
      sun.addBehavior(Light, { type: "directional", intensity: 0.2, castShadows: true } as never);
    }
    const s = await start(world);
    await frame(s, world);
    const kinds = planned[0]!;
    expect(kinds.filter((x) => x === PASS_KIND_CASCADE).length).toBe(2 * 3 + 4);
  });

  it("draws the sun's plain map on a tier of one cascade, every frame", async () => {
    const defaults = parseGraphics(undefined).graphics;
    const high = defaults.tiers.find((t) => t.name === "High")!;
    Graphics._configure({ ...defaults, tiers: [...defaults.tiers, { ...high, name: "OneCascade", shadowCascades: 1 }] });
    try {
      expect(Graphics._apply("OneCascade")).toBe(true);
      const world = World.require();
      shadows3d();
      const s = await start(world);
      let drawn = 0;
      for (let i = 0; i < 3 && drawn === 0; i++) drawn = sunPasses(await frame(s, world));
      expect(drawn).toBe(1);
      // Babylon's `ShadowGenerator` keeps no cache: drawn again on a still frame
      for (let i = 0; i < 2; i++) expect(sunPasses(await frame(s, world))).toBe(1);
    } finally {
      Graphics._configure(defaults);
    }
  });

  it("gives the local lights' views room for their casters' lists: on a tier of one cascade, every point face and the spot map draw their casters", async () => {
    // High with one cascade: no light is cascaded, so the room for the casters stage's lists is the local views' alone
    const defaults = parseGraphics(undefined).graphics;
    const high = defaults.tiers.find((t) => t.name === "High")!;
    Graphics._configure({ ...defaults, tiers: [...defaults.tiers, { ...high, name: "OneCascade", shadowCascades: 1 }] });
    try {
      expect(Graphics._apply("OneCascade")).toBe(true);
      expect(Graphics.tier.shadowCascades).toBe(1);
      const world = World.require();
      const camera = at(GameObject.create("camera"), 0, 2, -10);
      camera.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 200 } as never);
      // in front of the camera: the spot light (its row first, so its maps' name is the first shadowed light's) over a
      // cube, and the point light with a cube on each side of it, one in each face
      const spot = at(GameObject.create("Spot"), 4, 4, 2);
      spot.transform!.eulerAngles = [Math.PI / 2, 0, 0];
      spot.addBehavior(Light, { type: "spot", spotAngle: 60, range: 8, castShadows: true } as never);
      at(GameObject.create("Bulb"), 0, 2, 2).addBehavior(Light, { type: "point", range: 6, castShadows: true } as never);
      const cube = (name: string, x: number, y: number, z: number): void => {
        const node = at(GameObject.create(name), x, y, z);
        node.transform!.scale.set(0.5, 0.5, 0.5);
        node.addBehavior(MeshRenderer, { mesh: "builtin:cube" } as never);
      };
      cube("spot-caster", 4, 0.5, 2);
      for (const [x, y, z] of [[2, 2, 2], [-2, 2, 2], [0, 4, 2], [0, 0, 2], [0, 2, 4], [0, 2, 0]] as const) cube(`face-${x}-${y}-${z}`, x, y, z);
      const s = await start(world);
      // the render passes of light `place`'s map that drew a caster in a frame
      const drewCasters = (draws: readonly CoreDraw[], place: number): number =>
        new Set(draws.filter((d) => d.passName === PASS_NAME_SHADOW_FIRST + place && d.instances > 0).map((d) => d.passIndex)).size;
      let spotDrew = 0, facesDrew = 0;
      // the pipelines are asked on the first frames and ready after (the null device's rule); a map drawn whole is kept
      for (let i = 0; i < 8; i++) {
        const draws = await frame(s, world);
        spotDrew = Math.max(spotDrew, drewCasters(draws, 0));
        facesDrew = Math.max(facesDrew, drewCasters(draws, 1));
      }
      expect(spotDrew).toBe(1);
      expect(facesDrew).toBe(6);
    } finally {
      Graphics._configure(defaults);
    }
  });
});
