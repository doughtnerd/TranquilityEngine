// What the core frame's reading of the results ring allocates in a steady frame (task C9; `FrameStatsWriter`'s
// `"passes"` source), in a file of its own so no other test has shaped the code's feedback first.
import { describe, expect, it } from "vitest";
import { allocationsIn } from "../../tests/allocationProfile";
import { passTime, pipelineDone, plan, rig } from "../../tests/resultsRig";
import { createFrameStats } from "../frameStats";
import { PASS_NAME_COLOUR, PASS_NAME_GEOMETRY, PASS_NAME_PRESENT, PASS_NAME_TONEMAP, STATUS_OK } from "./abi";
import { FrameStatsWriter } from "./FrameStatsWriter";
import { readRing } from "./rings";

describe("FrameStatsWriter on the core frame allocates nothing in a steady frame", () => {
  it("reads the passes, sums them and fills the stats without a sampled byte, and keeps passMs one object", async () => {
    const r = rig(1024);
    const writer = new FrameStatsWriter("passes");
    const stats = createFrameStats();
    const ring = r.memory.call.results_ptr() >>> 0;
    const counts = plan({ drawCalls: 9, triangles: 99, stageUs: Uint32Array.of(1, 2, 3, 4, 5, 6) });
    let n = 0;
    const frame = (): void => {
      n++;
      passTime(r, PASS_NAME_GEOMETRY, 10 + (n % 7), n);
      passTime(r, PASS_NAME_COLOUR, 10, n);
      passTime(r, PASS_NAME_TONEMAP, 11, n);
      passTime(r, PASS_NAME_PRESENT, 11, n);
      pipelineDone(r, STATUS_OK);
    };
    // as the core frame's part reads it: the ring walked by its reader, then the stats written
    const reads = (): void => {
      writer.begin();
      const read = readRing(r.data, ring, writer.visit);
      writer.finish(stats, counts);
      r.consume(read);
    };
    for (let i = 0; i < 4000; i++) {
      frame();
      reads();
    }
    const record = stats.passMs;
    const allocated = await allocationsIn(
      /render\/core\/(FrameStatsWriter|PassRecord|rings)\.ts|render\/(passTimes|frameStats)\.ts/,
      () => {
        for (let i = 0; i < 400; i++) {
          frame();
          reads();
        }
      },
      { tries: 40 },
    );
    expect(allocated).toEqual([]);
    expect(stats.passMs).toBe(record);
    expect(stats.pipelinesMade).toBe(1);
  }, 120_000);
});
