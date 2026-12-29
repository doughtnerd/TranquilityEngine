// ADR 0786 §2.3–§2.4 (T22): the HLOD view decodes loaded proxy entries (a few a frame), selects over the decoded ones
// only (a loaded but undecoded proxy isn't ready: the coarser one stays), and drops a proxy's meshes when it unloads.
import { describe, expect, it, vi } from "vitest";
import { World } from "../../core/World";
import { writeHlodProxyEntry } from "../../models/hlod/proxyFile";
import type { HlodProxy } from "../../models/hlod/types";
import { cellKey, cellKeyText } from "../../scene/partition/grid";
import type { PartitionHlodInput, PartitionHlodSetup } from "../../scene/partition/ports";
import type { HlodCellRecord } from "../../scene/partition/types";
import { HLOD_DECODES_A_FRAME, hlodProxiesOf, HlodProxyView } from "./proxies";

/** A merged proxy of one triangle drawn with `material`, at `origin`. */
function proxy(cell: string, origin: [number, number, number], material: string): Uint8Array {
  const p: HlodProxy = {
    cell,
    layer: "near",
    origin,
    meshes: [{ material, streams: { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), uvs: null, uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] }, indices: new Uint32Array([0, 1, 2]) }],
    sourceTriangles: 10,
    triangles: 1,
    bounds: [0, 0, 0, 1, 1, 0],
  };
  return writeHlodProxyEntry(p, null);
}

// Four partition cells; a "near" proxy per cell and one "far" over all four.
const cells = [0, 1].flatMap((x) => [0, 1].map((z) => ({ key: cellKeyText(cellKey(0, x, 0, z), true) })));
const hlodCells: HlodCellRecord[] = [];
for (let x = 0; x < 2; x++) for (let z = 0; z < 2; z++) hlodCells.push({ layer: 0, key: `0,${x},${z}`, bounds: [0, 0, 0, 0, 0, 0], offset: 0, length: 0 });
hlodCells.push({ layer: 1, key: "1,0,0", bounds: [0, 0, 0, 0, 0, 0], offset: 0, length: 0 });
const FAR = 4;
const setup = { settings: { cellSize: 128 } as PartitionHlodSetup["settings"], cells, hlodCells, layers: [{ cells: 1 }, { cells: 2 }] };

/** The runtime's answers: no cell shown; `bytes` the loaded entries. */
function input(bytes: (Uint8Array | null)[]): PartitionHlodInput {
  return { cellShown: () => false, proxyReady: (h) => !!bytes[h], proxyBytes: (h) => bytes[h] ?? null };
}

describe("HLOD proxies (ADR 0786 §2.3, T22)", () => {
  it("decodes each loaded proxy's header and meshes, a few a frame, and selects only decoded proxies", () => {
    const world = new World();
    const view = new HlodProxyView(world, setup);
    const out = hlodProxiesOf(world);
    const bytes: (Uint8Array | null)[] = [proxy("0,0,0", [0, 0, 0], "materials/a.material.json"), proxy("0,0,1", [0, 0, 128], "m"), proxy("0,1,0", [128, 0, 0], "m"), proxy("0,1,1", [128, 0, 128], "m"), proxy("1,0,0", [1024, 0, 2048], "materials/far.material.json")];
    const at = input(bytes);
    view.select(at, 0);
    // Two decoded this frame (near 0 and 1), which draw; the far proxy isn't decoded yet, so it isn't ready.
    expect(out.decoded.filter(Boolean)).toHaveLength(HLOD_DECODES_A_FRAME);
    expect(out.decoded[0]!.header.materials).toEqual(["materials/a.material.json"]);
    expect(Array.from(out.decoded[0]!.meshes[0]!.data.positions)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    expect(view.drawn).toBe(2);
    expect(out.opacity[FAR]).toBe(0);
    view.select(at, 0);
    view.select(at, 0);
    // All decoded: the near layer replaces the far one.
    expect(out.decoded.every(Boolean)).toBe(true);
    expect(out.decoded[FAR]!.header.origin).toEqual([1024, 0, 2048]);
    expect([...out.opacity]).toEqual([1, 1, 1, 1, 0]);
    // A near proxy unloads: its meshes go, and the far one draws again (its children aren't all ready).
    const version = out.version;
    bytes[2] = null;
    view.select(at, 0);
    expect(out.decoded[2]).toBeNull();
    expect(out.version).toBeGreaterThan(version);
    expect(out.opacity[FAR]).toBe(1);
  });

  it("a decoded proxy the renderer cannot draw yet is not ready: a leaving cell stays, and the coarser proxy does (C7)", () => {
    const world = new World();
    const view = new HlodProxyView(world, setup);
    const out = hlodProxiesOf(world);
    const drawable = new Set<number>();
    out.drawable = (h) => drawable.has(h);
    // cell 0 leaves, its near proxy loaded
    const bytes: (Uint8Array | null)[] = [proxy("0,0,0", [0, 0, 0], "m"), null, null, null, null];
    const at: PartitionHlodInput = { ...input(bytes), cellShown: (c) => c === 0, cellLeaving: (c) => c === 0 };
    for (let f = 0; f < 3; f++) {
      view.select(at, 0);
      expect(out.decoded[0]).not.toBeNull();
      expect([out.opacity[0], view.mayDeactivate(0)], `frame ${f}: nothing of the proxy is on the device`).toEqual([0, false]);
    }
    drawable.add(0);
    view.select(at, 0);
    expect([out.opacity[0], view.mayDeactivate(0)]).toEqual([1, true]);
    // a renderer that makes its rows again (another device) does not take back a proxy that draws
    drawable.clear();
    view.select(at, 0);
    expect(out.opacity[0]).toBe(1);
  });

  it("says which way each proxy's crossfade runs (C2)", () => {
    const world = new World();
    const view = new HlodProxyView(world, setup);
    const out = hlodProxiesOf(world);
    const bytes: (Uint8Array | null)[] = [null, null, null, null, proxy("1,0,0", [0, 0, 0], "m")];
    const at = input(bytes);
    view.select(at, 0); // the far proxy alone
    expect([out.opacity[FAR], out.target[FAR]]).toEqual([1, 1]);
    for (let h = 0; h < 4; h++) bytes[h] = proxy(hlodCells[h]!.key, [0, 0, 0], "m");
    for (let f = 0; f < 3 && out.target[FAR] === 1; f++) view.select(at, 4);
    // the children dissolve in while their parent dissolves out, in complement
    expect([...out.opacity]).toEqual([0.25, 0.25, 0.25, 0.25, 0.75]);
    expect([...out.target]).toEqual([1, 1, 1, 1, 0]);
  });

  it("says, for a cell by its key, the proxy its content crossfades with and its own side of the fade", () => {
    const world = new World();
    const view = new HlodProxyView(world, setup);
    const out = hlodProxiesOf(world);
    // a cell by the key a static block names it with
    const key = cellKey(0, 1, 0, 0), c = out.cells.get(key)!;
    expect([out.cells.size, cells[c]!.key]).toEqual([4, "0,1,0"]);
    const h = hlodCells.findIndex((p) => p.key === "0,1,0");
    const bytes: (Uint8Array | null)[] = [null, null, null, null, null];
    bytes[h] = proxy("0,1,0", [0, 0, 0], "m");
    const shown = { now: false };
    const at: PartitionHlodInput = { cellShown: (cell) => shown.now && cell === c, proxyReady: (p) => !!bytes[p], proxyBytes: (p) => bytes[p] ?? null };
    view.select(at, 0); // the proxy alone, whole: the cell has no side yet
    expect([out.cellProxy[c], out.opacity[h], out.cellFade[c]]).toEqual([h, 1, 0]);
    shown.now = true;
    view.select(at, 4); // the cell shows: the proxy goes out over it
    expect([out.cellProxy[c], out.target[h], out.opacity[h], out.cellFade[c]]).toEqual([h, 0, 0.75, 0.25]);
    for (let f = 0; f < 3; f++) view.select(at, 4);
    expect([out.cellProxy[c], out.opacity[h], out.cellFade[c]]).toEqual([-1, 0, 1]);
    // another view of the World (another partition): its own cells
    void new HlodProxyView(world, { ...setup, cells: cells.slice(0, 1) });
    expect([out.cells.size, out.cellProxy.length]).toEqual([1, 1]);
  });

  it("warns once for an entry it can't read and never tries it again while loaded", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const world = new World();
    const view = new HlodProxyView(world, setup);
    const bytes: (Uint8Array | null)[] = [new Uint8Array(32), null, null, null, null];
    view.select(input(bytes), 0);
    view.select(input(bytes), 0);
    expect(hlodProxiesOf(world).failed).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
