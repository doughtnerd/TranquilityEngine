// Task W11: the worker's end of a frame's uploads (`workerAssets.ts`), driven as `WorkerCore.run` drives it over the
// core's null-device build: the uploads handed the core before `frame_begin`, the material rows mapped after the packet
// is applied (here: written by the test, as `packet_apply` writes the page's rows by their handles). A page texture's
// level makes the worker's core a texture of its own, whose handle the material rows that name the page's texture get,
// marked written so the core reads them that frame; a free gives the fallback back. What the page sends and when is
// `WorkerSurface.test.ts`' (W11 cases).
import { afterEach, describe, expect, it, vi } from "vitest";
import { COOKIE_RECT, CROWD_ARCHETYPE, FRAME_SETTINGS, MATERIAL, MATERIAL_SURFACE_OPAQUE, MESH, MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV, STATUS_OK } from "../abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "../CoreHost";
import { FrameRecords } from "../frameRecords";
import { BUFFER_USAGE } from "../HostBuffers";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import type { Upload } from "./protocol";
import { ReusedList } from "./reuse";
import { WorkerAssets } from "./workerAssets";
import { WorkerBuffers } from "./workerBuffers";
import { HandleMap } from "./workerHandles";
import { WorkerRefusals } from "./workerRefusals";

function capacities(over: Partial<FrameCapacities> = {}): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 4, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0, ...over };
}

function settings(frame: number): FrameInputs {
  return { frame, dt: 1 / 60, time: frame / 60, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
}

/** Page texture handles (the page module's, `render-page`'s `textures.rs`), chosen apart from the worker core's first. */
const PAGE_ALBEDO = (3 << 16) | 7;
const PAGE_NORMAL = (2 << 16) | 9;

/** Level 0 of a 4 × 2 page texture (32 bytes), as the page sends it. */
const level = (texture: number, format = 1): Upload => ({ kind: "texture", texture, width: 4, height: 2, layers: 1, format, mips: 0, mip: 0, layer: 0, bytes: new Uint8Array(32).fill(9).buffer });

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
});

async function workerHost(): Promise<CoreHost> {
  const host = await CoreHost.create([], { device: "null", wholeFrame: true });
  made.push(host);
  expect(host.attachNullDevice()).toBe(STATUS_OK);
  return host;
}

/** The material row's four texture columns as the worker's core reads them. */
function columns(host: CoreHost, handle: number): number[] {
  const t = host.memory.views(MATERIAL), row = handle & HANDLE_INDEX_MASK;
  return [t.baseColorTexture[row]!, t.normalTexture[row]!, t.metalRoughTexture[row]!, t.emissiveTexture[row]!];
}

/** The page's packet writing material row `handle` with these page texture handles (as `packet_apply` does). */
function packetWrites(host: CoreHost, handle: number, base: number, normal: number): void {
  host.meshes.writeMaterial(handle, MATERIAL_SURFACE_OPAQUE, 0, 0, 0, [1, 1, 0, 0], 1);
  const t = host.memory.views(MATERIAL), row = handle & HANDLE_INDEX_MASK;
  t.baseColorTexture[row] = base;
  t.normalTexture[row] = normal;
}

/** Whether row `handle` is in the material table's log this frame: what the core reads as written. */
function logged(host: CoreHost, handle: number): boolean {
  const log = host.memory.log(MATERIAL.id);
  const rows = Array.from(log.subarray(1, 1 + Math.min(log[0]!, host.memory.logRows)));
  return rows.includes(handle & HANDLE_INDEX_MASK);
}

describe("the worker's uploads and texture handles (W11)", () => {
  it("binds a page texture's handle in a material row once its level has made the core's texture, and the fallback after its free", async () => {
    const host = await workerHost();
    const assets = new WorkerAssets(new HandleMap());
    // Frame 1: the packet names page textures the worker has no level of yet: the fallback (0).
    expect(host.beginFrame(capacities(), settings(1))).toBe(true);
    const material = host.alloc(MATERIAL.id);
    packetWrites(host, material, PAGE_ALBEDO, PAGE_NORMAL);
    assets.mapRows(host, false);
    expect(columns(host, material)).toEqual([0, 0, 0, 0]);
    expect(host.plan().refused).toBe(false);

    // Frame 2: the albedo's level arrives before the packet (which writes no material row): the row gets the core's
    // handle and is marked written, so the core reads it this frame.
    assets.apply(host, [level(PAGE_ALBEDO)]);
    expect(host.beginFrame(capacities(), settings(2))).toBe(true);
    assets.mapRows(host, false);
    const [albedo, normal] = columns(host, material);
    expect(albedo).not.toBe(0);
    expect(albedo).not.toBe(PAGE_ALBEDO); // the core's own handle, not the page's
    expect(normal).toBe(0);
    expect(logged(host, material)).toBe(true);
    expect(host.plan().refused).toBe(false);

    // Frame 3: the normal's level (a data texture): bound beside the albedo, which keeps its handle.
    assets.apply(host, [level(PAGE_NORMAL, 2)]);
    expect(host.beginFrame(capacities(), settings(3))).toBe(true);
    assets.mapRows(host, false);
    const both = columns(host, material);
    expect(both[0]).toBe(albedo);
    expect(both[1]).not.toBe(0);
    expect(both[1]).not.toBe(albedo);
    expect(host.plan().refused).toBe(false);

    // Frame 4: nothing arrives and the packet writes nothing: the row is left as it is, not written again.
    expect(host.beginFrame(capacities(), settings(4))).toBe(true);
    assets.mapRows(host, false);
    expect(columns(host, material)).toEqual(both);
    expect(logged(host, material)).toBe(false);
    expect(host.plan().refused).toBe(false);

    // Frame 5: the page rewrites the row (a resync brings every row whole): mapped from the page's handles again.
    expect(host.beginFrame(capacities(), settings(5))).toBe(true);
    packetWrites(host, material, PAGE_ALBEDO, PAGE_NORMAL);
    assets.mapRows(host, true);
    expect(columns(host, material)).toEqual(both);
    expect(host.plan().refused).toBe(false);

    // Frame 6: the page frees its albedo: the core's texture is freed and the row falls back, marked written.
    assets.apply(host, [{ kind: "textureFree", texture: PAGE_ALBEDO }]);
    expect(host.beginFrame(capacities(), settings(6))).toBe(true);
    assets.mapRows(host, false);
    expect(columns(host, material)).toEqual([0, both[1], 0, 0]);
    expect(logged(host, material)).toBe(true);
    expect(host.plan().refused).toBe(false);
  });

  it("gives the core its own handles of the textures a frame's settings and records name (CM4's S3)", async () => {
    const host = await workerHost();
    const assets = new WorkerAssets(new HandleMap());
    const records = new FrameRecords(), image = COOKIE_RECT.fields.image.offset;
    const at = 1024, length = 32; // (a place in the module's memory the test owns: the arguments block)
    const settingsAt = (host.memory.call.args_ptr() >>> 0) + at;
    const mapped = (): number[] => {
      host.memory.sync();
      const data = host.memory.data;
      records.clear();
      records.data.setUint32(records.add(COOKIE_RECT) + image, PAGE_NORMAL, true);
      data.setUint32(settingsAt + FRAME_SETTINGS.fields.environmentImage.offset, PAGE_ALBEDO, true);
      records.copyTo(data, settingsAt + FRAME_SETTINGS.stride);
      assets.mapSettings(host, settingsAt, length);
      return [data.getUint32(settingsAt + FRAME_SETTINGS.fields.environmentImage.offset, true), data.getUint32(settingsAt + FRAME_SETTINGS.stride + image, true)];
    };
    expect(mapped()).toEqual([0, 0]); // no level of either yet
    assets.apply(host, [level(PAGE_ALBEDO), level(PAGE_NORMAL, 2)]);
    const [environment, cookie] = mapped();
    expect(environment).not.toBe(0);
    expect(cookie).not.toBe(0);
    expect(new Set([environment, cookie, PAGE_ALBEDO, PAGE_NORMAL]).size).toBe(4); // the core's own handles
  });

  it("makes a page's array texture with its layers, writes each level into the layer it names, and maps its handle (S0i)", async () => {
    const host = await workerHost();
    const assets = new WorkerAssets(new HandleMap());
    const calls = host.memory.call as unknown as {
      texture_alloc(width: number, height: number, depth: number, format: number, mips: number): number;
      texture_write(texture: number, mip: number, ptr: number, length: number, layer: number): number;
    };
    const allocs = vi.spyOn(calls, "texture_alloc"), writes = vi.spyOn(calls, "texture_write");
    /** Level 0 of layer `layer` of a 4 × 2 page array of three layers. */
    const layer = (n: number): Upload => ({ kind: "texture", texture: PAGE_ALBEDO, width: 4, height: 2, layers: 3, format: 1, mips: 1, mip: 0, layer: n, bytes: new Uint8Array(32).fill(n).buffer });
    assets.apply(host, [layer(0), layer(2)]);
    // one texture, made with the three layers the upload carries; each level into its own layer, taken by the core
    expect(allocs.mock.calls).toEqual([[4, 2, 3, 1, 1]]);
    expect(writes.mock.calls.map((c) => [c[1], c[4]])).toEqual([[0, 0], [0, 2]]);
    expect(writes.mock.results.map((r) => r.value)).toEqual([1, 1]);
    const core = allocs.mock.results[0]!.value as number;
    expect(core).not.toBe(0);
    expect(writes.mock.calls.every((c) => c[0] === core)).toBe(true);
    // a layer the array has not: the core refuses it for good (2), which no plain texture's write is
    assets.apply(host, [layer(3)]);
    expect(allocs).toHaveBeenCalledTimes(1);
    expect(writes.mock.results.at(-1)!.value).toBe(2);
    // the page's handle in a material row's own slot is the core's array from then on
    expect(host.beginFrame(capacities(), settings(1))).toBe(true);
    const material = host.alloc(MATERIAL.id);
    host.meshes.writeMaterial(material, MATERIAL_SURFACE_OPAQUE, 0, 0, 0, [1, 1, 0, 0], 1);
    const row = material & HANDLE_INDEX_MASK;
    host.memory.views(MATERIAL).textures[row * 8] = PAGE_ALBEDO;
    assets.mapRows(host, false);
    expect(host.memory.views(MATERIAL).textures[row * 8]).toBe(core);
    expect(host.plan().refused).toBe(false);
  });

  /** The texture calls of the module, to be watched and answered for. */
  interface TextureCalls {
    texture_alloc(width: number, height: number, depth: number, format: number, mips: number): number;
    texture_stage(length: number): number;
    texture_write(texture: number, mip: number, ptr: number, length: number, layer: number): number;
  }

  it("keeps a texture's level the core has no room for and tries it again each frame, until it is taken, freed or handed over anew (Q42)", async () => {
    const host = await workerHost();
    const said: string[] = [];
    const refusals = new WorkerRefusals((text) => void said.push(text));
    const assets = new WorkerAssets(new HandleMap(), refusals);
    const calls = host.memory.call as unknown as TextureCalls;
    const writes = vi.spyOn(calls, "texture_write"), stages = vi.spyOn(calls, "texture_stage");
    const filled = (texture: number, value: number): Upload => ({ ...(level(texture) as Extract<Upload, { kind: "texture" }>), bytes: new Uint8Array(32).fill(value).buffer });
    /** The bytes the last write handed the core. */
    const last = (): number => new Uint8Array(host.buffer(), writes.mock.lastCall![2], 32)[0]!;
    // not now (0): kept, and tried again by a frame that carries nothing, whole
    writes.mockReturnValueOnce(0).mockReturnValueOnce(0);
    assets.apply(host, [filled(PAGE_ALBEDO, 5)]);
    assets.apply(host, null);
    expect(writes).toHaveBeenCalledTimes(2);
    assets.apply(host, null);
    expect(writes.mock.results.at(-1)!.value).toBe(1);
    assets.apply(host, null);
    expect(writes, "taken: nothing is asked again").toHaveBeenCalledTimes(3);
    // no memory to stage it in: kept too
    stages.mockReturnValueOnce(0);
    assets.apply(host, [filled(PAGE_NORMAL, 6)]);
    expect(writes).toHaveBeenCalledTimes(3);
    assets.apply(host, null);
    expect(writes.mock.results.at(-1)!.value).toBe(1);
    // handed over anew: the later bytes alone
    writes.mockReturnValueOnce(0).mockReturnValueOnce(0);
    assets.apply(host, [filled(PAGE_ALBEDO, 7)]);
    assets.apply(host, [filled(PAGE_ALBEDO, 8)]);
    const tried = writes.mock.calls.length;
    assets.apply(host, null);
    expect(writes).toHaveBeenCalledTimes(tried + 1);
    expect(last()).toBe(8);
    // freed: let go of, before anything is tried
    writes.mockReturnValueOnce(0);
    assets.apply(host, [filled(PAGE_ALBEDO, 9)]);
    const before = writes.mock.calls.length;
    assets.apply(host, [{ kind: "textureFree", texture: PAGE_ALBEDO }]);
    assets.apply(host, null);
    expect(writes).toHaveBeenCalledTimes(before);
    // a call refused for now is a refusal the page is told the count of, once a level however often it is tried
    expect([refusals.count, said]).toEqual([5, []]);
  });

  it("lets go of a texture its device refuses for good, and says so once, by its material's row (Q42)", async () => {
    const host = await workerHost();
    const said: string[] = [];
    const refusals = new WorkerRefusals((text) => void said.push(text));
    const assets = new WorkerAssets(new HandleMap(), refusals);
    const calls = host.memory.call as unknown as TextureCalls;
    const writes = vi.spyOn(calls, "texture_write"), allocs = vi.spyOn(calls, "texture_alloc");
    writes.mockReturnValueOnce(2).mockReturnValueOnce(2);
    const frame = (n: number, uploads: readonly Upload[] | null, base = 0): void => {
      assets.apply(host, uploads);
      expect(host.beginFrame(capacities(), settings(n))).toBe(true);
      if (base !== 0) packetWrites(host, (material ||= host.alloc(MATERIAL.id)), base, 0);
      assets.mapRows(host, false);
      expect(host.plan().refused).toBe(false);
    };
    let material = 0;
    frame(1, [level(PAGE_ALBEDO), { ...(level(PAGE_ALBEDO) as Extract<Upload, { kind: "texture" }>), mip: 1 }], PAGE_ALBEDO);
    const row = material & HANDLE_INDEX_MASK;
    // (`warned`: the page puts the material's file in the place of `material row N`, `errorWords.ts`)
    expect(said).toEqual([`[myco] the core frame's worker reported an error: material row ${row} names a texture of 4 × 2 that this GPU device never takes: it draws as the fallback. Said once a texture.`]);
    expect(refusals.count).toBe(1);
    frame(2, null);
    expect(writes, "no try").toHaveBeenCalledTimes(2);
    // one past the device's sizes is refused where it is made; no material names it (a lightmap)
    allocs.mockReturnValueOnce(0);
    frame(3, [{ ...(level(PAGE_NORMAL) as Extract<Upload, { kind: "texture" }>), layers: 3 }]);
    expect(said.slice(1)).toEqual(["[myco] the core frame's worker reported an error: a texture of 4 × 2 with 3 layers that this GPU device never takes draws as the fallback. Said once a texture."]);
    expect(refusals.count).toBe(2);
    // the page hands it over again (for another device): tried as any other
    frame(4, [level(PAGE_NORMAL)]);
    expect(writes.mock.results.at(-1)!.value).toBe(1);
    expect(said).toHaveLength(2);
  });

  it("keeps a mesh the core refused and tries it again each frame, until it is taken, freed or handed over anew (FX25, Q13)", async () => {
    const host = await workerHost();
    const assets = new WorkerAssets(new HandleMap());
    const mesh = (handle: number, vertices = 3): Upload => ({ kind: "mesh", mesh: handle, layout: MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV, vertexBytes: vertices * 32, indexBytes: 12, bytes: new ArrayBuffer(vertices * 32 + 12) });
    const refused = (): number[] => {
      const list = new ReusedList<number>();
      assets.refusedMeshes(list);
      return [...(list.posted() ?? [])];
    };
    const allocs = vi.spyOn(host, "meshAlloc"), commits = vi.spyOn(host, "meshCommit");
    commits.mockReturnValueOnce(false).mockReturnValueOnce(false).mockReturnValueOnce(false);
    assets.apply(host, [mesh(1), mesh(2), mesh(3)]);
    expect(refused()).toEqual([1, 2, 3]);
    expect(allocs).toHaveBeenCalledTimes(3);

    // The next frame: the bytes are staged in the core, so a try is the commit alone. One is freed, one comes anew.
    // (the freed one is not tried: its room is given back before the others ask for some)
    commits.mockReturnValueOnce(true).mockReturnValueOnce(false).mockReturnValueOnce(false);
    assets.apply(host, [{ kind: "meshFree", mesh: 2 }, mesh(3, 6)]);
    expect(refused()).toEqual([3]);
    expect(allocs).toHaveBeenCalledTimes(4);
    expect(allocs.mock.lastCall!.slice(0, 2)).toEqual([3, 6 * 32]);

    // Refused by the core's own room: the bytes wait here, and go in whole once there is room.
    allocs.mockReturnValueOnce(0);
    assets.apply(host, [mesh(4)]); // (3 is tried first, and taken)
    expect(refused()).toEqual([4]);
    assets.apply(host, null); // a frame that carries nothing
    expect(refused()).toEqual([]);
    expect(allocs.mock.lastCall![0]).toBe(4);
    expect(commits.mock.lastCall![0]).toBe(4);
    const calls = commits.mock.calls.length;
    assets.apply(host, null);
    expect(commits).toHaveBeenCalledTimes(calls); // taken: nothing is asked again
  });

  it("asks each frame after a mesh and a texture taken, until their device has vouched for them, and names those it lost until they come again (Q34)", async () => {
    const host = await workerHost(), refusals = new WorkerRefusals();
    const assets = new WorkerAssets(new HandleMap(), refusals);
    const list = new ReusedList<number>();
    const named = (kind: "refusedMeshes" | "waitingMeshes" | "lostMeshes" | "waitingTextures" | "lostTextures"): number[] => {
      assets[kind](list);
      return [...(list.posted() ?? [])];
    };
    const all = () => [named("refusedMeshes"), named("waitingMeshes"), named("lostMeshes"), named("waitingTextures"), named("lostTextures")];
    const mesh: Upload = { kind: "mesh", mesh: 1, layout: MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV, vertexBytes: 96, indexBytes: 12, bytes: new ArrayBuffer(108) };
    const calls = host.memory.call as unknown as { mesh_commit(mesh: number): number; texture_answer(texture: number): number };
    const commit = vi.spyOn(calls, "mesh_commit").mockReturnValue(3), answer = vi.spyOn(calls, "texture_answer").mockReturnValue(0);
    assets.apply(host, [mesh, level(PAGE_ALBEDO)]);
    expect(all()).toEqual([[], [1], [], [PAGE_ALBEDO], []]);
    assets.apply(host, null);
    expect([commit.mock.calls.length, answer.mock.calls.length], "asked once a frame").toEqual([2, 2]);
    expect(refusals.count).toBe(0);
    // no memory for either after all: named until the page hands them over again, and not asked for again
    commit.mockReturnValue(4);
    answer.mockReturnValue(2);
    for (let i = 0; i < 3; i++) assets.apply(host, null);
    expect(all()).toEqual([[], [], [1], [], [PAGE_ALBEDO]]);
    expect([commit.mock.calls.length, answer.mock.calls.length, refusals.count]).toEqual([3, 3, 0]);
    // handed over again: the core keeps this mesh's bytes and has no room yet, which is a refusal, tried each frame
    commit.mockReturnValue(0);
    answer.mockReturnValue(0);
    assets.apply(host, [mesh, level(PAGE_ALBEDO)]);
    expect(all()).toEqual([[1], [], [], [PAGE_ALBEDO], []]);
    expect(refusals.count).toBe(1);
    commit.mockReturnValue(1);
    answer.mockReturnValue(1);
    assets.apply(host, null);
    expect(all()).toEqual([[], [], [], [], []]);
    const asked = commit.mock.calls.length + answer.mock.calls.length;
    assets.apply(host, null);
    expect(commit.mock.calls.length + answer.mock.calls.length, "vouched for: nothing is asked again").toBe(asked);
    // freed as it waits
    answer.mockReturnValue(0);
    assets.apply(host, [level(PAGE_ALBEDO)]);
    assets.apply(host, [{ kind: "textureFree", texture: PAGE_ALBEDO }]);
    expect(named("waitingTextures")).toEqual([]);
    commit.mockRestore();
    answer.mockRestore();
  });

  it("does not try again a mesh the device can never hold, names it as long, and takes other bytes for it (FX28, Q27)", async () => {
    const host = await workerHost();
    const assets = new WorkerAssets(new HandleMap());
    const list = new ReusedList<number>();
    const refused = (): number[] => {
      assets.refusedMeshes(list);
      return [...(list.posted() ?? [])];
    };
    const mesh = (handle: number, vertices: number): Upload => {
      const vertexBytes = vertices * 32, bytes = new ArrayBuffer(64); // (what is past it reads as nothing: the size is what is refused)
      return { kind: "mesh", mesh: handle, layout: MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV, vertexBytes, indexBytes: 12, bytes };
    };
    const commits = vi.spyOn(host, "meshCommit"), allocs = vi.spyOn(host, "meshAlloc");
    const row = (): number => {
      expect(host.beginFrame(capacities({ meshes: 4 }), settings(1))).toBe(true);
      const handle = host.alloc(MESH.id);
      expect(host.plan().refused).toBe(false);
      return handle;
    };
    const handle = row();
    const past = (256 * 1024 * 1024) / 32 + 1; // the null device's `maxBufferSize`, and a vertex
    vi.spyOn(console, "error").mockImplementation(() => {});
    assets.apply(host, [mesh(handle, past)]);
    expect(commits.mock.results.map((r) => r.value)).toEqual([false]);
    expect(host.meshRefusedForGood).toBe(true);
    for (let i = 0; i < 3; i++) assets.apply(host, null);
    expect([commits.mock.calls.length, allocs.mock.calls.length], "no try").toEqual([1, 1]);
    expect(refused()).toEqual([handle]);
    assets.apply(host, [{ ...(mesh(handle, 3) as Extract<Upload, { kind: "mesh" }>), bytes: new ArrayBuffer(3 * 32 + 12) }]);
    expect(refused()).toEqual([]);
  });

  it("forgets the buffers of a replaced device before the first frame's rows are mapped, and names the ones made on the next (D1, D2)", async () => {
    const host = await workerHost();
    const buffers = new WorkerBuffers();
    const assets = new WorkerAssets(buffers.handles);
    const bake = (buffer: number): Upload => ({ kind: "buffer", buffer, size: 64, usage: BUFFER_USAGE.STORAGE | BUFFER_USAGE.COPY_DST, offset: 0, bytes: null });
    const clips = (): number => host.memory.views(CROWD_ARCHETYPE).clips[row & HANDLE_INDEX_MASK]!;
    const frame = (n: number, uploads: readonly Upload[] | null, write?: number): number => {
      buffers.apply(host, uploads);
      expect(host.beginFrame(capacities({ crowdArchetypes: 4 }), settings(n))).toBe(true);
      if (row === 0) row = host.alloc(CROWD_ARCHETYPE.id);
      if (write !== undefined) host.memory.views(CROWD_ARCHETYPE).clips[host.meshes.markWritten(CROWD_ARCHETYPE, row)] = write;
      assets.mapRows(host, false);
      const now = clips();
      expect(host.plan().refused).toBe(false);
      return now;
    };
    let row = 0;
    const first = frame(1, [bake(41)], 41);
    expect(first).not.toBe(0);
    expect(host.attachNullDevice()).toBe(STATUS_OK); // the device is replaced
    expect(frame(2, null)).toBe(0);
    // the page made its buffer again under a new number: the core's is another than the dead one's
    const second = frame(3, [bake(42)], 42);
    expect(second).not.toBe(0);
    expect(second).not.toBe(first);
  });
});
