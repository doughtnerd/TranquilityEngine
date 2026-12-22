import { afterEach, describe, expect, it, vi } from "vitest";
import "../engine/models/install";
import { buildClusterMesh } from "../engine/models/clusters/index";
import { buildMeshField } from "../engine/models/distanceField/build";
import { setDistanceFieldHost, type DistanceFieldGenerator } from "../engine/models/distanceField/cache";
import type { MeshField } from "../engine/models/distanceField/format";
import type { GeneratedLods, LodSource } from "../engine/models/lod/generate";
import { setClusterHost } from "../engine/models/meshClusters";
import { Assets } from "../engine/scene/Assets";
import type { ClusterSettings } from "../engine/scene/clusters/types";
import { loadMeshes } from "../engine/scene/models";
import { fakeImages, imageUrl } from "../engine/render/gi/fakeImages.testSupport";
import { setTextureMeanCache, textureMeans } from "../engine/render/gi/textureMeans";
import { decodeTextureMean, keptTextureMeanFile } from "../engine/render/gi/textureMeanFile";
import { decodeLightmapUvs, decodeLods, diskClusterCache, diskDistanceFieldCache, diskLightmapUvCache, diskLodCache, diskTextureMeanCache, encodeLightmapUvs, encodeLods, projectLodCache } from "./lodDiskCache";
import { editorPlatform } from "./projectPlace";
import { currentProject } from "./state";
import { closeTestProject, openTestProject, sampleProject } from "./testing";
import type { LightmapUvResult } from "../engine/models/lightmapUv/layout";
import { MemoryFileSystem } from "./memoryFs";
import { MemoryStorage } from "../engine/platform/Storage";
import { boundedCacheStore } from "./importCacheStore";

/** A small skinned, morphed mesh with two levels and an occluder, with odd array lengths to test alignment. */
function sample(): GeneratedLods {
  return {
    streams: {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 2, 2, 2]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
      uvs: new Float32Array([0, 0, 1, 0, 0, 1, 1, 1, 0.5, 0.5]),
      uvs2: null,
      colors: null,
      tangents: new Float32Array(20).fill(0.25),
      joints: new Uint16Array([0, 1, 0, 1, 0, 1, 0, 1, 0, 1]),
      weights: new Float32Array([0.5, 0.5, 0.25, 0.75, 1, 0, 0.1, 0.9, 0.3, 0.7]),
      influences: 2,
      morphs: [{ positions: new Float32Array(15).fill(0.5), normals: null, tangents: null }],
    },
    levels: [
      { indices: new Uint32Array([0, 1, 2, 2, 1, 3, 0, 3, 4]), groups: [{ start: 0, count: 6, materialIndex: 0 }, { start: 6, count: 3, materialIndex: 1 }], error: 0, drawError: 0, triangles: 3 },
      { indices: new Uint32Array([0, 1, 2]), groups: [], error: 0.0125, drawError: 0.004, triangles: 1 },
    ],
    occluder: { indices: new Uint32Array([0, 1, 2]), error: 0.0125, triangleErrors: new Float32Array([0.00375]), neighbors: new Uint32Array([0xffffffff, 0xffffffff, 0xffffffff]) },
    bounds: [0, 0, 0, 2, 2, 2],
  };
}

describe("LOD cache files", () => {
  it("round-trip every stream, level, the occluder and the bounds", () => {
    const original = sample();
    const back = decodeLods(encodeLods(original))!;
    expect(back).toEqual(original);
    expect(back.occluder!.triangleErrors).toBeInstanceOf(Float32Array);
    expect(back.occluder!.neighbors).toBeInstanceOf(Uint32Array);
    expect(back.streams.positions).toBeInstanceOf(Float32Array);
    expect(back.streams.joints).toBeInstanceOf(Uint16Array);
    expect(back.levels[0].indices).toBeInstanceOf(Uint32Array);
  });

  it("round-trip a mesh without an occluder or any optional stream", () => {
    const base = sample();
    const bare: GeneratedLods = {
      ...base,
      streams: { ...base.streams, normals: null, uvs: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] },
      occluder: null,
    };
    expect(decodeLods(encodeLods(bare))).toEqual(bare);
  });

  it("read as a miss when the bytes are not a cache file, are cut short or are another version", () => {
    const bytes = encodeLods(sample());
    expect(decodeLods(new Uint8Array(0))).toBeNull();
    expect(decodeLods(new Uint8Array(32))).toBeNull();
    expect(decodeLods(bytes.subarray(0, bytes.length - 8))).toBeNull();
    expect(decodeLods(bytes.subarray(0, 12))).toBeNull();
    const other = bytes.slice();
    other[0] ^= 1; // the magic
    expect(decodeLods(other)).toBeNull();
  });

  it("read an older version's file as a miss", () => {
    const bytes = encodeLods(sample());
    const text = new TextDecoder("latin1").decode(bytes); // one character per byte
    const at = text.indexOf('"version":3');
    expect(at).toBeGreaterThan(0);
    const old = bytes.slice();
    old.set(new TextEncoder().encode('"version":2'), at);
    expect(decodeLods(old)).toBeNull();
  });
});

describe("diskLodCache", () => {
  const key = "0123456789abcdef:5:9";

  it("keeps levels in the project folder, so a new session finds them", async () => {
    const fs = new MemoryFileSystem();
    const first = diskLodCache(() => ({ fs, root: "C:\\game" }));
    expect(await first.get(key)).toBeUndefined();
    await first.set(key, sample());
    const names = [...fs.files.keys()].filter((k) => k.includes(".myco\\lod\\"));
    expect(names).toHaveLength(1);
    expect(names[0]).not.toContain(":5"); // the key's colons are not in the file name
    // A second cache over the same folder, as after reopening the project.
    const second = diskLodCache(() => ({ fs, root: "C:\\game" }));
    expect(await second.get(key)).toEqual(sample());
  });

  it("serves a hit from memory without reading the folder again", async () => {
    const fs = new MemoryFileSystem();
    const cache = diskLodCache(() => ({ fs, root: "C:\\game" }));
    await cache.set(key, sample());
    const read = vi.spyOn(fs, "readBinary");
    expect(await cache.get(key)).toEqual(sample());
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps levels for the session only in a read-only project", async () => {
    const cache = diskLodCache(() => null);
    await cache.set(key, sample());
    expect(await cache.get(key)).toEqual(sample());
    expect(await diskLodCache(() => null).get(key)).toBeUndefined();
  });

  it("treats a damaged file as a miss and a failing write as harmless", async () => {
    const fs = new MemoryFileSystem();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cache = diskLodCache(() => ({ fs, root: "C:\\game" }));
    await cache.set(key, sample());
    const path = [...fs.files.keys()].find((k) => k.endsWith(".lod"))!;
    fs.files.set(path, new Uint8Array([1, 2, 3]));
    expect(await diskLodCache(() => ({ fs, root: "C:\\game" })).get(key)).toBeUndefined();
    vi.spyOn(fs, "writeBinary").mockRejectedValue(new Error("disk full"));
    await expect(cache.set("other:1:1", sample())).resolves.toBeUndefined();
    warn.mockRestore();
  });
});

describe("lightmap UV cache files (ADR 0690 §2)", () => {
  const generated: LightmapUvResult = { kind: "generated", uvs: new Float32Array([0, 0, 0.5, 0, 0.5, 0.5, 0.25, 1, 1]), source: new Uint32Array([0, 1, 2, 2, 0]), indices: new Uint32Array([0, 1, 2, 3, 4, 2]) };

  it("round-trip a generated layout and the two decisions without one", () => {
    const back = decodeLightmapUvs(encodeLightmapUvs(generated))!;
    expect(back).toEqual(generated);
    if (back.kind !== "generated") throw new Error("not generated");
    expect(back.uvs).toBeInstanceOf(Float32Array);
    expect(back.source).toBeInstanceOf(Uint32Array);
    for (const kind of ["kept", "inUse"] as const) expect(decodeLightmapUvs(encodeLightmapUvs({ kind }))).toEqual({ kind });
  });

  it("read as a miss when the bytes are an LOD file, cut short or damaged", () => {
    const bytes = encodeLightmapUvs(generated);
    expect(decodeLightmapUvs(bytes.subarray(0, bytes.length - 4))).toBeNull();
    expect(decodeLightmapUvs(new Uint8Array(4))).toBeNull();
    expect(decodeLightmapUvs(encodeLods(sample()))).toBeNull();
    expect(decodeLods(bytes)).toBeNull();
  });

  it("keep results in the project's .myco/lightmap-uv/, so a new session finds them", async () => {
    const fs = new MemoryFileSystem();
    const key = "fedcba9876543210:8:6";
    await diskLightmapUvCache(() => ({ fs, root: "C:\\game" })).set(key, generated);
    expect([...fs.files.keys()].filter((k) => k.includes(".myco\\lightmap-uv\\"))).toHaveLength(1);
    expect(await diskLightmapUvCache(() => ({ fs, root: "C:\\game" })).get(key)).toEqual(generated);
    expect(await diskLodCache(() => ({ fs, root: "C:\\game" })).get(key)).toBeUndefined();
  });
});

const CUBE = "o Cube\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nv 0 0 1\nv 1 0 1\nv 1 1 1\nv 0 1 1\nf 1 4 3 2\nf 5 6 7 8\nf 1 2 6 5\nf 4 8 7 3\nf 1 5 8 4\nf 2 3 7 6\n";
/** The cube as a model file's URL; `note` is a comment in it, so the same mesh is another file to the model cache (a reopened project's). */
const cubeUrl = (note: string) => `data:text/plain;base64,${Buffer.from(`# ${note}\n${CUBE}`).toString("base64")}`;

function use(files: Record<string, unknown>): void {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject(files));
}

describe("mesh distance field cache files (ADR 0784 §1)", () => {
  const key = "0123456789abcdef:8:36";
  /** A small field with odd voxel counts, so its levels don't fill whole 4-byte elements. */
  const field = (): MeshField => ({ dims: [3, 3, 1], mipDims: [2, 2, 1], min: [-1, 0, 0.5], voxel: 0.25, flags: 1, triangles: 12, voxels: Uint8Array.from({ length: 9 }, (_, i) => i * 25), mip: Uint8Array.of(7, 200, 0, 255) });

  afterEach(() => {
    setDistanceFieldHost(null);
    Assets.clearSources();
  });

  it("keep fields in the project's .myco/distance-field/, so a new session finds them", async () => {
    const fs = new MemoryFileSystem();
    const first = diskDistanceFieldCache(() => ({ fs, root: "C:\\game" }));
    expect(await first.get(key)).toBeUndefined();
    await first.set(key, field());
    const names = [...fs.files.keys()].filter((k) => k.includes(".myco\\distance-field\\"));
    expect(names).toHaveLength(1);
    expect(names[0]).not.toContain(":8");
    const back = await diskDistanceFieldCache(() => ({ fs, root: "C:\\game" })).get(key);
    expect(back).toEqual(field());
    expect(back!.voxels).toBeInstanceOf(Uint8Array);
    // Neither of the other caches reads it as theirs.
    expect(await diskLodCache(() => ({ fs, root: "C:\\game" })).get(key)).toBeUndefined();
  });

  it("a field built in one session is found by the next session's host and not built again", async () => {
    const fs = new MemoryFileSystem();
    const folder = () => ({ fs, root: "C:\\game" });
    let builds = 0;
    const generate: DistanceFieldGenerator = (source, setting) => (builds++, buildMeshField(source, setting));
    setDistanceFieldHost({ generate, cache: diskDistanceFieldCache(folder) });
    use({ "models/cube.obj": cubeUrl("the first session") });
    const [built] = await loadMeshes("asset:models/cube.obj");
    expect(builds).toBe(1);
    expect(built.distanceField).toBeDefined();
    // The project opened again: a new host with nothing in memory over the same folder. The model has no `.sdf` (this
    // host has no store), so only the cache can spare the build.
    setDistanceFieldHost({ generate, cache: diskDistanceFieldCache(folder) });
    use({ "models/cube.obj": cubeUrl("the second session") });
    const [again] = await loadMeshes("asset:models/cube.obj");
    expect(again).not.toBe(built);
    expect(builds).toBe(1);
    expect(again.distanceField).toEqual(built.distanceField);
  });

  it("keeps fields for the session only in a read-only project", async () => {
    const cache = diskDistanceFieldCache(() => null);
    await cache.set(key, field());
    expect(await cache.get(key)).toEqual(field());
    expect(await diskDistanceFieldCache(() => null).get(key)).toBeUndefined();
  });

  it("reads a damaged file, and a file that holds another key's field, as a miss", async () => {
    const fs = new MemoryFileSystem();
    const folder = () => ({ fs, root: "C:\\game" });
    await diskDistanceFieldCache(folder).set(key, field());
    const path = [...fs.files.keys()].find((k) => k.includes(".myco\\distance-field\\"))!;
    const bytes = fs.files.get(path) as Uint8Array;
    // The file under another key's name (copied by hand, say): its entry isn't that key's.
    const other = "fedcba9876543210:8:36";
    fs.files.set(path.replace("0123456789abcdef", "fedcba9876543210"), bytes);
    expect(await diskDistanceFieldCache(folder).get(other)).toBeUndefined();
    fs.files.set(path, bytes.subarray(0, bytes.length - 3));
    expect(await diskDistanceFieldCache(folder).get(key)).toBeUndefined();
  });
});

/** A bumpy 24 × 24 grid of quads with normals and UVs (1,152 triangles): several clusters, groups and DAG levels. */
function grid(n = 24): LodSource {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [];
  for (let z = 0; z <= n; z++) for (let x = 0; x <= n; x++) positions.push(x / n, 0.05 * Math.sin(x) * Math.cos(z), z / n), normals.push(0, 1, 0), uvs.push(x / n, z / n);
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const a = z * (n + 1) + x;
      indices.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2);
    }
  }
  return {
    streams: { positions: new Float32Array(positions), normals: new Float32Array(normals), uvs: new Float32Array(uvs), uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] },
    indices: new Uint32Array(indices),
    groups: [],
  };
}

describe("cluster mesh cache files (ADR 0781 §1)", () => {
  const SETTINGS: ClusterSettings = { maxError: 0, attributes: true, minTriangles: 1 };

  afterEach(() => {
    setClusterHost(null);
    Assets.clearSources();
  });

  it("keep a built cluster mesh in the project's .myco/clusters/, whole, so a new session finds it", async () => {
    const built = (await buildClusterMesh(grid(), SETTINGS))!;
    expect(built.clusters.count).toBeGreaterThan(1);
    const fs = new MemoryFileSystem();
    const key = "0123456789abcdef:625:3456";
    await diskClusterCache(() => ({ fs, root: "C:\\game" })).set(key, built);
    expect([...fs.files.keys()].filter((k) => k.includes(".myco\\clusters\\"))).toHaveLength(1);
    const back = (await diskClusterCache(() => ({ fs, root: "C:\\game" })).get(key))!;
    expect(back).not.toBe(built);
    expect(back).toEqual(built);
    // Each array comes back as its own type (a page's bytes and the byte tables are not widened).
    expect(back.pageBytes).toBeInstanceOf(Uint8Array);
    expect(back.clusters.vertexCount).toBeInstanceOf(Uint8Array);
    expect(back.clusters.surface).toBeInstanceOf(Uint16Array);
    expect(back.bvh.children).toBeInstanceOf(Uint32Array);
    expect(back.groups.boxes).toBeInstanceOf(Float32Array);
    expect(await diskClusterCache(() => null).get(key)).toBeUndefined();
  });

  it("a cluster mesh built in one session is found by the next session's host and not built again", async () => {
    const fs = new MemoryFileSystem();
    const folder = () => ({ fs, root: "C:\\game" });
    let builds = 0;
    const generate = (source: LodSource, settings: ClusterSettings) => (builds++, buildClusterMesh(source, settings));
    const sidecar = { format: "myco.import@1", lod: null, distanceField: "off", clusters: SETTINGS };
    setClusterHost({ generate, cache: diskClusterCache(folder) });
    use({ "models/cube.obj": cubeUrl("the first session"), "models/cube.obj.meta.json": sidecar });
    const [built] = await loadMeshes("asset:models/cube.obj");
    expect(builds).toBe(1);
    setClusterHost({ generate, cache: diskClusterCache(folder) });
    use({ "models/cube.obj": cubeUrl("the second session"), "models/cube.obj.meta.json": sidecar });
    const [again] = await loadMeshes("asset:models/cube.obj");
    expect(again).not.toBe(built);
    expect(builds).toBe(1);
    expect(again.lods!.clusters!.key).toBe(built.lods!.clusters!.key);
    expect(again.lods!.clusters!.mesh).toEqual(built.lods!.clusters!.mesh);
  });

  it("reads a damaged file as a miss", async () => {
    const fs = new MemoryFileSystem();
    const folder = () => ({ fs, root: "C:\\game" });
    const key = "0123456789abcdef:625:3456";
    await diskClusterCache(folder).set(key, (await buildClusterMesh(grid(), SETTINGS))!);
    const path = [...fs.files.keys()].find((k) => k.includes(".myco\\clusters\\"))!;
    const bytes = fs.files.get(path) as Uint8Array;
    fs.files.set(path, bytes.subarray(0, bytes.length - 8));
    expect(await diskClusterCache(folder).get(key)).toBeUndefined();
    fs.files.set(path, new Uint8Array([1, 2, 3]));
    expect(await diskClusterCache(folder).get(key)).toBeUndefined();
  });
});

describe("texture mean cache files (ADR 0821 gap 15)", () => {
  const key = `${"0123456789abcdef".repeat(4)}:16:1`;
  const mean = Float32Array.of(0.5, 0.25, 0.125, 1);
  const appStore = (storage: MemoryStorage) => boundedCacheStore(async () => storage);

  afterEach(() => {
    setTextureMeanCache(null);
    Assets.clearSources();
    vi.unstubAllGlobals();
  });

  it("keep a mean in the project's .myco/texture-mean/, so a new session finds it", async () => {
    const fs = new MemoryFileSystem();
    const first = diskTextureMeanCache(() => ({ fs, root: "C:\\game" }));
    expect(await first.get(key)).toBeUndefined();
    await first.set(key, mean);
    const names = [...fs.files.keys()].filter((k) => k.includes(".myco\\texture-mean\\"));
    expect(names).toHaveLength(1);
    expect(names[0]).not.toContain(":16");
    // Where an export from the command line looks for it, in the bytes it reads.
    expect(names[0]).toBe(`C:\\game\\.myco\\${keptTextureMeanFile(key).replace("/", "\\")}`);
    expect(decodeTextureMean(fs.files.get(names[0]!) as Uint8Array)).toEqual(mean);
    expect(fs.files.get(names[0]!)).toHaveLength(16);
    const back = await diskTextureMeanCache(() => ({ fs, root: "C:\\game" })).get(key);
    expect(back).toEqual(mean);
    expect(back).toBeInstanceOf(Float32Array);
    expect(await diskTextureMeanCache(() => ({ fs, root: "C:\\game" })).get(key.replace("0", "f"))).toBeUndefined();
  });

  it("reads a file that isn't four numbers as a miss", async () => {
    const fs = new MemoryFileSystem();
    const folder = () => ({ fs, root: "C:\\game" });
    await diskTextureMeanCache(folder).set(key, mean);
    const [name] = [...fs.files.keys()].filter((k) => k.includes(".myco\\texture-mean\\"));
    fs.files.set(name!, new Uint8Array(15));
    expect(await diskTextureMeanCache(folder).get(key)).toBeUndefined();
    fs.files.set(name!, new Uint8Array(new Float32Array([0.5, Number.NaN, 0.5, 1]).buffer));
    expect(await diskTextureMeanCache(folder).get(key)).toBeUndefined();
  });

  it("keeps a sample's means in the editor's app-level store", async () => {
    const storage = new MemoryStorage();
    await diskTextureMeanCache(() => null, appStore(storage)).set(key, mean);
    expect(await diskTextureMeanCache(() => null, appStore(storage)).get(key)).toEqual(mean);
    expect(await diskTextureMeanCache(() => null).get(key)).toBeUndefined(); // without a store: the session's memory only
  });

  it("a texture averaged in one session isn't decoded in the next: its mean is read by the image's content", async () => {
    const images = fakeImages();
    const fs = new MemoryFileSystem();
    const folder = () => ({ fs, root: "C:\\game" });
    const known = async (path: string) => {
      textureMeans.ofPath(path);
      await vi.waitFor(() => expect(textureMeans.ofPath(path)).not.toBeNull());
      return Array.from(textureMeans.ofPath(path)!);
    };
    const texels = [255, 0, 0, 255, 0, 0, 0, 255];
    setTextureMeanCache(diskTextureMeanCache(folder));
    use({ "textures/paint.png": imageUrl(texels) });
    const first = await known("textures/paint.png");
    expect(images.decodes).toBe(1);
    await vi.waitFor(() => expect([...fs.files.keys()].filter((k) => k.includes(".myco\\texture-mean\\"))).toHaveLength(1));
    // The next session: the project's files are served at new URLs, and the cache starts with nothing in memory.
    setTextureMeanCache(diskTextureMeanCache(folder));
    use({ "textures/paint.png": imageUrl(texels) });
    expect(await known("textures/paint.png")).toEqual(first);
    expect(images.attempts).toBe(1);
  });
});

describe("the import caches of a project without a folder (a sample)", () => {
  /** The editor's app-level store as a new session opens it, over `storage`. */
  const appStore = (storage: MemoryStorage) => boundedCacheStore(async () => storage);
  const generated: LightmapUvResult = { kind: "generated", uvs: new Float32Array([0, 0, 0.5, 0, 0.5, 0.5]), source: new Uint32Array([0, 1, 2]), indices: new Uint32Array([0, 1, 2]) };
  const field: MeshField = { dims: [3, 3, 1], mipDims: [2, 2, 1], min: [-1, 0, 0.5], voxel: 0.25, flags: 1, triangles: 12, voxels: Uint8Array.from({ length: 9 }, (_, i) => i * 25), mip: Uint8Array.of(7, 200, 0, 255) };
  const key = "0123456789abcdef:5:9";

  afterEach(() => {
    setDistanceFieldHost(null);
    Assets.clearSources();
    vi.restoreAllMocks();
  });

  it("keeps each kind in the editor's app-level store, so a new session finds it", async () => {
    const storage = new MemoryStorage();
    await diskLodCache(() => null, appStore(storage)).set(key, sample());
    await diskLightmapUvCache(() => null, appStore(storage)).set(key, generated);
    await diskDistanceFieldCache(() => null, appStore(storage)).set(key, field);
    const clusters = (await buildClusterMesh(grid(), { maxError: 0, attributes: true, minTriangles: 1 }))!;
    await diskClusterCache(() => null, appStore(storage)).set(key, clusters);
    // The next session: nothing in memory, the same storage. One store serves the four caches, as in the editor.
    const app = appStore(storage);
    expect(await diskLodCache(() => null, app).get(key)).toEqual(sample());
    expect(await diskLightmapUvCache(() => null, app).get(key)).toEqual(generated);
    expect(await diskDistanceFieldCache(() => null, app).get(key)).toEqual(field);
    expect(await diskClusterCache(() => null, app).get(key)).toEqual(clusters);
    expect(await diskLodCache(() => null, app).get("fedcba9876543210:5:9")).toBeUndefined();
  });

  it("a field built in one session of a sample is found by the next session's host and not built again", async () => {
    const storage = new MemoryStorage();
    let builds = 0;
    const generate: DistanceFieldGenerator = (source, setting) => (builds++, buildMeshField(source, setting));
    setDistanceFieldHost({ generate, cache: diskDistanceFieldCache(() => null, appStore(storage)) });
    use({ "models/cube.obj": cubeUrl("the first session") });
    const [built] = await loadMeshes("asset:models/cube.obj");
    expect(builds).toBe(1);
    setDistanceFieldHost({ generate, cache: diskDistanceFieldCache(() => null, appStore(storage)) });
    use({ "models/cube.obj": cubeUrl("the second session") });
    const [again] = await loadMeshes("asset:models/cube.obj");
    expect(again).not.toBe(built);
    expect(builds).toBe(1);
    expect(again.distanceField).toEqual(built.distanceField);
  });

  it("a project with a folder keeps its caches there and leaves the app-level store alone", async () => {
    const storage = new MemoryStorage();
    const touched = [vi.spyOn(storage, "save"), vi.spyOn(storage, "load"), vi.spyOn(storage, "list"), vi.spyOn(storage, "delete")];
    const fs = new MemoryFileSystem();
    const folder = () => ({ fs, root: "C:\\game" });
    await diskLodCache(folder, appStore(storage)).set(key, sample());
    expect(await diskLodCache(folder, appStore(storage)).get(key)).toEqual(sample());
    expect(await diskLodCache(folder, appStore(storage)).get("fedcba9876543210:5:9")).toBeUndefined();
    expect([...fs.files.keys()].filter((k) => k.includes(".myco\\lod\\"))).toHaveLength(1);
    for (const spy of touched) expect(spy).not.toHaveBeenCalled();
    // And what a sample kept isn't read by a project that has a folder.
    await diskLodCache(() => null, appStore(storage)).set("fedcba9876543210:5:9", sample());
    expect(await diskLodCache(folder, appStore(storage)).get("fedcba9876543210:5:9")).toBeUndefined();
  });

  it("the editor's caches use the open project's folder when it can be saved, and the editor's own storage for a sample", async () => {
    const storage = (await editorPlatform()).userStorage;
    const inStorage = async () => (await storage.list("cache")).filter((k) => k.startsWith("import/"));
    const inFolder = (fs: MemoryFileSystem) => [...fs.files.keys()].filter((k) => k.includes(".myco\\lod\\"));
    try {
      const { fs } = await openTestProject();
      await projectLodCache().set(key, sample());
      expect(inFolder(fs)).toHaveLength(1);
      expect(await inStorage()).toEqual([]);
      // A sample is open instead: no folder, so the editor's storage. Each `projectLodCache()` starts with nothing in memory.
      currentProject.value = sampleProject();
      const other = "fedcba9876543210:5:9";
      expect(await projectLodCache().get(key)).toBeUndefined();
      await projectLodCache().set(other, sample());
      expect(await inStorage()).toHaveLength(1);
      expect(await projectLodCache().get(other)).toEqual(sample());
      expect(inFolder(fs)).toHaveLength(1);
    } finally {
      closeTestProject();
    }
  });

  it("keeps levels for the session when the app-level store fails, without failing the load", async () => {
    vi.spyOn(console, "debug").mockImplementation(() => {});
    const blocked = () =>
      boundedCacheStore(async () => {
        throw new Error("storage is blocked");
      });
    const cache = diskLodCache(() => null, blocked());
    await expect(cache.set(key, sample())).resolves.toBeUndefined();
    expect(await cache.get(key)).toEqual(sample());
    expect(await diskLodCache(() => null, blocked()).get(key)).toBeUndefined();
    // A damaged record is a miss.
    const storage = new MemoryStorage();
    await diskLodCache(() => null, appStore(storage)).set(key, sample());
    for (const k of await storage.list("cache")) if (k.includes(".lod")) await storage.save("cache", k, new Uint8Array((await storage.load("cache", k)) as ArrayBuffer).subarray(0, 20));
    expect(await diskLodCache(() => null, appStore(storage)).get(key)).toBeUndefined();
  });
});
