import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { meshesIfLoaded } from "../../../scene/models";
import { Graphics } from "../../Graphics";
import { hlodProxiesOf } from "../../hlod/proxies";
import { LODGroup, MeshRenderer } from "../../meshRenderer";
import { BATCH, BATCH_FLAGS, DRAWABLE, DRAWABLE_FLAGS, MATERIAL, MATERIAL_SURFACE_CUTOUT, MATERIAL_SURFACE_OPAQUE, MATERIAL_SURFACE_TRANSPARENT, OCCLUSION_ROLE_PROXY, STATIC_BLOCK, STATIC_BLOCK_FLAGS, TABLE_BATCH, TABLE_DRAWABLE, TABLE_MATERIAL } from "../abi";
import type { CoreHost } from "../CoreHost";
import { renderCoreSwitches } from "../flags";
import { Occluders } from "../Occluders";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type RowWriter } from "./hooks";
import "./parts";

/** Just enough DOM for a surface in Node (as `worldRows.test.ts`). */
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

let host: CoreHost | null = null;
let unregister: (() => void)[] = [];
let surface: CoreSurface | null = null;
let tier = "";
/** The project's files, served as they are now (a test changes one and calls `Assets.notifyChanged`). */
let files: Record<string, unknown> = {};

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Assets.clearSources();
  files = { "s.json": { format: "myco.scene@1", nodes: [] }, "red.material.json": { format: "myco.material@1", shader: "lit", color: "#ff0000" } };
  Assets.addSource(Assets.fromObject(files));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  unregister = [
    registerRowWriter(() => (context): RowWriter => {
      host = context.host;
      return { sync() {} };
    }),
  ];
});

afterEach(() => {
  surface?.dispose();
  surface = null;
  host = null;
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

async function frames(s: CoreSurface, world: World, n = 1): Promise<void> {
  for (let i = 0; i < n; i++) {
    s.sync(world);
    s.render(world);
    await tick();
  }
}

const live = (table: number): number => host!.diagnostics().rowsLive[table]!;

/** The live drawable rows of a static block or proxy (a `block`), in row order. */
function blockDrawables(): number[] {
  const t = host!.table(DRAWABLE), rows: number[] = [];
  for (let row = 1; row < t.flags.length; row++) if (t.flags[row]! & DRAWABLE_FLAGS.LIVE && t.block[row] !== 0) rows.push(row);
  return rows;
}

describe("a World's HLOD proxies on the core frame (task D24)", () => {
  it("draws a decoded proxy as a block row the selection's opacity shows, fades and hides, with twin batches", async () => {
    const world = World.require();
    const proxies = hlodProxiesOf(world);
    const cube = meshesIfLoaded("builtin:cube")!;
    const header = { cell: "1,0,0", layer: "hlod", origin: [100, 0, -50], bounds: [99.5, -0.5, -50.5, 100.5, 0.5, -49.5], triangles: 12, sourceTriangles: 48, materials: ["red.material.json"], casterTexel: 2 };
    proxies.decoded.push({ header: header as never, meshes: cube });
    proxies.opacity = new Float32Array([0]);
    proxies.version++;
    const s = await start(world);
    await frames(s, world, 1);
    // the first proxy has its rows in the frame it is there, and none was refused (P13)
    expect([host!.diagnostics().createRefused, blockDrawables().length]).toEqual([0, 1]);
    // past the frames it is listed at a fade that keeps no pixel: until nothing is left to make, its pipelines among them
    for (let i = 0; i < 60 && !host!.diagnostics().pipelinesSettled; i++) await frames(s, world, 1);
    await frames(s, world, 2);
    const rows = blockDrawables();
    expect(rows).toHaveLength(1);
    const d = host!.table(DRAWABLE), sb = host!.table(STATIC_BLOCK), b = host!.table(BATCH), mat = host!.table(MATERIAL);
    const row = rows[0]!, block = d.block[row]!;
    expect(d.flags[row]).toBe(DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE | DRAWABLE_FLAGS.OCCLUDABLE | DRAWABLE_FLAGS.CAST_SHADOW | DRAWABLE_FLAGS.RECEIVE_SHADOW | DRAWABLE_FLAGS.FADE);
    expect([d.occlusionRole[row], d.owner[row], d.layerMask[row]]).toEqual([OCCLUSION_ROLE_PROXY, 0, 1]);
    expect([d.world[row * 16 + 12], d.world[row * 16 + 13], d.world[row * 16 + 14]]).toEqual([100, 0, -50]);
    // its batch, and the batch's crossfade twin: the same draw with `FADE`
    const batch = d.levelBatch[row * 8]!, twin = b.fadeBatch[batch]!;
    expect(twin).not.toBe(0);
    expect(b.flags[twin]! & BATCH_FLAGS.FADE).toBe(BATCH_FLAGS.FADE);
    expect(b.flags[batch]! & BATCH_FLAGS.FADE).toBe(0);
    expect([b.mesh[twin], b.material[twin]]).toEqual([b.mesh[batch], b.material[batch]]);
    // the merged proxy's mesh draws its material asset
    expect(Array.from(mat.baseColor.subarray(b.material[batch]! * 4, b.material[batch]! * 4 + 3))).toEqual([1, 0, 0]);
    // opacity 0: hidden
    expect([sb.flags[block], sb.layerMask[block], sb.fade[block], sb.casterTexel[block]]).toEqual([STATIC_BLOCK_FLAGS.LIVE | STATIC_BLOCK_FLAGS.PROXY, 0, 0, 2]);
    expect(Array.from(sb.bounds.subarray(block * 6, block * 6 + 6))).toEqual(header.bounds);

    proxies.opacity[0] = 0.25; // fading in
    await frames(s, world, 1);
    expect([sb.layerMask[block], sb.fade[block]]).toEqual([0xffffffff, -0.25]);
    proxies.opacity[0] = 1; // whole
    await frames(s, world, 1);
    expect([sb.layerMask[block], sb.fade[block]]).toEqual([0xffffffff, 0]);
    const writes = vi.spyOn(host!.meshes, "writeStaticBlock");
    await frames(s, world, 3);
    expect(writes).not.toHaveBeenCalled(); // a steady opacity writes nothing

    const drawables = live(TABLE_DRAWABLE);
    proxies.decoded[0] = null; // dropped
    proxies.version++;
    await frames(s, world, 2);
    expect(blockDrawables()).toEqual([]);
    expect(live(TABLE_DRAWABLE)).toBe(drawables - 1);
    expect(live(TABLE_BATCH)).toBe(0); // the batch and its twin went with their last user
  });

  it("dissolves a proxy out by the complement of the pattern its children dissolve in with (C2)", async () => {
    const world = World.require();
    const proxies = hlodProxiesOf(world);
    const cube = meshesIfLoaded("builtin:cube")!;
    const header = { cell: "0,0,0", layer: "hlod", origin: [0, 0, 20], bounds: [-0.5, -0.5, 19.5, 0.5, 0.5, 20.5], triangles: 12, sourceTriangles: 48, materials: ["red.material.json"], casterTexel: 0 };
    proxies.decoded.push({ header: header as never, meshes: cube }, { header: { ...header, cell: "1,0,0" } as never, meshes: cube });
    proxies.opacity = new Float32Array([1, 0]);
    proxies.target = new Uint8Array([1, 0]);
    proxies.version++;
    const s = await start(world);
    await frames(s, world, 4);
    const d = host!.table(DRAWABLE), sb = host!.table(STATIC_BLOCK);
    const [parent, child] = blockDrawables().map((row) => d.block[row]!) as [number, number];
    expect([sb.fade[parent], sb.layerMask[parent]]).toEqual([0, 0xffffffff]);
    // The parent gives way to the child. The shader keeps the ranks at or above 16 · f of a positive fade, and those
    // below 16 · |f| of a negative one: 0.25 and -0.25 share no pixel and leave none out.
    proxies.target.set([0, 1]);
    proxies.opacity.set([0.75, 0.25]);
    await frames(s, world, 1);
    expect([sb.fade[parent], sb.fade[child]]).toEqual([0.25, -0.25]);
    expect([sb.layerMask[parent], sb.layerMask[child]]).toEqual([0xffffffff, 0xffffffff]);
    // turned round at the same opacities: the complement still
    proxies.target.set([1, 0]);
    await frames(s, world, 1);
    expect([sb.fade[parent], sb.fade[child]]).toEqual([-0.75, 0.75]);
    proxies.opacity.set([1, 0]);
    await frames(s, world, 1);
    expect([sb.fade[parent], sb.layerMask[parent], sb.fade[child], sb.layerMask[child]]).toEqual([0, 0xffffffff, 0, 0]);
  });

  it("answers that a proxy can be drawn once its rows are made, its meshes sent and its pipelines made (C7)", async () => {
    const world = World.require();
    const proxies = hlodProxiesOf(world);
    const header = { cell: "0,0,0", layer: "hlod", origin: [0, 0, 20], bounds: [-0.5, -0.5, 19.5, 0.5, 0.5, 20.5], triangles: 12, sourceTriangles: 48, materials: ["red.material.json"], casterTexel: 0 };
    const s = await start(world);
    await frames(s, world, 1);
    expect(proxies.drawable, "the core frame answers for its World's proxies").not.toBeNull();
    // the core has no room for the mesh's bytes: the proxy is not drawable, whatever was decoded
    const refuse = vi.spyOn(host!, "meshAlloc").mockReturnValue(0);
    proxies.decoded.push({ header: header as never, meshes: meshesIfLoaded("builtin:cube")! });
    proxies.opacity = new Float32Array([0]);
    proxies.target = new Uint8Array([0]);
    proxies.version++;
    await frames(s, world, 4);
    expect(blockDrawables()).toHaveLength(1);
    expect(proxies.drawable!(0)).toBe(false);
    refuse.mockRestore();
    await frames(s, world, 1);
    expect(proxies.drawable!(0), "its first draw's pipelines are still to be asked for").toBe(false);
    await frames(s, world, 4);
    expect(proxies.drawable!(0)).toBe(true);
    const sb = host!.table(STATIC_BLOCK), block = host!.table(DRAWABLE).block[blockDrawables()[0]!]!;
    expect([sb.layerMask[block], sb.fade[block]], "hidden until the selection draws it").toEqual([0, 0]);
    s.dispose();
    surface = null;
    expect(proxies.drawable).toBeNull();
  });

  it("names each proxy mesh's occluder in its drawable, declared to the core, and gives it back with the proxy (task D24b)", async () => {
    const was = renderCoreSwitches.extraction;
    renderCoreSwitches.extraction = true; // the declarations' switch (`Occluders`), reported for the core frame
    try {
      const world = World.require();
      const proxies = hlodProxiesOf(world);
      const header = { cell: "1,0,0", layer: "hlod", origin: [0, 0, 20], bounds: [-0.5, -0.5, 19.5, 0.5, 0.5, 20.5], triangles: 12, sourceTriangles: 48, materials: ["red.material.json"], casterTexel: 0 };
      proxies.decoded.push({ header: header as never, meshes: meshesIfLoaded("builtin:cube")! });
      proxies.opacity = new Float32Array([1]);
      proxies.version++;
      const s = await start(world);
      await frames(s, world, 3);
      const d = host!.table(DRAWABLE);
      const row = blockDrawables()[0]!;
      expect(d.occlusionRole[row]).toBe(OCCLUSION_ROLE_PROXY);
      const id = d.occluder[row]!;
      expect(id).not.toBe(0); // its stand-in (the cube's own 12 triangles), opaque
      const flush = vi.spyOn(Occluders.prototype, "flush");
      await frames(s, world, 2);
      for (const result of flush.mock.results) expect(result.value).toBe(true); // nothing left to declare
      proxies.decoded[0] = null;
      proxies.version++;
      await frames(s, world, 2);
      expect(blockDrawables()).toEqual([]);
    } finally {
      renderCoreSwitches.extraction = was;
    }
  });

  it("follows a merged proxy's material file, and occludes only while it is opaque (H1)", async () => {
    const world = World.require();
    const proxies = hlodProxiesOf(world);
    const header = { cell: "1,0,0", layer: "hlod", origin: [0, 0, 20], bounds: [-0.5, -0.5, 19.5, 0.5, 0.5, 20.5], triangles: 12, sourceTriangles: 48, materials: ["late.material.json"], casterTexel: 0 };
    proxies.decoded.push({ header: header as never, meshes: meshesIfLoaded("builtin:cube")! });
    proxies.opacity = new Float32Array([1]);
    proxies.version++;
    const declared = vi.spyOn(Occluders.prototype, "occluder");
    const s = await start(world);
    await frames(s, world, 4);
    const row = blockDrawables()[0]!;
    const seen = (): { kind: number; culled: boolean; twin: number; occludes: boolean } => {
      const d = host!.table(DRAWABLE), b = host!.table(BATCH), batch = d.levelBatch[row * 8]!;
      expect(b.flags[batch]! & BATCH_FLAGS.LIVE).toBe(BATCH_FLAGS.LIVE);
      return { kind: host!.table(MATERIAL).surface[d.matFirst[row]!]!, culled: (b.flags[batch]! & BATCH_FLAGS.GPU_CULLED) !== 0, twin: b.flags[b.fadeBatch[batch]!]! & BATCH_FLAGS.FADE, occludes: d.occluder[row] !== 0 };
    };
    const twin = BATCH_FLAGS.FADE;
    expect(seen()).toEqual({ kind: MATERIAL_SURFACE_OPAQUE, culled: true, twin, occludes: true }); // not there yet: the default surface, which is opaque
    const rows = [live(TABLE_DRAWABLE), live(TABLE_BATCH), live(TABLE_MATERIAL)];
    const write = async (file: object): Promise<void> => {
      files["late.material.json"] = { format: "myco.material@1", ...file };
      Assets.notifyChanged("late.material.json");
      await frames(s, world, 3);
    };
    await write({ color: "#ff0000" });
    expect(seen()).toEqual({ kind: MATERIAL_SURFACE_OPAQUE, culled: true, twin, occludes: true });
    await write({ color: "#ff0000", alphaMode: "cutout" });
    expect(seen()).toEqual({ kind: MATERIAL_SURFACE_CUTOUT, culled: true, twin, occludes: false });
    await write({ color: "#ff000080" });
    expect(seen()).toEqual({ kind: MATERIAL_SURFACE_TRANSPARENT, culled: false, twin, occludes: false });
    expect(blockDrawables()).toEqual([row]);
    expect([live(TABLE_DRAWABLE), live(TABLE_BATCH), live(TABLE_MATERIAL)]).toEqual(rows);
    const asked = declared.mock.calls.length;
    await frames(s, world, 3);
    expect(declared.mock.calls.length, "a steady frame asks nothing").toBe(asked);
  });
});

describe("a crossfading LOD group's rows on the core frame (task D24, R109)", () => {
  it("flags its renderers' rows FADE and gives their batches crossfade twins, while its group crossfades", async () => {
    const world = World.require();
    const node = GameObject.create("group");
    const group = node.addBehavior(LODGroup, { levels: [0.5, 0.2, 0.05], size: 2 }) as LODGroup;
    group.fade = "crossfade";
    const r = GameObject.create("m", { parent: node }).addBehavior(MeshRenderer, { mesh: "builtin:cube" }) as MeshRenderer;
    const lone = GameObject.create("lone").addBehavior(MeshRenderer, { mesh: "builtin:cube" }) as MeshRenderer;
    const s = await start(world);
    await frames(s, world, 3);
    const rowOf = (m: MeshRenderer): number => {
      const t = host!.table(DRAWABLE);
      for (let row = 1; row < t.owner.length; row++) if (t.owner[row] === m.node.entity && t.flags[row]! & DRAWABLE_FLAGS.LIVE) return row;
      return 0;
    };
    let d = host!.table(DRAWABLE), b = host!.table(BATCH);
    const faded = rowOf(r), plain = rowOf(lone);
    expect(d.flags[faded]! & DRAWABLE_FLAGS.FADE).toBe(DRAWABLE_FLAGS.FADE);
    expect(d.flags[plain]! & DRAWABLE_FLAGS.FADE).toBe(0);
    for (let k = 0; k < 8; k++) {
      const batch = d.levelBatch[faded * 8 + k]!;
      expect(b.fadeBatch[batch]).not.toBe(0);
      expect(b.flags[b.fadeBatch[batch]!]! & BATCH_FLAGS.FADE).toBe(BATCH_FLAGS.FADE);
    }
    expect(b.fadeBatch[d.levelBatch[plain * 8]!]).toBe(0);

    Graphics._apply("Low"); // a tier with no crossfade: the rows snap
    expect(Graphics.tier.lodCrossfade).toBe(false);
    GameObject.create("poke"); // a structure change: the renderers' flags are looked at again
    await frames(s, world, 3);
    d = host!.table(DRAWABLE);
    b = host!.table(BATCH);
    expect(d.flags[rowOf(r)]! & DRAWABLE_FLAGS.FADE).toBe(0);
    expect(b.fadeBatch[d.levelBatch[rowOf(r) * 8]!]).toBe(0);
  });

  it("follows the group's `fade` changed alone, and the tier's switch, with no other change in the World (task D24b)", async () => {
    const world = World.require();
    const node = GameObject.create("group");
    const group = node.addBehavior(LODGroup, { levels: [0.5, 0.2, 0.05], size: 2 }) as LODGroup;
    group.fade = "crossfade";
    const r = GameObject.create("m", { parent: node }).addBehavior(MeshRenderer, { mesh: "builtin:cube" }) as MeshRenderer;
    const s = await start(world);
    await frames(s, world, 3);
    const fades = (): boolean => {
      const t = host!.table(DRAWABLE);
      for (let row = 1; row < t.owner.length; row++) if (t.owner[row] === r.node.entity && t.flags[row]! & DRAWABLE_FLAGS.LIVE) return (t.flags[row]! & DRAWABLE_FLAGS.FADE) !== 0;
      throw new Error("no row");
    };
    expect(fades()).toBe(true);
    group.fade = "none"; // alone: no membership change
    await frames(s, world, 2);
    expect(fades()).toBe(false);
    group.fade = "crossfade";
    await frames(s, world, 2);
    expect(fades()).toBe(true);
    Graphics._apply("Low"); // the tier's switch alone
    await frames(s, world, 2);
    expect(fades()).toBe(false);
    Graphics._apply("High");
    await frames(s, world, 2);
    expect(fades()).toBe(true);
  });
});
