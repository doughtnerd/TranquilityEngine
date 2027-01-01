// A streamed cell's crossfade with the HLOD proxy that stands for it (task D14 part 2 of CM3, the fade twins; ADR 0786
// §2.1), from a real World on the null device (`coreReach.testSupport.ts`): one cell of two static rows and one
// proxy over it, the selection's answer set as `HlodProxyView` leaves it (`render/hlod/proxies.ts`). What is read
// back is the core's static block rows (table 23: the cell's and the proxy's `fade` and `layer_mask`), the cell's
// batches, and the draw log.
//
// No renderer drew a cell's side of this fade before (Babylon's apply half never read `cellFade`), so the reference
// is the rule, stated here and in `native/render/crates/render-shader/tests/fade_twins.rs`:
// - the cell's `fade` is the proxy's negated, in every bit, at every opacity (here); the template then keeps each
//   pixel in exactly one of the two, in the views and in the shadow maps (`fade_twins.rs`, by the template's text);
// - at the ends nothing pops: under a whole proxy the cell is listed and keeps no pixel (and is ready there, so the
//   selection can start the fade), and once the proxy is gone the cell is whole.
import { afterEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { loadModel, meshesIfLoaded } from "../../../scene/models";
import { NO_INDEX } from "../../../scene/partition/cellFile";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { hlodProxiesOf } from "../../hlod/proxies";
import { STATIC_ROW, STATIC_ROW_FLAGS, staticBlockRoute, type StaticBlockCell } from "../../staticBlocks";
import { BATCH, BATCH_FLAGS, DRAWABLE, DRAWABLE_FLAGS, STATIC_BLOCK, STATIC_BLOCK_FLAGS, TABLE_BATCH } from "../abi";
import { CASTER, CoreReach, everyOf, quad, VIEWS } from "./coreReach.testSupport";

const reach = { now: null as CoreReach | null };
afterEach(() => {
  reach.now?.end();
  reach.now = null;
});

const CELL = 7;
const CASTERS = ["sun", "spot", "point"] as const;
const ALL_LAYERS = 0xffffffff;
/** The fade of a cell listed with no pixel kept (`staticBlockRows.ts`' `HIDDEN`), as the table holds it. */
const NO_PIXEL = Math.fround(-1e-6);

/** The cell: two rows of the quad, casting and receiving, on content layer 0. */
function cell(): StaticBlockCell {
  const words = new Uint32Array(2 * STATIC_ROW.WORDS), floats = new Float32Array(words.buffer);
  for (let i = 0; i < 2; i++) {
    words[i * STATIC_ROW.WORDS + STATIC_ROW.MATERIAL] = NO_INDEX;
    words[i * STATIC_ROW.WORDS + STATIC_ROW.FLAGS] = STATIC_ROW_FLAGS.CASTS | STATIC_ROW_FLAGS.RECEIVES;
    floats.set([1, 0, 0, i * 0.2, 0, 1, 0, 0.5, 0, 0, 1, 0], i * STATIC_ROW.WORDS + STATIC_ROW.MATRIX);
  }
  return { key: CELL, header: { origin: [0, 0, 0], assets: [0], layerRuns: [{ layer: 0, draws: 2 }] }, json: { statics: { entries: [], materialSets: [] } }, draws: { words, floats, rows: 2 } };
}

/**
 * The selection's answer for the one cell and the one proxy over it: the proxy at `opacity`, wanted drawn (`target` 1,
 * dissolving in) or not (0, dissolving out), and the cell with a share of the fade (`shown`: active and ready) or none.
 */
function select(opacity: number, target: 0 | 1, shown: boolean): void {
  const proxies = hlodProxiesOf(World.require());
  proxies.opacity = Float32Array.of(opacity);
  proxies.target = Uint8Array.of(target);
  proxies.cellFade = Float32Array.of(shown ? 1 - opacity : 0);
  proxies.cellProxy = Int32Array.of(opacity > 0 ? 0 : -1);
}

/**
 * A World whose cell is shown, settled. `proxy`: its partition has an HLOD proxy over the cell, "over" whole over it
 * from the start (the cell comes near under its proxy), "loaded" loaded and not drawing (the cell is there first, and
 * the proxy warms as the product's does: `hlodRows.ts` lists it with no pixel kept until its pipelines are made);
 * "none": the World streams no HLOD proxies. Answers the cell's `fade` in its first frame.
 */
async function streamed(r: CoreReach, proxy: "over" | "loaded" | "none"): Promise<number> {
  let first = NaN;
  // (the proxy's mesh is another than the cell's, so each side has batches of its own)
  await r.start("High", { "opaque.gltf": quad(), "proxy.gltf": quad(["uv2"]) }, async () => {
    await loadModel("opaque.gltf");
    await loadModel("proxy.gltf");
    const world = World.require();
    if (proxy !== "none") {
      const proxies = hlodProxiesOf(world);
      proxies.cells = new Map([[CELL, 0]]);
      const header = { cell: "0,0,0", layer: "hlod", origin: [0, 0.5, 0], bounds: [-0.5, 0, -0.5, 0.5, 1, 0.5], triangles: 2, sourceTriangles: 8, materials: [""], casterTexel: 0 };
      proxies.decoded.push({ header: header as never, meshes: meshesIfLoaded("proxy.gltf")! });
      proxies.version++;
      if (proxy === "over") select(1, 1, false);
      else select(0, 0, false);
    }
    const route = staticBlockRoute(world);
    route.bind(["opaque.gltf"]);
    await r.frames(1); // the core's writer takes the World's blocks
    route.blocks.show(cell(), 1);
    await r.frames(1);
    first = blocks(r).cell;
  });
  return first;
}

/** The two static block rows as the core holds them: the cell's and the proxy's `fade`, and whether each is shown. */
function blocks(r: CoreReach): { cell: number; proxy: number; cellShown: boolean; proxyShown: boolean } {
  const t = r.host.table(STATIC_BLOCK), out = { cell: NaN, proxy: NaN, cellShown: false, proxyShown: false };
  for (let row = 1; row < t.flags.length; row++) {
    if ((t.flags[row]! & STATIC_BLOCK_FLAGS.LIVE) === 0) continue;
    const shown = t.layerMask[row] === ALL_LAYERS;
    if (t.flags[row]! & STATIC_BLOCK_FLAGS.PROXY) [out.proxy, out.proxyShown] = [t.fade[row]!, shown];
    else [out.cell, out.cellShown] = [t.fade[row]!, shown];
  }
  return out;
}

/** The batches the cell's drawables draw with, and each one's crossfade twin (0: none). */
function cellBatches(r: CoreReach): { batch: number; twin: number; twinFlags: number }[] {
  const d = r.host.table(DRAWABLE), sb = r.host.table(STATIC_BLOCK), b = r.host.table(BATCH), out = new Map<number, { batch: number; twin: number; twinFlags: number }>();
  for (let row = 1; row < d.flags.length; row++) {
    const block = d.block[row]!;
    if ((d.flags[row]! & DRAWABLE_FLAGS.LIVE) === 0 || block === 0 || sb.flags[block]! & STATIC_BLOCK_FLAGS.PROXY) continue;
    const batch = d.levelBatch[row * 8]!, twin = b.fadeBatch[batch]!;
    out.set(batch, { batch, twin, twinFlags: twin === 0 ? 0 : b.flags[twin]! });
  }
  return [...out.values()];
}

describe("a streamed cell's crossfade with the proxy that stands for it", () => {
  it("keeps no pixel under a whole proxy, is ready there, and is whole once the proxy is gone", async () => {
    const r = (reach.now = new CoreReach());
    expect(await streamed(r, "over")).toBe(NO_PIXEL);
    expect(r.refused()).toEqual([]);
    // the proxy whole, the cell listed in its batch's fading twin with a fade that keeps nothing
    expect(blocks(r)).toEqual({ cell: NO_PIXEL, proxy: 0, cellShown: true, proxyShown: true });
    const batches = cellBatches(r);
    expect(batches).toHaveLength(1);
    expect(batches[0]!.twin).not.toBe(0);
    expect(batches[0]!.twinFlags & BATCH_FLAGS.FADE).toBe(BATCH_FLAGS.FADE);
    // its pipelines were asked for and made: the selection may start the fade (`cellShown` asks this)
    expect(staticBlockRoute(World.require()).drawn(CELL)).toBe(true);
    expect(r.reached()).toEqual(everyOf("High"));
    // the proxy gone (the fade ran out): the cell whole, in its own batch
    select(0, 0, true);
    await r.frames(2);
    expect(blocks(r)).toEqual({ cell: 0, proxy: 0, cellShown: true, proxyShown: false });
    expect(r.refused()).toEqual([]);
  }, 120_000);

  it("gives the cell the proxy's fade negated, in every bit, each way and at every opacity", async () => {
    const r = (reach.now = new CoreReach());
    // The cell first, with no proxy drawing over it. Until it is ready it is whole and listed in its fading batches
    // (every pixel kept), so the pipelines its first fade draws with are made by then; ready, it is whole.
    expect(await streamed(r, "loaded")).toBe(Math.fround(1e-6));
    expect(staticBlockRoute(World.require()).drawn(CELL)).toBe(true);
    select(0, 0, true);
    await r.frames(2);
    expect(blocks(r)).toMatchObject({ cell: 0, cellShown: true, proxyShown: false });
    // the cell alone and whole: the pipelines a batch that does not fade draws with
    r.forget();
    await r.frames(2);
    const whole = Object.fromEntries(VIEWS.map((pass) => [pass, r.pipelines(pass)]));
    for (const pass of VIEWS) expect(whole[pass]!.length, pass).toBeGreaterThan(0);
    // opacities as the selection steps them over 8, 20 and 30 frames (single precision), and one beside a threshold's half step
    const steps = (frames: number): number[] => {
      const out: number[] = [];
      for (let o = Math.fround(1 / frames); o < 1; o = Math.fround(Math.min(1, o + 1 / frames))) out.push(o);
      return out;
    };
    const opacities = [...steps(8), ...steps(20), ...steps(30), Math.fround(0.09375), Math.fround(0.3)];
    r.forget();
    for (const o of opacities) {
      // the proxy dissolves out over the cell coming in: `1 - o` and its negative
      select(o, 0, true);
      await r.frames(1);
      let now = blocks(r);
      expect([now.proxy, now.cell, now.proxyShown, now.cellShown], `out at ${o}`).toEqual([Math.fround(1 - o), -Math.fround(1 - o), true, true]);
      // the proxy dissolves in over the cell going out: `-o` and its negative
      select(o, 1, true);
      await r.frames(1);
      now = blocks(r);
      expect([now.proxy, now.cell, now.proxyShown, now.cellShown], `in at ${o}`).toEqual([-o, o, true, true]);
    }
    // both sides drew in every pass while they faded, each from its fading batch and never from a whole one: in the
    // views two draws a frame, with none of the whole cell's pipelines; in the shadow maps the casters' fading
    // variant; nothing was refused
    expect(r.refused()).toEqual([]);
    expect(r.reached()).toEqual(everyOf("High"));
    for (const pass of VIEWS) {
      expect(r.pipelines(pass).length, pass).toBeGreaterThan(0);
      expect(r.pipelines(pass).filter((key) => whole[pass]!.includes(key)), pass).toEqual([]);
      const frames = new Map<number, number>();
      for (const draw of r.drawn(pass)) frames.set(draw.frame, (frames.get(draw.frame) ?? 0) + 1);
      // (from the first frame of the fade: neither side waits for a pipeline)
      expect([...frames.values()].join(""), pass).toEqual("2".repeat(2 * opacities.length));
    }
    for (const pass of CASTERS) {
      expect(r.pipelines(pass).length, pass).toBeGreaterThan(0);
      expect(r.pipelines(pass).every((key) => (key & CASTER.FADE) !== 0), pass).toBe(true);
    }
    // the proxy whole over a cell that is leaving (its share 0): no pixel of the cell, then the route hides it
    select(1, 1, true);
    await r.frames(1);
    expect(blocks(r)).toEqual({ cell: NO_PIXEL, proxy: 0, cellShown: true, proxyShown: true });
    staticBlockRoute(World.require()).blocks.hide(CELL);
    await r.frames(1);
    expect(blocks(r).cellShown).toBe(false);
    // a cell with no share while a proxy fades over it (not ready yet, say): no pixel either
    staticBlockRoute(World.require()).blocks.show(cell(), 1);
    select(0.5, 1, false);
    await r.frames(1);
    expect(blocks(r)).toEqual({ cell: NO_PIXEL, proxy: -0.5, cellShown: true, proxyShown: true });
    expect(r.refused()).toEqual([]);
  }, 120_000);

  it("writes a block's rows only when its fade moved, and allocates nothing in a frame of the fade", async () => {
    const r = (reach.now = new CoreReach());
    await streamed(r, "loaded");
    select(0.5, 0, true);
    await r.frames(2);
    const written = vi.spyOn(r.host.meshes, "writeStaticBlock");
    await r.frames(3);
    expect(written.mock.calls.length).toBe(0);
    select(0.25, 0, true);
    await r.frames(1);
    expect(written.mock.calls.length).toBe(2); // the cell's row and the proxy's
    written.mockRestore();
    // a frame in which the fade holds (and one with no proxy over the cell) allocates nothing
    const frame = (): void => void r.frames(1);
    expect(await steadyAllocations(/render\/core\/frame\/(staticBlockRows|hlodRows)\.ts/, frame, { tries: 40 })).toEqual([]);
    select(0, 0, true);
    await r.frames(2);
    expect(await steadyAllocations(/render\/core\/frame\/(staticBlockRows|hlodRows)\.ts/, frame, { tries: 40 })).toEqual([]);
    // and one in which it moves grows no list: the fade's numbers handed to the row's writer (boxed by the engine
    // where the call is not inlined) are all there is, for the cell's row as for the proxy's
    let o = 0;
    const moving = (): void => {
      o = (o + 1) % 64;
      select(Math.fround((o + 0.5) / 64), 0, true);
      void r.frames(1);
    };
    const sampled = await steadyAllocations(/render\/core\/frame\/staticBlockRows\.ts/, moving, { rate: 64, tries: 40 });
    expect(sampled.reduce((sum, [, bytes]) => sum + bytes, 0)).toBeLessThan(400 * 64);
    await r.frames(1);
  }, 120_000);

  it("holds no crossfade twin, and writes no fade, in a World that streams no HLOD proxies", async () => {
    const r = (reach.now = new CoreReach());
    expect(await streamed(r, "none")).toBe(0);
    const rows = r.host.diagnostics().rowsLive[TABLE_BATCH]!;
    expect(cellBatches(r).map((batch) => batch.twin)).toEqual([0]);
    expect(blocks(r).cell).toBe(0);
    // (one batch row: the cell's; with a twin it would be two)
    expect(rows).toBe(1);
    expect(r.refused()).toEqual([]);
  }, 120_000);
});
