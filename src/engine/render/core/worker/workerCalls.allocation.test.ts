// What a steady frame of the worker's allocates for the page's registrations, host passes, cluster bytes and occluders
// (task W12b): a frame that carries none of them costs a look and makes nothing, nor does one in which what the core
// has no memory for waits. In a file of its own so no other test has shaped the code's feedback first.
import { afterEach, describe, expect, it } from "vitest";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { STATUS_OK } from "../abi";
import { CoreHost } from "../CoreHost";
import type { Upload } from "./protocol";
import { ClusterAnswer, WorkerClusters } from "./workerClusters";
import { HandleMap } from "./workerHandles";
import { WorkerOccluders } from "./workerOccluders";
import { WorkerPasses } from "./workerPasses";
import { WorkerRefusals } from "./workerRefusals";
import { WorkerRegistry } from "./workerRegistry";

let host: CoreHost | null = null;
afterEach(() => {
  host?.dispose();
  host = null;
});

describe("the worker's steady frames (W12b)", () => {
  it("allocate nothing for registrations, passes, cluster bytes and occluders", { timeout: 120_000 }, async () => {
    const core = (host = await CoreHost.create([], { device: "null", wholeFrame: true }));
    expect(core.attachNullDevice()).toBe(STATUS_OK);
    const refusals = new WorkerRefusals();
    const registry = new WorkerRegistry(refusals), clusters = new WorkerClusters(refusals), occluders = new WorkerOccluders(refusals);
    const passes = new WorkerPasses(new HandleMap(), refusals);
    // a pass whose buffer never comes: looked at again each frame
    const waiting: Upload = { kind: "hostPass", pass: 1, record: new ArrayBuffer(64), handles: [8] };
    passes.take(core, [waiting]);
    // a model whose records the core refused, and one that waits for memory: both are named each frame
    const answer = new ClusterAnswer(), records = (model: number, bytes = 64): Upload => ({ kind: "clusterRecords", model, bytes: new ArrayBuffer(bytes) });
    clusters.take(core, [records(1)]);
    clusters.apply(core);
    const stage = core.memory.call as unknown as { buffer_stage(length: number): number };
    stage.buffer_stage = () => 0;
    clusters.take(core, [records(2, 1 << 20)]);
    clusters.apply(core);
    expect([clusters.answer(answer)!.refusedRecords, answer.store.waiting]).toEqual([[1], 1]);
    const steady: readonly Upload[] = [{ kind: "readback", buffer: 1, offset: 0, size: 16, channel: 1 }];
    const one = (uploads: readonly Upload[] | null): void => {
      registry.apply(core, uploads);
      passes.take(core, uploads);
      clusters.take(core, uploads);
      occluders.take(uploads);
      passes.apply(core);
      clusters.apply(core);
      clusters.look(core);
      clusters.answer(answer);
      occluders.apply(core);
    };
    const frame = (): void => {
      one(null);
      one(steady);
    };
    for (let i = 0; i < 2000; i++) frame();
    expect(await steadyAllocations(/render\/core\/worker\/worker(Registry|Passes|Clusters|Occluders)\.ts/, frame, { tries: 40 })).toEqual([]);
    expect(refusals.count).toBe(1);
  });
});
