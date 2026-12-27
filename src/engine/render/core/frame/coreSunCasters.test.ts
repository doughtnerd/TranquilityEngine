// Task C23: what the sun's shadow map draws on the core frame (ADR 0834), with and without an `LODGroup` in the World,
// cascaded and plain, through what the engine runs: a `CoreSurface` over the core's null-device build with the engine's
// parts, and the null device's draw log (`diagnostics().draws`), whose sun passes are named `PASS_NAME_SHADOW_FIRST`,
// a cascade a render pass of its own (`passIndex`). Two defects, each failing here on the base:
//
// - A World holding an `LODGroup` turns the core's LOD stage on, which gives caster levels only to a view flagged
//   `CASTERS`; the core frame flagged none, so the casters pass listed nothing and every sun map was drawn empty (and,
//   cascaded, kept so). `viewRows.ts` now flags the main view, whose levels the casters draw.
// - A plain sun map (a tier of one cascade) whose view out to the shadow distance is wider than the light's
//   `shadowArea` was centred at the view's far end (120 m ahead at High, 20 m wide): only a caster reaching that far
//   (the ground block) was in it. It now covers the view from the camera out (`render_plan::shadows::plain_reach`).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseGraphics } from "../../../core/graphics";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import type { ModelMesh } from "../../../scene/models";
import { Camera } from "../../camera";
import { Light } from "../../components";
import { Graphics } from "../../Graphics";
import { LODGroup, MeshRenderer } from "../../meshRenderer";
import { PASS_NAME_SHADOW_FIRST } from "../abi";
import type { CoreDraw } from "../DrawLog";
import { CoreSurface } from "./CoreSurface";
import "./parts";

/** A model of one mesh with two generated levels (as the import pipeline makes them), by reference. */
const injected = vi.hoisted(() => new Map<string, readonly unknown[]>());

vi.mock("../../../scene/models", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../scene/models")>();
  return { ...original, meshesIfLoaded: (ref: string) => (injected.get(ref) as readonly ModelMesh[] | undefined) ?? original.meshesIfLoaded(ref) };
});

/** The two levels' index counts: level 0 the built-in sphere's, level 1 its first 960 indices (320 triangles). */
let LEVELS: [number, number] = [0, 0];

/** `lod.glb`: the built-in sphere as level 0 and a coarser level 1 sharing its vertices. */
async function injectLevels(): Promise<void> {
  const { meshesIfLoaded } = await vi.importActual<typeof import("../../../scene/models")>("../../../scene/models");
  const sphere = meshesIfLoaded("builtin:sphere")![0]!;
  const coarse = { ...sphere, name: "lod 1", data: { ...sphere.data, indices: sphere.data.indices.slice(0, 960), groups: [] } } as ModelMesh;
  const fine = { ...sphere, name: "lod 0", data: { ...sphere.data, groups: [] } } as ModelMesh & { lods?: unknown };
  fine.lods = {
    levels: [
      { mesh: fine, error: 0, drawError: 0, triangles: sphere.data.indices.length / 3 },
      { mesh: coarse, error: 0.01, drawError: 0.01, triangles: 320 },
    ],
    occluder: null,
    bounds: [-0.5, -0.5, -0.5, 0.5, 0.5, 0.5],
    pixelError: 1,
  };
  injected.set("lod.glb", [fine]);
  LEVELS = [sphere.data.indices.length, 960];
}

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
const defaults = parseGraphics(undefined).graphics;
let surface: CoreSurface | null = null;
let tier = "";

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  await Engine.create({ headless: true });
  await injectLevels();
  // High (three cascades) and High with one: the sun's plain map, drawn every frame
  const high = defaults.tiers.find((t) => t.name === "High")!;
  Graphics._configure({ ...defaults, tiers: [...defaults.tiers, { ...high, name: "Plain", shadowCascades: 1, virtualShadows: false }] });
});

afterEach(() => {
  surface?.dispose();
  surface = null;
  injected.clear();
  Graphics._configure(defaults);
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function frame(s: CoreSurface, world: World): Promise<CoreDraw[]> {
  world.advanceClock(1 / 60);
  s.sync(world);
  s.render(world);
  await tick();
  return [...((s.diagnostics().draws ?? []) as readonly CoreDraw[])];
}

const at = (node: GameObject, x: number, y: number, z: number): GameObject => {
  node.transform!.position.set(x, y, z);
  return node;
};

/** The sun's draws of a frame, by its render pass (a cascade each): `first+count×instances`, in the log's order. */
function sunMaps(draws: readonly CoreDraw[]): Map<number, string[]> {
  const maps = new Map<number, string[]>();
  for (const d of draws) if (d.passName === PASS_NAME_SHADOW_FIRST) (maps.get(d.passIndex) ?? maps.set(d.passIndex, []).get(d.passIndex)!).push(`${d.first}+${d.count}x${d.instances}`);
  return maps;
}

/**
 * A fresh World like `shadows3d`, cut down: the camera 2.5 m up at z −8 looking along +Z, the sun from its upper left,
 * a floor that casts nothing, the 400 m ground block under it that casts, three casting cylinders 3 to 10 m from the
 * camera; with `group`, also a node 8 m away holding an `LODGroup` of two levels (0.3 and any size) over one renderer
 * of `lod.glb`, which draws level 1 for the camera (a screen height of about 0.1).
 */
async function world(group: boolean): Promise<{ world: World; lod: LODGroup | null }> {
  await SceneManager.load("s.json");
  const w = World.require();
  const camera = at(GameObject.create("camera"), 0, 2.5, -8);
  camera.transform!.eulerAngles = [0.21, 0, 0];
  camera.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 200 } as never);
  const sun = GameObject.create("Sun");
  sun.transform!.eulerAngles = [0.9, -0.5, 0];
  sun.addBehavior(Light, { type: "directional", intensity: 1.4, castShadows: true, sun: true } as never);
  const floor = at(GameObject.create("floor"), 0, -0.5, 0);
  floor.transform!.scale.set(40, 1, 40);
  floor.addBehavior(MeshRenderer, { mesh: "builtin:cube", castShadows: false } as never);
  const ground = at(GameObject.create("ground"), 0, -201, 0);
  ground.transform!.scale.set(400, 400, 400);
  ground.addBehavior(MeshRenderer, { mesh: "builtin:cube" } as never);
  for (const [x, z] of [[0.5, -5], [-1, -2], [1, 2]] as const) at(GameObject.create(`cylinder ${x}`), x, 0.5, z).addBehavior(MeshRenderer, { mesh: "builtin:cylinder" } as never);
  let lod: LODGroup | null = null;
  if (group) {
    const node = at(GameObject.create("group"), -2, 0.5, 0);
    lod = node.addBehavior(LODGroup, { levels: [0.3, 0.0001], size: 1, fade: "none" } as never) as LODGroup;
    GameObject.create("group mesh", { parent: node }).addBehavior(MeshRenderer, { mesh: "lod.glb" } as never);
  }
  return { world: w, lod };
}

/** Frames until the sun's maps draw (the pipelines are ready from the second frame: the null device's rule); their draws. */
async function firstMaps(s: CoreSurface, w: World): Promise<Map<number, string[]>> {
  for (let i = 0; i < 8; i++) {
    const maps = sunMaps(await frame(s, w));
    if (maps.size > 0) return maps;
  }
  return new Map();
}

async function start(w: World): Promise<CoreSurface> {
  const s = (surface = new CoreSurface(fakeDom(), w.settings, "runtime", { device: "null" }));
  expect(await s.started).toBe(true);
  return s;
}

/** The cylinder's three submeshes, one instanced draw each over the three cylinders. */
const CYLINDERS = ["0+192x3", "192+96x3", "288+96x3"];
/** A draw of the group's mesh at level `k`. */
const level = (k: 0 | 1): string => `0+${LEVELS[k]}x1`;

describe("the sun's casters on the core frame (task C23)", () => {
  for (const name of ["High", "Plain"]) {
    it(`${name}: draws every caster in its box into each of the sun's maps, the LOD group's at the level it shows the camera, and the same others with and without it`, async () => {
      expect(Graphics._apply(name)).toBe(true);
      const maps = Graphics.tier.shadowCascades;
      // without a group
      const plain = await world(false);
      let s = await start(plain.world);
      const without = await firstMaps(s, plain.world);
      expect(without.size).toBe(maps);
      for (const draws of without.values()) expect(draws).toEqual(expect.arrayContaining(CYLINDERS));
      s.dispose();
      surface = null;

      // with one: drawn, every map, the others as before and the group's renderer once
      const grouped = await world(true);
      s = await start(grouped.world);
      const withGroup = await firstMaps(s, grouped.world);
      expect(withGroup.size).toBe(maps);
      expect(grouped.lod!.currentLevel).toBe(1);
      for (const [pass, draws] of withGroup) {
        expect(draws.filter((d) => d !== level(1))).toEqual(without.get(pass));
        expect(draws.filter((d) => d === level(1))).toHaveLength(1);
        expect(draws).not.toContain(level(0));
      }
    });
  }

  for (const name of ["High", "Plain"]) {
    it(`${name}: draws the group's renderer in each map again at the level it shows the camera when that changes (forced)`, async () => {
      expect(Graphics._apply(name)).toBe(true);
      const maps = Graphics.tier.shadowCascades;
      const { world: w, lod } = await world(true);
      const s = await start(w);
      for (const draws of (await firstMaps(s, w)).values()) expect(draws).toContain(level(1));
      lod!.forceLevel = 0;
      // the frames after the change: every map that draws (a kept cascade is drawn again, its caster's level changed)
      const after = new Map<number, string[]>();
      for (let i = 0; i < 3; i++) for (const [pass, draws] of sunMaps(await frame(s, w))) after.set(pass, draws);
      expect(lod!.currentLevel).toBe(0);
      expect(after.size).toBe(maps);
      for (const draws of after.values()) {
        expect(draws).toContain(level(0));
        expect(draws).not.toContain(level(1));
      }
    });
  }
});
