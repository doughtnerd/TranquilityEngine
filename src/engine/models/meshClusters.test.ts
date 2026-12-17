// ADR 0781 §1, §2: cluster meshes built at import through the editor's host (cached by `clusterCacheKey`), baked into
// `<model>.mycoclusters` beside a version-7 `.mycomesh` that names it, and loaded in a game as views of the file's bytes,
// driven through `loadMeshes`, `bakeModelFile` and `decodeBakedModel`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets } from "../scene/Assets";
import { defaultImportSettings, type ImportSettings } from "../scene/importSettings";
import { loadMeshes } from "../scene/models";
import { DEFAULT_LOD_SETTINGS } from "../scene/lod/types";
import type { ClusterSettings } from "../scene/clusters/types";
import { decodeBakedModel } from "./bakedModel";
import { decodeClusterFile, readClusterFileHeader } from "./clusters/clusterFile";
import { memoryByteSource, openClusterFile } from "./clusters/pageSource";
import { buildClusterMesh } from "./clusters/index";
import { clusterCacheKey, setLodHost, memoryLodCache } from "./lod/cache";
import { generateLods } from "./lod/generate";
import { lodSourceOf } from "./lod/meshLods";
import { clusterIneligibility, memoryClusterCache, setClusterHost } from "./meshClusters";
import { bakeModelFile } from "./parse";

/** A bumpy sphere as an OBJ (4,992 triangles; the loader de-indexes it, so the LOD pipeline welds it). */
function bumpyObj(rows = 40, columns = 64): string {
  const lines = ["o Rock"];
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= columns; c++) {
      const theta = (r / rows) * Math.PI, phi = (c / columns) * 2 * Math.PI;
      const k = 1 + 0.08 * Math.sin(5 * theta) * Math.cos(3 * phi) + 0.04 * Math.sin(11 * phi + theta);
      const x = Math.sin(theta) * Math.cos(phi), y = Math.cos(theta), z = Math.sin(theta) * Math.sin(phi);
      lines.push(`v ${(x * k).toFixed(5)} ${(y * k).toFixed(5)} ${(z * k).toFixed(5)}`, `vn ${x.toFixed(5)} ${y.toFixed(5)} ${z.toFixed(5)}`, `vt ${(c / columns).toFixed(5)} ${(1 - r / rows).toFixed(5)}`);
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const i = r * (columns + 1) + c + 1;
      const [a, b, d, e] = [i, i + 1, i + columns + 1, i + columns + 2];
      const f = (...v: number[]) => `f ${v.map((x) => `${x}/${x}/${x}`).join(" ")}`;
      if (r > 0) lines.push(f(a, d, b));
      if (r < rows - 1) lines.push(f(b, d, e));
    }
  }
  return `${lines.join("\n")}\n`;
}

const OBJ_URL = `data:text/plain;base64,${Buffer.from(bumpyObj()).toString("base64")}`;
const CLUSTERS: ClusterSettings = { maxError: 0, attributes: true, minTriangles: 1000 };
const SIDECAR = { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS, clusters: CLUSTERS };
const settings = (clusters: ClusterSettings | null = CLUSTERS): ImportSettings => ({ ...defaultImportSettings(), lod: DEFAULT_LOD_SETTINGS, clusters });
const dataUrl = (bytes: Uint8Array) => `data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`;

function use(files: Record<string, unknown>): void {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject(files));
}

/** The baked file's version and JSON. */
function header(bytes: Uint8Array): { version: number; json: Record<string, unknown> & { settings: Record<string, unknown> } } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = view.getUint32(12, true);
  return { version: view.getUint32(8, true), json: JSON.parse(new TextDecoder().decode(bytes.subarray(16, 16 + length))) };
}

/** A baked file with its version and JSON changed (re-padded; the binary data, its offsets relative to the JSON's end, kept). */
function rewritten(bytes: Uint8Array, version: number, edit: (json: Record<string, unknown> & { settings: Record<string, unknown> }) => void): ArrayBuffer {
  const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true);
  const { json } = header(bytes);
  edit(json);
  const text = new TextEncoder().encode(JSON.stringify(json));
  const padded = Math.ceil(text.length / 4) * 4;
  const out = new Uint8Array(16 + padded + (bytes.length - 16 - length)).fill(0x20, 16, 16 + padded);
  out.set(bytes.subarray(0, 8));
  new DataView(out.buffer).setUint32(8, version, true);
  new DataView(out.buffer).setUint32(12, padded, true);
  out.set(text, 16);
  out.set(bytes.subarray(16 + length), 16 + padded);
  return out.buffer;
}

describe("cluster meshes of a model (ADR 0781 §1, §2)", () => {
  afterEach(() => {
    setLodHost(null);
    setClusterHost(null);
    Assets.clearSources();
    vi.restoreAllMocks();
  });

  it("are built from LOD0 through the editor's host and cached by clusterCacheKey", async () => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    const generate = vi.fn(buildClusterMesh);
    const cache = memoryClusterCache();
    setClusterHost({ generate, cache });
    use({ "models/editor-rock.obj": OBJ_URL, "models/editor-rock.obj.meta.json": SIDECAR });
    const [mesh] = await loadMeshes("asset:models/editor-rock.obj");
    const clusters = mesh.lods!.clusters!;
    expect(generate).toHaveBeenCalledTimes(1);
    expect(clusters.key).toBe(clusterCacheKey(lodSourceOf(mesh), CLUSTERS));
    expect(clusters.mesh.sourceTriangles).toBe(mesh.lods!.levels[0].triangles);
    expect(mesh.lods!.levels).toHaveLength(4); // the classic levels stay: they're the fallback
    expect(mesh.lods!.levels[0].mesh).toBe(mesh);
    expect(await cache.get(clusters.key)).toBe(clusters.mesh);
    // The same mesh again (another model file with the same contents): a cache hit, nothing built.
    use({ "models/editor-rock-2.obj": OBJ_URL, "models/editor-rock-2.obj.meta.json": SIDECAR });
    const [again] = await loadMeshes("asset:models/editor-rock-2.obj");
    expect(generate).toHaveBeenCalledTimes(1);
    expect(again.lods!.clusters!.mesh).toBe(clusters.mesh);
  }, 60_000);

  it("leave a mesh under minTriangles classic, and say once that a game without a baked file can't build them", async () => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    const generate = vi.fn(buildClusterMesh);
    setClusterHost({ generate, cache: memoryClusterCache() });
    use({ "models/small-rock.obj": OBJ_URL, "models/small-rock.obj.meta.json": { ...SIDECAR, clusters: { ...CLUSTERS, minTriangles: 100_000 } } });
    const [small] = await loadMeshes("asset:models/small-rock.obj");
    expect(small.lods!.clusters).toBeUndefined();
    expect(generate).not.toHaveBeenCalled();

    setLodHost(null);
    setClusterHost(null);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    use({ "models/game-rock.obj": OBJ_URL, "models/game-rock.obj.meta.json": SIDECAR });
    const [game] = await loadMeshes("asset:models/game-rock.obj");
    expect(game.lods).toBeUndefined();
    expect(warn.mock.calls.flat().filter((m) => /game-rock\.obj asks for cluster meshes/.test(String(m)))).toHaveLength(1);
  }, 60_000);

  it("bake into a .mycoclusters beside a version 8 .mycomesh that names it, keyed as the editor keys them", async () => {
    use({ "models/baked-rock.obj": OBJ_URL, "models/baked-rock.obj.meta.json": SIDECAR });
    const { bytes, clusters } = await bakeModelFile("models/baked-rock.obj");
    const { version, json } = header(bytes);
    expect(version).toBe(8);
    expect(json.settings.clusters).toEqual(CLUSTERS);
    expect(json.clusters).toMatchObject({ file: "baked-rock.obj.mycoclusters", bytes: clusters!.byteLength });
    const file = decodeClusterFile(clusters!.slice().buffer);
    expect(file.settings).toEqual(CLUSTERS);
    expect(file.meshes.map((m) => m.mesh)).toEqual([0]);
    // The key is the one the editor would look up for the baked LOD0.
    const [mesh] = decodeBakedModel(bytes.slice().buffer, settings(), (p) => p, { clusters: clusters!.slice().buffer })!.meshes;
    expect(file.meshes[0].key).toBe(clusterCacheKey(lodSourceOf(mesh), CLUSTERS));
    // Without clusters asked for, no file and no entry, and the settings say none.
    use({ "models/plain-rock.obj": OBJ_URL, "models/plain-rock.obj.meta.json": { ...SIDECAR, clusters: null } });
    const plain = await bakeModelFile("models/plain-rock.obj");
    expect(plain.clusters).toBeNull();
    expect(header(plain.bytes).json.clusters).toBeUndefined();
    expect(header(plain.bytes).json.settings.clusters).toBeNull();
  }, 60_000);

  it("load in a game from the baked files alone; a cluster file with no ranges (a data: URL) is read once, its tables views of it", async () => {
    use({ "models/shipped-rock.obj": OBJ_URL, "models/shipped-rock.obj.meta.json": SIDECAR });
    const { bytes, clusters } = await bakeModelFile("models/shipped-rock.obj");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // The model file is garbage and nothing generates: levels and clusters come from the baked files.
    use({
      "models/shipped-rock.obj": "data:text/plain;base64,",
      "models/shipped-rock.obj.mycomesh": dataUrl(bytes),
      "models/shipped-rock.obj.mycoclusters": dataUrl(clusters!),
      "models/shipped-rock.obj.meta.json": SIDECAR,
    });
    const [mesh] = await loadMeshes("asset:models/shipped-rock.obj");
    expect(warn).not.toHaveBeenCalled();
    expect(mesh.lods!.levels).toHaveLength(4);
    const c = mesh.lods!.clusters!.mesh;
    // ADR 0781 §6: pages stream from the page source, never held as one block.
    expect(c.pageBytes).toBeNull();
    expect(c.pageSource).toBeDefined();
    const buffer = c.clusters.boxes.buffer;
    expect(buffer.byteLength).toBe(clusters!.byteLength);
    for (const table of [c.clusters, c.groups, c.bvh, c.pages]) {
      for (const array of Object.values(table)) if (ArrayBuffer.isView(array)) expect(array.buffer).toBe(buffer);
    }
    expect(c.clusters.count).toBe(decodeClusterFile(clusters!.slice().buffer).meshes[0].data.clusters.count);
  }, 60_000);

  it("load in a game by HTTP range: the cluster file's header, JSON and resident section, then each page as it is read", async () => {
    use({ "models/served-rock.obj": OBJ_URL, "models/served-rock.obj.meta.json": SIDECAR });
    const { bytes, clusters } = await bakeModelFile("models/served-rock.obj");
    const file = clusters!;
    const whole = decodeClusterFile(file.slice().buffer).meshes[0].data;
    const ranges: [number, number][] = [];
    const served = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(".mycomesh")) return new Response(bytes.slice());
      if (!url.endsWith(".mycoclusters")) return new Response("", { status: 404 });
      const m = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get("range") ?? "")!;
      ranges.push([Number(m[1]), Number(m[2]) + 1]);
      return new Response(file.slice(Number(m[1]), Number(m[2]) + 1), { status: 206 });
    });
    vi.stubGlobal("fetch", served);
    try {
      use({
        "models/served-rock.obj": "data:text/plain;base64,",
        "models/served-rock.obj.mycomesh": "https://game.test/models/served-rock.obj.mycomesh",
        "models/served-rock.obj.mycoclusters": "https://game.test/models/served-rock.obj.mycoclusters",
        "models/served-rock.obj.meta.json": SIDECAR,
      });
      const [mesh] = await loadMeshes("asset:models/served-rock.obj");
      const c = mesh.lods!.clusters!.mesh;
      expect(c.pageBytes).toBeNull();
      // Nothing past the resident section was read: no page yet.
      const [pageStart] = readClusterFileHeader(file.slice().buffer).json.pages;
      expect(ranges.length).toBe(3);
      for (const [, end] of ranges) expect(end).toBeLessThanOrEqual(pageStart);
      // A page read lands its bytes, one range each.
      const last = whole.pages.count - 1;
      const page = await new Promise<Uint8Array | null>((resolve) => c.pageSource!.read(last, 0, (_, b) => resolve(b)));
      const at = whole.pages.byteOffset[last];
      expect(Array.from(page!)).toEqual(Array.from(whole.pageBytes!.subarray(at, at + whole.pages.byteLength[last])));
      expect(ranges.length).toBe(4);
      expect(ranges[3][1] - ranges[3][0]).toBe(whole.pages.byteLength[last]);
    } finally {
      vi.unstubAllGlobals();
    }
  }, 60_000);

  it("refuse a cluster file opened by range whose resident section isn't the bake's, or a bake that predates range reads", async () => {
    use({ "models/ranged-rock.obj": OBJ_URL, "models/ranged-rock.obj.meta.json": SIDECAR });
    const { bytes, clusters } = await bakeModelFile("models/ranged-rock.obj");
    const warnings: string[] = [];
    const warn = (m: string) => void warnings.push(m);
    const open = (b: Uint8Array) => openClusterFile(memoryByteSource(b.slice()));
    expect(decodeBakedModel(bytes.slice().buffer, settings(), (p) => p, { clusters: await open(clusters!), warn })!.meshes[0].lods!.clusters).toBeDefined();
    expect(warnings).toEqual([]);
    const other = clusters!.slice();
    const [residentAt] = readClusterFileHeader(other.slice().buffer).json.resident;
    other[residentAt] ^= 0xff; // a byte of the first table changed
    expect(decodeBakedModel(bytes.slice().buffer, settings(), (p) => p, { clusters: await open(other), warn })!.meshes[0].lods!.clusters).toBeUndefined();
    const older = rewritten(bytes, 8, (json) => void delete (json.clusters as Record<string, unknown>).residentHash);
    expect(decodeBakedModel(older, settings(), (p) => p, { clusters: await open(clusters!), warn })!.meshes[0].lods!.clusters).toBeUndefined();
    // Read whole, the older bake still checks by its whole-file hash.
    expect(decodeBakedModel(older, settings(), (p) => p, { clusters: clusters!.slice().buffer, warn })!.meshes[0].lods!.clusters).toBeDefined();
    expect(warnings).toEqual([expect.stringMatching(/ranged-rock\.obj\.mycoclusters wasn't baked with this model/), expect.stringMatching(/ranged-rock\.obj\.mycoclusters was baked before cluster files were read by range; export the game again/)]);
  }, 60_000);

  it("draw classic with a warning when the named cluster file is missing or from another bake", async () => {
    use({ "models/odd-rock.obj": OBJ_URL, "models/odd-rock.obj.meta.json": SIDECAR });
    const { bytes, clusters } = await bakeModelFile("models/odd-rock.obj");
    const warnings: string[] = [];
    const warn = (m: string) => void warnings.push(m);
    const missing = decodeBakedModel(bytes.slice().buffer, settings(), (p) => p, { clusters: null, warn })!;
    expect(missing.meshes[0].lods!.levels).toHaveLength(4);
    expect(missing.meshes[0].lods!.clusters).toBeUndefined();
    const other = clusters!.slice();
    other[other.length - 1] ^= 0xff; // a byte of the last page changed
    const mismatched = decodeBakedModel(bytes.slice().buffer, settings(), (p) => p, { clusters: other.buffer, warn })!;
    expect(mismatched.meshes[0].lods!.clusters).toBeUndefined();
    expect(warnings).toEqual([expect.stringMatching(/odd-rock\.obj\.mycoclusters is missing/), expect.stringMatching(/odd-rock\.obj\.mycoclusters wasn't baked with this model/)]);
  }, 60_000);

  it("refuse a stored version 6 bake when the model now asks for clusters (it's rebuilt), and read it as before otherwise", async () => {
    use({ "models/v6-rock.obj": OBJ_URL, "models/v6-rock.obj.meta.json": { ...SIDECAR, clusters: null } });
    const { bytes } = await bakeModelFile("models/v6-rock.obj");
    const v6 = rewritten(bytes, 6, (json) => void delete json.settings.clusters);
    expect(decodeBakedModel(v6, settings(), (p) => p)).toBeNull();
    const asBefore = decodeBakedModel(v6, settings(null), (p) => p)!;
    expect(asBefore.meshes[0].lods!.levels).toHaveLength(4);
    expect(asBefore.meshes[0].lods!.clusters).toBeUndefined();
    // Other cluster settings than the bake's: refused alike.
    use({ "models/v7-rock.obj": OBJ_URL, "models/v7-rock.obj.meta.json": SIDECAR });
    const v7 = await bakeModelFile("models/v7-rock.obj");
    expect(decodeBakedModel(v7.bytes.slice().buffer, settings({ ...CLUSTERS, minTriangles: 2000 }), (p) => p)).toBeNull();
    expect(decodeBakedModel(v7.bytes.slice().buffer, settings(null), (p) => p)).toBeNull();
  }, 60_000);
});

describe("which meshes qualify (ADR 0781 §1, 'What qualifies')", () => {
  it("skips skinned meshes, morph targets and blended or transmissive surfaces", async () => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    use({ "models/q-rock.obj": OBJ_URL, "models/q-rock.obj.meta.json": SIDECAR });
    const [mesh] = await loadMeshes("asset:models/q-rock.obj");
    setLodHost(null);
    const surface = mesh.surfaces[0];
    expect(clusterIneligibility(mesh)).toBeNull();
    expect(clusterIneligibility({ ...mesh, surfaces: [{ ...surface, alphaMode: "cutout" }] })).toBeNull();
    expect(clusterIneligibility({ ...mesh, skin: { influences: 4, joints: new Uint16Array(4), weights: new Float32Array(4) } })).toBe("skinned");
    expect(clusterIneligibility({ ...mesh, morphTargets: [{ name: "Smile", positions: null, normals: null }] })).toBe("morphs");
    expect(clusterIneligibility({ ...mesh, surfaces: [{ ...surface, transparent: true }] })).toBe("blended");
    expect(clusterIneligibility({ ...mesh, surfaces: [{ ...surface, transparent: true, alphaMode: "cutout" }] })).toBeNull();
    expect(clusterIneligibility({ ...mesh, surfaces: [{ ...surface, alphaMode: "blend" }] })).toBe("blended");
    expect(clusterIneligibility({ ...mesh, surfaces: [{ ...surface, physical: { transmission: 0.5 } as NonNullable<typeof surface.physical> }] })).toBe("blended");
  }, 60_000);
});
