// Task W12b: what the render features and the built-in drawers' core halves draw, the World's core in a worker (task
// C5's rule, `pageFrame.ts`): the features run on the page half, and their rows, bytes and palettes cross. The page half
// and the worker's own logic as they are, over the null-device build (`workerDrive.testSupport.ts`): no shader runs.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HEIGHT_MAX } from "../../../../plugins/terrain/runtime/heightmap";
import { Assets, Engine, GameObject, SceneManager, Terrain } from "../../../../myco";
import { encodePng } from "../../../core/png";
import { World } from "../../../core/World";
import type { RenderFeatureDiagnostics } from "../../RenderSurface";
import { Camera } from "../../camera";
import { Graphics } from "../../Graphics";
import { MATERIAL, TERRAIN, TERRAIN_FLAGS, TERRAIN_PATCH } from "../abi";
import type { CoreHost } from "../CoreHost";
import "../frame/parts";
import { drive } from "./workerDrive.testSupport";

/** Samples a side: 64 cells, so two levels. */
const N = 65;

async function png(channels: 1 | 4, depth: 8 | 16, data: Uint8Array | Uint16Array): Promise<string> {
  return `data:image/png;base64,${Buffer.from(await encodePng({ width: N, height: N, channels, depth, data })).toString("base64")}`;
}

let engine: Engine | null = null;
let tier = "";
const ends: (() => unknown)[] = [];

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  const heights = new Uint16Array(N * N), splat = new Uint8Array(N * N * 4);
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      heights[j * N + i] = Math.round(((i + 2 * j) / (3 * (N - 1))) * HEIGHT_MAX);
      splat.set([255 - i * 3, i * 3, 0, 0], (j * N + i) * 4);
    }
  }
  Assets.clearSources();
  Assets.addSource(
    Assets.fromObject({
      "s.json": { format: "myco.scene@1", nodes: [] },
      "terrain/ground.terrain.json": { format: "myco.terrain@1", size: [128, 128], height: 30, heightmap: "asset:terrain/ground.png", splat: ["asset:terrain/ground.splat.png"], layers: [{ tint: "#ffffff", tiling: 4 }, { tint: "#808080", tiling: 8 }] },
      "terrain/ground.png": await png(1, 16, heights),
      "terrain/ground.splat.png": await png(4, 8, splat),
    }),
  );
  engine = await Engine.create({ headless: true });
  await SceneManager.load("s.json");
});

afterEach(async () => {
  for (const end of ends.splice(0)) await end();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.restoreAllMocks();
});

function camera(): void {
  const node = GameObject.create("camera");
  node.transform!.position.set(40, 30, -10);
  node.addBehavior(Camera, { projection: "perspective", occlusionCulling: false } as never);
}

/** The terrain rows that are live in `host`'s core. */
function terrains(host: CoreHost): number[] {
  host.memory.sync();
  const { flags } = host.table(TERRAIN), out: number[] = [];
  for (let row = 1; row < flags.length; row++) if (flags[row]! & TERRAIN_FLAGS.LIVE) out.push(row);
  return out;
}

describe("a World's terrain, its core in a worker (W12b)", { timeout: 60_000 }, () => {
  it("is drawn there: the plugin's feature runs on the page, its rows, maps and patches in the worker, whose handles they name", async () => {
    camera();
    const node = GameObject.create("ground");
    const terrain = node.addBehavior(Terrain, { terrain: "asset:terrain/ground.terrain.json" });
    for (let i = 0; i < 200 && !terrain.loaded; i++) {
      await new Promise((done) => setTimeout(done, 5));
      engine!.step(1 / 60);
    }
    const d = await drive(World.require(), ends);
    const patches = (f: { draws: readonly { passName: number; indexed: boolean; instances: number }[] | null }): number => (f.draws ?? []).reduce((sum, draw) => sum + draw.instances, 0);
    const last = await d.until((f) => terrains(d.worker.host).length === 1 && patches(f) > 0);
    const { host } = d.worker, row = terrains(host)[0]!, t = host.table(TERRAIN), m = host.table(MATERIAL);
    expect(last.instances + patches(last)).toBeGreaterThan(0);
    // the maps are the worker core's own textures, the same in the terrain's row and in its material's
    const height = t.height[row]!, splat = t.splat[row * 2]!;
    expect([height !== 0, splat !== 0, height !== splat, t.splat[row * 2 + 1]]).toEqual([true, true, true, 0]);
    let material = 0;
    for (let r = 1; r < m.textureSamplers.length; r++) if (m.textures[r * 8 + 1] === height) material = r;
    expect(m.textures[material * 8 + 2]).toBe(splat);
    // the patches the page's feature chose
    const features: RenderFeatureDiagnostics = {};
    d.page.diagnose(features);
    const chosen = features.terrain!.patches;
    expect(chosen).toBeGreaterThan(0);
    expect([...host.table(TERRAIN_PATCH).terrain.subarray(0, chosen)].map((of) => of & 0x3fffff)).toEqual(Array.from({ length: chosen }, () => row));
    expect(features.coreFrame!.features).toContain("terrain");
    // gone with its node
    GameObject.destroy(node);
    World.require().applyDestroys();
    await d.until(() => terrains(d.worker.host).length === 0);
  });
});
