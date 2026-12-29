// The clock an LOD crossfade runs on where the World's core is in a worker (the register's K68): the page's frame
// clock carries a fade clock beside the game's (`FrameClock.fade`), the page half writes it into the packet's
// `FrameSettings.fade_time` (layout revision 14), and the worker's core, which selects the levels, fades by it and not
// by the packet's `time`. The page half and the worker's own logic as they are, over the null-device build
// (`workerDrive.testSupport.ts`); the surface that makes the clock is `WorkerSurface.test.ts`' ("the fade clock").
//
// Each frame's clocks are told: the fade clock an eighth of a second on, the game's standing still (a paused game, a
// time scale of 0) or twice as far on (a time scale of 2). Both levels are drawn while the fade runs, one after it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../../index";
import { loadModel, meshesIfLoaded, type ModelMesh } from "../../../scene/models";
import { Camera } from "../../camera";
import { Graphics } from "../../Graphics";
import { LODGroup } from "../../meshRenderer";
import { PASS_NAME_GEOMETRY } from "../abi";
import { quad, renderer } from "../frame/coreReach.testSupport";
import "../frame/parts";
import { drive, type Framed } from "./workerDrive.testSupport";

/** Models of the test's own, by reference: what the import pipeline would have made. */
const injected = vi.hoisted(() => new Map<string, readonly unknown[]>());
vi.mock("../../../scene/models", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../scene/models")>();
  return { ...original, meshesIfLoaded: (ref: string) => (injected.get(ref) as readonly ModelMesh[] | undefined) ?? original.meshesIfLoaded(ref) };
});

const TREE = "tree.glb";
/** The crossfade's length, and a frame's on the fade clock: binary fractions, so four frames are the fade exactly. */
const FADE = 0.5, STEP = 0.125;
const FAR = -5, NEAR = -1;
/** The indices of the model's two levels: what a draw of each counts. */
const FINE = 6, COARSE = 3;

const ends: (() => unknown)[] = [];
let tier = "";

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "opaque.gltf": quad() }));
  Material._resetShared();
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
});

afterEach(async () => {
  for (const end of ends.splice(0)) await end();
  injected.clear();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A camera far from the origin looking along +Z, and there a model of two mesh levels under a crossfading group whose levels switch at half the view's height. */
async function scene(): Promise<GameObject> {
  const camera = GameObject.create("camera");
  camera.transform!.position.set(0, 0.5, FAR);
  camera.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 100, occlusionCulling: false } as never);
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
  return camera;
}

/** The levels the worker's geometry pass drew in `framed`'s frame: their index counts, sorted. */
const levels = (framed: Framed): number[] => (framed.draws ?? []).filter((d) => d.passName === PASS_NAME_GEOMETRY).map((d) => d.count).sort((a, b) => a - b);

/**
 * The camera moved across the switch distance in a World whose game clock moves `gameStep` seconds a frame while the
 * fade clock moves {@link STEP}: the fade clock's seconds from the first frame the worker drew both levels in to the
 * first it drew the new one alone.
 */
async function crossfade(gameStep: number): Promise<number> {
  const camera = await scene();
  const d = await drive(World.require(), ends);
  let time = 0, fade = 0;
  const frame = async (): Promise<Framed> => {
    time += gameStep;
    fade += STEP;
    const framed = await d.frame({ time, fade });
    return framed!;
  };
  // far, steady: the second level alone, and nothing left to make
  for (let i = 0, same = 0; i < 200 && same < 6; i++) {
    const framed = await frame();
    same = framed.pipelinesPending === 0 && levels(framed).join() === String(COARSE) ? same + 1 : 0;
    if (i === 199) throw new Error(`the far level was never drawn alone: ${levels(framed)}`);
  }
  camera.transform!.position.set(0, 0.5, NEAR);
  let began = -1;
  for (let n = 0; n < 40; n++) {
    const framed = await frame(), drawn = levels(framed);
    if (began < 0 && drawn.length === 2) {
      expect(drawn).toEqual([COARSE, FINE]);
      began = fade;
    } else if (began >= 0 && drawn.length === 1) {
      expect(drawn, "near: the first level alone").toEqual([FINE]);
      expect(d.worker.said.filter((m) => m.type === "warned")).toEqual([]);
      return fade - began;
    }
  }
  throw new Error(began < 0 ? "the level never changed" : `the crossfade had not finished ${fade - began} seconds of the fade clock after it began`);
}

describe("an LOD crossfade's clock where the core is in a worker (K68)", { timeout: 120_000 }, () => {
  it("fades by the packet's fade clock while the game's clock stands still", async () => {
    expect(await crossfade(0)).toBe(FADE);
  });

  it("fades by the packet's fade clock while the game's clock runs twice as far", async () => {
    expect(await crossfade(2 * STEP)).toBe(FADE);
  });
});
