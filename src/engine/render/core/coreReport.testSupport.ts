// What a core reports of its last frame (`coreReport.ts`), for the tests of the two surfaces that hand it on: the null
// device runs no kernel and a plan of a few rows takes less than a microsecond a stage, so the words are written where
// the core writes its own, each a number no other has.
import { DIAGNOSTICS, PLAN_SUMMARY } from "./abi";
import type { CoreHost } from "./CoreHost";

/** What {@link reportAs} has a core say, `n` times over: every figure another number. */
export const reported = (n = 1) => ({
  counters: {
    gpuCulledInstances: 101 * n,
    indirectDraws: 102 * n,
    skinnedVertices: 103 * n,
    terrainPatches: 104 * n,
    terrainTiles: 105 * n,
    clusterShadowInstances: 106 * n,
    clusterShadowLayers: 107 * n,
    meshesHeld: 108 * n,
    texturesLive: 109 * n,
  },
  // (`render-core`'s `frame.rs` `Stage`, 0 to 11, by R156's names)
  stagesUs: { log: 1 * n, bounds: 2 * n, cull: 3 * n, lists: 4 * n, streams: 5 * n, casters: 6 * n, occlusion: 7 * n, lod: 8 * n, lights: 9 * n, skin: 10 * n, gpu: 11 * n, pipeline: 12 * n },
  passUs: 13 * n,
});

/** From now on `host`'s module answers its plans' times and its counters as {@link reported} `(n)` has them. */
export function reportAs(host: CoreHost, n = 1): void {
  const { memory } = host, call: { -readonly [K in keyof typeof memory.call]: (typeof memory.call)[K] } = memory.call, plan = call.plan.bind(call), diagnostics = call.diagnostics.bind(call);
  const put = (at: number, value: number): void => memory.data.setUint32(at, value, true);
  call.plan = () => {
    const at = plan() >>> 0, f = PLAN_SUMMARY.fields;
    memory.sync();
    for (let stage = 0; stage < 6; stage++) {
      put(at + f.stageUs.offset + stage * 4, (stage + 1) * n);
      put(at + f.stageUsMore.offset + stage * 4, (stage + 7) * n);
    }
    put(at + f.passUs.offset, 13 * n);
    return at;
  };
  call.diagnostics = (out, length) => {
    const written = diagnostics(out, length), f = DIAGNOSTICS.fields;
    memory.sync();
    const words: number[] = [f.gpuCulledInstances, f.indirectDraws, f.skinnedVertices, f.terrainPatches, f.terrainTiles].map((field) => field.offset);
    for (let word = 0; word < f.reservedKinds.lanes; word++) words.push(f.reservedKinds.offset + word * 4); // (the clusters' two)
    words.push(f.meshesHeld.offset, f.texturesLive.offset);
    words.forEach((offset, i) => put((out >>> 0) + offset, (101 + i) * n));
    return written;
  };
}
