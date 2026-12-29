// The clock an LOD crossfade runs on where the core selects the levels (the register's K68), from a real World on the
// null device (`coreReach.testSupport.ts`): the camera crosses a level's switch distance, and the fade takes the
// group's own seconds of real time, whatever the game's clock does. The core faded on `FrameSettings.time`, the
// game's clock: paused or at a time scale of 0 a level change never finished, and at a time scale of 2 it took half
// its seconds, while the engine's other renderer fades on real time (`visibility/service.ts`). The surface gives the
// core a fade clock of its own (`FrameSettings.fade_time`, layout revision 14).
//
// Each frame here is the engine stepped by an eighth of a second of real time and drawn (`CoreReach.stepped`), so
// what is counted is the World's real clock, not frames: both levels are drawn while the fade runs, one after it.
import { afterEach, describe, expect, it, vi } from "vitest";
import { GameObject, Time } from "../../../index";
import { loadModel, meshesIfLoaded, type ModelMesh } from "../../../scene/models";
import { Camera } from "../../camera";
import { LODGroup } from "../../meshRenderer";
import { CoreReach, quad, renderer } from "./coreReach.testSupport";

/** Models of the test's own, by reference: what the import pipeline would have made. */
const injected = vi.hoisted(() => new Map<string, readonly unknown[]>());
vi.mock("../../../scene/models", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../scene/models")>();
  return { ...original, meshesIfLoaded: (ref: string) => (injected.get(ref) as readonly ModelMesh[] | undefined) ?? original.meshesIfLoaded(ref) };
});

const reach = { now: null as CoreReach | null };
afterEach(() => {
  reach.now?.end();
  reach.now = null;
  injected.clear();
});

const TREE = "tree.glb";
/** The crossfade's length, and a frame's: binary fractions, so four frames are the fade exactly. */
const FADE = 0.5, STEP = 0.125;
/** The camera's z far from the model (its second level) and near it (its first): either side of the switch distance. */
const FAR = -5, NEAR = -1;
/** The indices of the model's two levels: what a draw of each counts. */
const FINE = 6, COARSE = 3;

/** A model of two mesh levels (two triangles, one) under a crossfading group whose levels switch at half the view's height. */
async function tree(): Promise<void> {
  await loadModel("opaque.gltf");
  const whole = meshesIfLoaded("opaque.gltf")![0]!;
  const fine = { ...whole } as ModelMesh & { lods?: unknown };
  const coarse = { ...whole, name: "coarse", data: { ...whole.data, indices: whole.data.indices.slice(0, 3), groups: [] } };
  fine.lods = {
    levels: [{ mesh: fine, error: 0, drawError: 0, triangles: 2 }, { mesh: coarse, error: 0.01, drawError: 0.01, triangles: 1 }],
    occluder: null,
    bounds: [-0.5, -0.5, 0, 0.5, 0.5, 0],
    pixelError: 1,
  };
  injected.set(TREE, [fine]);
  const node = GameObject.create("group");
  node.addBehavior(LODGroup, { levels: [0.5, 0.01], size: 1, fade: "crossfade", fadeDuration: FADE } as never);
  renderer(TREE, {}, 0, node);
}

/** The levels the camera's geometry pass drew in one frame stepped by {@link STEP} real seconds: their index counts, sorted. */
async function frame(r: CoreReach): Promise<number[]> {
  r.forget();
  await r.stepped(STEP);
  return r.drawn("geometry").map((d) => d.count).sort((a, b) => a - b);
}

/**
 * The World at `timeScale`, its camera moved across the switch distance: the real seconds from the first frame that
 * draws both levels to the first that draws the new one alone, and the game's seconds that passed meanwhile.
 */
async function crossfade(timeScale: number): Promise<{ real: number; game: number }> {
  const r = (reach.now = new CoreReach());
  await r.start("High", { "opaque.gltf": quad() }, tree, false);
  const view = GameObject.findObjectsOfType(Camera)[0]!, camera = view.node.transform!;
  view.occlusionCulling = false; // (a view that occludes is culled on the GPU, whose draws the log has no counts of)
  camera.position.set(0, 0.5, FAR);
  await r.settle();
  expect(await frame(r), "far: the second level alone").toEqual([COARSE]);
  Time.timeScale = timeScale;
  camera.position.set(0, 0.5, NEAR);
  let began = -1, game = 0;
  for (let n = 0; n < 40; n++) {
    const levels = await frame(r);
    if (began < 0 && levels.length === 2) {
      expect(levels).toEqual([COARSE, FINE]);
      began = Time.realtimeSinceStartup;
      game = Time.time;
    } else if (began >= 0 && levels.length === 1) {
      expect(levels, "near: the first level alone").toEqual([FINE]);
      expect(r.refused()).toEqual([]);
      return { real: Time.realtimeSinceStartup - began, game: Time.time - game };
    }
  }
  throw new Error(began < 0 ? "the level never changed" : `the crossfade had not finished ${Time.realtimeSinceStartup - began} real seconds after it began`);
}

describe("an LOD crossfade's clock on the core frame (K68)", () => {
  it("takes the fade's own seconds of real time in a World at a time scale of 1", async () => {
    expect(await crossfade(1)).toEqual({ real: FADE, game: FADE });
  }, 120_000);

  it("finishes in the same real seconds in a World at a time scale of 0, whose own clock stands still", async () => {
    expect(await crossfade(0)).toEqual({ real: FADE, game: 0 });
  }, 120_000);

  it("takes the same real seconds at a time scale of 2, while the game's clock runs twice as far", async () => {
    expect(await crossfade(2)).toEqual({ real: FADE, game: 2 * FADE });
  }, 120_000);
});
