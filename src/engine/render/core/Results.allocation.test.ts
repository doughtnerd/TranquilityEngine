// What `Results` allocates in a steady frame, in a file of its own so no other test has shaped the code's feedback first.
import { describe, expect, it } from "vitest";
import { allocationsIn } from "../../tests/allocationProfile";
import { assetReady, counters, deviceRestored, frameDone, passTime, pipelineDone, plan, readback, rig } from "../../tests/resultsRig";
import { createFrameStats } from "../frameStats";
import { ASSET_KIND_MESH, COUNTERS_KIND_CLUSTERS, COUNTERS_KIND_MANY_LIGHTS, PASS_NAME_CASCADES_BEFORE, READBACK_KIND_EXPOSURE, STATUS_OK } from "./abi";
import { MANY_LIGHTS_LANE } from "./counterLanes";
import { Results } from "./Results";
import type { ReadbackRecord } from "./ResultRecords";

describe("Results allocates nothing in a steady frame", () => {
  it("reads the ring, fills the stats, decodes the records and reads the diagnostics without a sampled byte, in the whole folder", async () => {
    const r = rig(1024);
    const results = new Results(r.memory);
    // `createFrameStats`' object holds its three getters as properties, which puts it in V8's dictionary mode: every
    // number stored into one allocates a box there, whoever stores it (the renderer's own writes too). A plain object
    // of the same fields shows what `Results` itself allocates.
    const stats = { ...createFrameStats() };
    const sink = { readback: (rec: ReadbackRecord) => void (rec.values[0]! > 1e9 && console.log("x")), assetReady: () => undefined, deviceLost: () => undefined, deviceRestored: () => undefined };
    const seen = { n: 0 };
    const visit = (): void => void seen.n++;
    const frame = (n: number): void => {
      passTime(r, PASS_NAME_CASCADES_BEFORE, 100 + n);
      frameDone(r, n, 2000 + n);
      pipelineDone(r, STATUS_OK);
      counters(r, n, COUNTERS_KIND_MANY_LIGHTS, [4, 5, 6, 0.5, 1], MANY_LIGHTS_LANE.energy);
      counters(r, n, COUNTERS_KIND_CLUSTERS, [1, 2, 3]);
      readback(r, n, READBACK_KIND_EXPOSURE, 0, [1]);
      assetReady(r, n, ASSET_KIND_MESH, STATUS_OK, n);
      deviceRestored(r, n);
    };
    const counts = plan({ drawCalls: 9, triangles: 99, stageUs: Uint32Array.of(1, 2, 3, 4, 5, 6) });
    let n = 0;
    // The ring is written by the test (its own allocations are outside the folder's files); only Results' reads are sampled.
    const reads = (): void => {
      results.frameStats(stats, counts);
      results.read(visit);
      results.readDecoded(sink, n);
      results.diagnostics();
      results.acknowledge();
      r.consume(results.read(() => undefined));
    };
    const warm = (): void => {
      for (let i = 0; i < 4000; i++) {
        frame(++n);
        reads();
      }
    };
    warm();
    const allocated = await allocationsIn(
      /render\/core\/(Results|ResultsRing|ResultRecords|FrameStatsWriter|rings|passTimes|frameStats)\.ts|render\/(passTimes|frameStats)\.ts/,
      () => {
        for (let i = 0; i < 400; i++) {
          // the ring is refilled outside the sampled files' work: the sample keeps the functions of the reading side only
          frame(++n);
          reads();
        }
      },
      { tries: 40 },
    );
    expect(allocated).toEqual([]);
    expect(seen.n).toBeGreaterThan(0);
  }, 120_000);
});

