// Task K55: a World of two terrains with details (grass, the same clump with a material asset, scattered cubes),
// built again in the rows its first build held, draws what it drew the first time: the terrains' rows, their material
// rows, their maps, the frame's patch list, the details' rows with their meshes, materials and the one buffer of
// instances. How a row is taken again and what is compared: `coreReuse.testSupport.ts`; how a terrain is put in a
// World: `terrainRows.test.ts` and `terrainDetails.test.ts`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { HEIGHT_MAX } from "../../../../plugins/terrain/runtime/heightmap";
import { encodePng } from "../../../core/png";
import { GameObject, Terrain } from "../../../../myco";
import { TABLE_MATERIAL, TABLE_MESH, TABLE_TERRAIN, TABLE_TERRAIN_DETAIL, TERRAIN, TERRAIN_DETAIL, TERRAIN_DETAIL_FLAGS, TERRAIN_FLAGS } from "../abi";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { builtAgain, CoreReuse, expectSame, inOrder } from "./coreReuse.testSupport";

const reuse = { now: null as CoreReuse | null };
afterEach(() => {
  reuse.now?.end();
  reuse.now = null;
});

async function png(n: number, channels: 1 | 4, depth: 8 | 16, data: Uint8Array | Uint16Array): Promise<string> {
  return `data:image/png;base64,${Buffer.from(await encodePng({ width: n, height: n, channels, depth, data })).toString("base64")}`;
}

/** A terrain's two maps, `n` samples a side: a slope of `steep` along x and twice that along z; the first layer gives way to the second along x. */
async function maps(n: number, steep: number): Promise<{ heights: string; splat: string }> {
  const heights = new Uint16Array(n * n), splat = new Uint8Array(n * n * 4);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      heights[j * n + i] = Math.round((steep * (i + 2 * j)) / (3 * (n - 1)) * HEIGHT_MAX);
      const w = Math.round((255 * i) / (n - 1));
      splat.set([255 - w, w, 0, 0], (j * n + i) * 4);
    }
  }
  return { heights: await png(n, 1, 16, heights), splat: await png(n, 4, 8, splat) };
}

/** The project: "ground" (65 samples a side, 128 m, grass and blades on its first layer and cubes on its second) and "hill" (33 samples, 64 m, cubes with a material on its one layer). */
async function files(): Promise<Record<string, unknown>> {
  const grass = { mesh: "builtin:grass", material: "", density: 0.5, minWeight: 0.3, scale: [0.8, 1.2], maxSlope: 60, alignToGround: 0.3, distance: 30, colors: ["#ffffff", "#808080"], castShadows: true, wind: 0.75 };
  const cubes = { mesh: "builtin:cube", material: "", density: 0.05, minWeight: 0.3, scale: [0.5, 1], maxSlope: 60, alignToGround: 0, distance: 24, colors: ["#ffffff", "#ffffff"], castShadows: false, wind: 0 };
  const blades = { ...grass, material: "asset:blade.material.json", density: 0.2, distance: 18, castShadows: false };
  const ground = await maps(65, 1), hill = await maps(33, 0.5);
  return {
    "blade.material.json": { format: "myco.material@1", shader: "lit", color: "#00ff00", roughness: 0.25 },
    "terrain/ground.terrain.json": { format: "myco.terrain@1", size: [128, 128], height: 30, heightmap: "asset:terrain/ground.png", splat: ["asset:terrain/ground.splat.png"], layers: [{ tint: "#ffffff", tiling: 4, details: [grass, blades] }, { tint: "#808080", tiling: 8, details: [cubes] }] },
    "terrain/ground.png": ground.heights,
    "terrain/ground.splat.png": ground.splat,
    "terrain/hill.terrain.json": { format: "myco.terrain@1", size: [64, 64], height: 12, heightmap: "asset:terrain/hill.png", splat: ["asset:terrain/hill.splat.png"], layers: [{ tint: "#ff8000", tiling: 2, details: [{ ...cubes, material: "asset:blade.material.json", density: 0.1, distance: 20 }] }] },
    "terrain/hill.png": hill.heights,
    "terrain/hill.splat.png": hill.splat,
  };
}

const round = (v: number): number => Math.round(v * 1e3) / 1e3;

/** What the core's tables hold of the terrains and their details, with nothing of which row a thing stands in. */
function terrains(r: CoreReuse): { terrains: string[]; details: string[]; patches: number } {
  const host = r.host, t = host.table(TERRAIN), d = host.table(TERRAIN_DETAIL);
  const of: string[] = [], details: string[] = [];
  const name = new Map<number, string>();
  for (let row = 1; row < t.flags.length; row++) {
    if (!(t.flags[row]! & TERRAIN_FLAGS.LIVE)) continue;
    const size = Array.from(t.size.subarray(row * 4, row * 4 + 4), round).join();
    name.set(row, size);
    // (its maps and its material row are named by what they are: whether each is set)
    of.push(`size ${size} origin ${Array.from(t.origin.subarray(row * 4, row * 4 + 4), round).join()} layers ${t.layerCount[row]} maps ${[t.height[row], t.splat[row * 2], t.splat[row * 2 + 1], t.albedo[row], t.normal[row], t.material[row]].map((word) => (word ? 1 : 0)).join("")}`);
  }
  for (let row = 1; row < d.flags.length; row++) {
    if (!(d.flags[row]! & TERRAIN_DETAIL_FLAGS.LIVE)) continue;
    const bounds = Array.from(d.bounds.subarray(row * 6, row * 6 + 6), round).join();
    details.push(`of ${name.get(d.terrain[row]! & HANDLE_INDEX_MASK)} bounds ${bounds} far ${d.distance[row]} kind ${d.kind[row]} materials ${d.materialCount[row]} x${d.instanceCount[row]} flags ${d.flags[row]}`);
  }
  return { terrains: of.sort(), details: details.sort(), patches: host.settings.terrainPatchCount ?? 0 };
}

describe("a terrain map the device had no memory for (K58)", () => {
  interface Texture {
    texture_write(texture: number, mip: number, ptr: number, length: number, layer: number): number;
    texture_answer(texture: number): number;
  }

  it("is sent again, once for each time the device says so, as a material's texture is (Q34)", async () => {
    const r = (reuse.now = await new CoreReuse().start("High", await files()));
    // The device's first word of each texture is that it had no memory for it (`texture_answer::AGAIN`, 2), and of the
    // first texture asked about, its second word too; after that, what the core says (the null device has the memory).
    const calls = r.host.memory.call as unknown as Texture;
    const answer = calls.texture_answer.bind(calls);
    const said = new Map<number, number>();
    let first = 0;
    const answers = vi.spyOn(calls, "texture_answer").mockImplementation((texture) => {
      const real = answer(texture) >>> 0;
      if (real === 0) return 0; // (the device has yet to say)
      first ||= texture;
      const words = said.get(texture) ?? 0;
      said.set(texture, words + 1);
      return words < (texture === first ? 2 : 1) ? 2 : real;
    });
    const writes = vi.spyOn(calls, "texture_write");
    const sent = (texture: number): number => writes.mock.calls.filter((call) => call[0] === texture && call[4] === 0).length;

    r.camera();
    const node = GameObject.create("ground");
    node.transform!.position.set(-50, -17, -35);
    const terrain = node.addBehavior(Terrain, { terrain: "asset:terrain/ground.terrain.json" });
    for (let i = 0; i < 200 && !terrain.loaded; i++) {
      await new Promise((done) => setTimeout(done, 5));
      r.engine.step(1 / 60);
    }
    const live = (): number => {
      const flags = r.host.table(TERRAIN).flags;
      for (let row = 1; row < flags.length; row++) if (flags[row]! & TERRAIN_FLAGS.LIVE) return row;
      return 0;
    };
    // until the device has vouched for both maps (the thing waited for: its last word of each is not "again")
    for (let i = 0; i < 400 && (live() === 0 || !r.drew("colour") || said.size < 2 || (said.get(first) ?? 0) < 3); i++) await r.frames(1);
    const row = live();
    expect(row).not.toBe(0);
    const height = r.host.table(TERRAIN).height[row]!, splat = r.host.table(TERRAIN).splat[row * 2]!;
    expect([height !== 0, splat !== 0, height !== splat]).toEqual([true, true, true]);
    // each map's level went once, and once more for each time the device said it was gone
    expect([first === height || first === splat, sent(first), sent(first === height ? splat : height)]).toEqual([true, 3, 2]);
    expect([...said.keys()].sort()).toEqual([height, splat].sort());

    // what ends it: the device has them, so nothing more is sent, and nothing more is asked
    const [sentBefore, askedBefore] = [writes.mock.calls.length, answers.mock.calls.length];
    await r.frames(8);
    expect([writes.mock.calls.length, answers.mock.calls.length]).toEqual([sentBefore, askedBefore]);
    // the handles stand, and so does the terrain's row
    expect([r.host.table(TERRAIN).height[row], r.host.table(TERRAIN).splat[row * 2], live()]).toEqual([height, splat, row]);
    // (the details' table grew once: `terrainDetails.terrain.test.ts`)
    expect(r.refused().filter((line) => !line.startsWith("createRefused ") && !line.includes("table 30 is full"))).toEqual([]);
  });
});

describe("a World built again in the rows it held draws as it did (K55): terrains", () => {
  it("two terrains with grass, blades of a material asset and scattered cubes", async () => {
    const r = (reuse.now = await new CoreReuse().start("High", await files()));
    const seen: ReturnType<typeof terrains>[] = [];
    const place = (name: string, at: readonly [number, number, number]) => async (): Promise<void> => {
      const node = GameObject.create(name);
      node.transform!.position.set(...at);
      const terrain = node.addBehavior(Terrain, { terrain: `asset:terrain/${name}.terrain.json` });
      // its asset is read by the plugin's service, in the World's steps
      for (let i = 0; i < 200 && !terrain.loaded; i++) {
        await new Promise((done) => setTimeout(done, 5));
        r.engine.step(1 / 60);
      }
      expect(terrain.loaded).toBe(true);
    };
    let last = "", same = 0;
    const built = await builtAgain(
      r,
      // (the camera stands at (0, 0.5, -5) looking along +Z: 17 m over the ground's near edge, the hill before it)
      (order) => inOrder(order, [place("ground", [-50, -17, -35]), place("hill", [-32, -14, 0])]),
      () => {},
      async () => void seen.push(terrains(r)),
      () => {
        // both terrains' rows live with patches listed, details of each terrain, and nothing more arriving for 12 frames (the plugin places a few cells a frame)
        const now = terrains(r), text = JSON.stringify(now);
        same = text === last ? same + 1 : 0;
        last = text;
        return now.terrains.length === 2 && now.patches > 0 && new Set(now.details.map((line) => line.split(" bounds")[0])).size === 2 && same >= 12 && r.drew("geometry", "colour", "shadow0");
      },
    );
    for (const table of [TABLE_TERRAIN, TABLE_TERRAIN_DETAIL, TABLE_MATERIAL, TABLE_MESH]) expect(built.held.get(table)?.length ?? 0, `rows held of table ${table}`).toBeGreaterThan(0);
    expect(seen[0]!.details.length).toBeGreaterThan(2);
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
    // (the details' rows are made as the plugin places cells: the rows come back in another order; and the first build
    // finds table 30 full once, which the next frame's reserve mends: `terrainDetails.terrain.test.ts`)
    expectSame(built, false, (line) => line.startsWith("createRefused ") || line.includes("table 30 is full"));
  });
});
