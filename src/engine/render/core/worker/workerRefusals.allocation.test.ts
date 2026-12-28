// What a frame of the worker's allocates while its core refuses meshes (FX28, Q27), of each kind `workerAssets.ts` keeps:
// no room for the bytes, none for the buffers, and a mesh the device can never hold. In a file of its own so no other
// test has shaped the code's feedback first.
import { afterEach, describe, expect, it } from "vitest";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV, STATUS_OK } from "../abi";
import { CoreHost } from "../CoreHost";
import type { Upload } from "./protocol";
import { ReusedList } from "./reuse";
import { WorkerAssets } from "./workerAssets";
import { HandleMap } from "./workerHandles";

const NO_BYTES = 1, NO_BUFFERS = 2, NEVER = 3;

let host: CoreHost | null = null;
afterEach(() => {
  host?.dispose();
  host = null;
});

describe("the worker's frames while its core refuses meshes", () => {
  it("allocate nothing", { timeout: 120_000 }, async () => {
    const core = (host = await CoreHost.create([], { device: "null", wholeFrame: true }));
    expect(core.attachNullDevice()).toBe(STATUS_OK);
    // the core's answers, by mesh (a spy would record its calls)
    const alloc = core.meshAlloc.bind(core);
    let tries = 0, forGood = false;
    core.meshAlloc = (mesh, vertexBytes, indexBytes, layout) => (mesh === NO_BYTES ? 0 : alloc(mesh, vertexBytes, indexBytes, layout));
    core.meshCommit = (mesh) => {
      tries++;
      forGood = mesh === NEVER;
      return false;
    };
    Object.defineProperty(core, "meshRefusedForGood", { get: () => forGood });

    const assets = new WorkerAssets(new HandleMap());
    const mesh = (handle: number): Upload => ({ kind: "mesh", mesh: handle, layout: MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV, vertexBytes: 96, indexBytes: 12, bytes: new ArrayBuffer(108) });
    // a texture's level the core has no room for now (Q42): staged and written again each frame
    let writes = 0;
    (core.memory.call as unknown as { texture_write(): number }).texture_write = () => (writes++, 0);
    const level: Upload = { kind: "texture", texture: 7, width: 4, height: 2, layers: 1, format: 1, mips: 1, mip: 0, layer: 0, bytes: new ArrayBuffer(32) };
    assets.apply(core, [mesh(NO_BYTES), mesh(NO_BUFFERS), mesh(NEVER), level]);
    const named = new ReusedList<number>();
    let frames = 0;
    const frame = (): void => {
      frames++;
      assets.apply(core, null);
      assets.refusedMeshes(named);
    };
    for (let i = 0; i < 2000; i++) frame();
    expect(await steadyAllocations(/render\/core\/worker\/(workerAssets|reuse)\.ts/, frame, { tries: 40 })).toEqual([]);
    expect([...named.posted()!].sort()).toEqual([NO_BYTES, NO_BUFFERS, NEVER]);
    expect(tries, "one try a frame: the one there may be room for").toBe(2 + frames);
    expect(writes, "and the level's").toBe(1 + frames);
  });
});
