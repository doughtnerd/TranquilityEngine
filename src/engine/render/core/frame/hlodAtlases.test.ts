// An approximate HLOD proxy's baked atlases on the core frame (task D24b, item 2), through the surface on the null
// device: the World's rows (`worldRows.ts`, which owns `hlodRows.ts`) and the material writer with the engine's
// texture source over a decoder the test gives (Node has no `createImageBitmap`), the core's own material table read
// back.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, SceneManager } from "../../../index";
import { meshesIfLoaded, type ModelMesh, type SurfaceInfo, type TextureInfo } from "../../../scene/models";
import { Graphics } from "../../Graphics";
import { hlodProxiesOf } from "../../hlod/proxies";
import { BATCH, DRAWABLE, DRAWABLE_FLAGS, MATERIAL } from "../abi";
import type { CoreHost } from "../CoreHost";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type RowWriter } from "./hooks";
import { materialRowsWith, type MaterialTextureRef } from "./materialRows";
import { materialTexturesWith, type DecodedImage } from "./materialTextures";
import { worldRows } from "./worldRows";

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

/** Each atlas's bytes: one PNG signature apiece, told apart by their last byte (the decoder never reads them). */
const atlas = (k: number): TextureInfo => ({ image: null, src: null, bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, k]), mimeType: "image/png" });
const [albedo, normal, orm, emissive] = [1, 2, 3, 4].map(atlas) as [TextureInfo, TextureInfo, TextureInfo, TextureInfo];

let host: CoreHost | null = null;
let surface: CoreSurface | null = null;
let asked: MaterialTextureRef[] = [];
const removers: (() => void)[] = [];
let tier = "";

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  asked = [];
  const decode = (texture: MaterialTextureRef): Promise<DecodedImage> => {
    asked.push(texture);
    return Promise.resolve({ width: 4, height: 4, data: new Uint8Array(4 * 4 * 4).fill(128) });
  };
  removers.push(
    registerRowWriter(() => worldRows),
    registerRowWriter(() => materialRowsWith(materialTexturesWith(decode))),
    registerRowWriter(() => (context): RowWriter => {
      host = context.host;
      return { sync() {} };
    }),
  );
});

afterEach(() => {
  surface?.dispose();
  surface = null;
  host = null;
  for (const off of removers.splice(0)) off();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("an approximate HLOD proxy's baked atlases on the core frame (task D24b)", () => {
  it("binds the albedo, ORM and emissive atlases in its material row, and not the object-space normal atlas", async () => {
    const world = World.require();
    const cube = meshesIfLoaded("builtin:cube")![0]!;
    // the baked material as `models/hlod/proxyFile.ts` writes it, emissive scale 3
    const baked: SurfaceInfo = { name: "hlod/l/1_0", color: [1, 1, 1], opacity: 1, transparent: false, metalness: 1, roughness: 1, doubleSided: false, map: albedo, normalMap: normal, metalRoughMap: orm, occlusionMap: orm, emissiveMap: emissive, emissive: [3, 3, 3] };
    const mesh: ModelMesh = { name: "0", data: cube.data, surfaces: [baked] };
    const header = { cell: "1,0,0", layer: "l", origin: [0, 0, 20], bounds: [-0.5, -0.5, 19.5, 0.5, 0.5, 20.5], triangles: 12, sourceTriangles: 48, materials: [""], baked: { name: "hlod/l/1_0", textures: { albedo: "a", normal: "n", orm: "o", emissive: "e" }, emissiveScale: 3, normalSpace: "object" } };
    const proxies = hlodProxiesOf(world);
    proxies.decoded.push({ header: header as never, meshes: [mesh] });
    proxies.opacity = new Float32Array([1]);
    proxies.version++;
    const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
    expect(await s.started).toBe(true);
    for (let i = 0; i < 4; i++) {
      s.sync(world);
      s.render(world);
      await tick();
    }
    const d = host!.table(DRAWABLE), b = host!.table(BATCH), m = host!.table(MATERIAL);
    let row = 0;
    for (let r = 1; r < d.flags.length; r++) if (d.flags[r]! & DRAWABLE_FLAGS.LIVE && d.block[r] !== 0) row = r;
    expect(row).not.toBe(0);
    const material = b.material[d.levelBatch[row * 8]!]!;
    const textures = [m.baseColorTexture[material]!, m.normalTexture[material]!, m.metalRoughTexture[material]!, m.emissiveTexture[material]!];
    expect(textures[0]).not.toBe(0); // the albedo atlas
    expect(textures[1]).toBe(0); // the normal atlas is in object space: not read as a tangent-space map
    expect(textures[2]).not.toBe(0); // the ORM atlas: roughness G, metalness B
    expect(textures[3]).not.toBe(0); // the emissive atlas
    expect(new Set([textures[0], textures[2], textures[3]]).size).toBe(3);
    expect(Array.from(m.emissive.subarray(material * 4, material * 4 + 3))).toEqual([3, 3, 3]);
    expect([m.metallic[material], m.roughness[material]]).toEqual([1, 1]);
    expect(asked).not.toContain(normal);
  });
});
