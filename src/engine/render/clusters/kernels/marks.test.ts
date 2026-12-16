// ADR 0781 §6 (wave 4, T18): streaming's marks as the cluster pass sets them, run as JavaScript from the same KSL the
// GPU compiles (`MARKS_KSL.js()`), against the layout `streaming.ts` reads; and the cluster pass's use of them.
import { describe, expect, it } from "vitest";
import { CLUSTER_PACKED, MARKS, NONE, marksWords } from "../layout";
import { CLUSTERS_KERNEL } from "./clusters";
import { MARKS_KSL } from "./marks";

const program = MARKS_KSL.js();
const markWord = program.fn("clusterMarkWord") as unknown as (marks: number, group: number, which: number) => number;
const markBit = program.fn("clusterMarkBit") as unknown as (group: number) => number;
const wantsFiner = program.fn("clusterWantsFiner") as unknown as (packed: number, refined: number, fineEnough: boolean) => boolean;

describe("streaming's marks (ADR 0781 §6)", () => {
  it("puts each group's wanted and drawn bits in the interleaved words streaming reads", () => {
    const groups = 100, base = 24;
    const words = new Uint32Array(base + marksWords(groups));
    for (const [group, which] of [[0, MARKS.DRAWN], [31, MARKS.WANTED], [32, MARKS.DRAWN], [99, MARKS.WANTED], [99, MARKS.DRAWN]] as const) {
      words[markWord(base, group, which)] |= markBit(group);
    }
    const marks = words.subarray(base);
    const set = (which: number) => {
      const out: number[] = [];
      for (let w = 0; w < marks.length / MARKS.PER_32; w++) for (let b = 0; b < 32; b++) if (marks[w * MARKS.PER_32 + which] & (1 << b)) out.push(w * 32 + b);
      return out;
    };
    expect(set(MARKS.DRAWN)).toEqual([0, 32, 99]);
    expect(set(MARKS.WANTED)).toEqual([31, 99]);
    expect(marksWords(groups)).toBe(8);
    expect(markBit(31) >>> 0).toBe(0x80000000);
  });

  it("wants a finer group only when it isn't resident, there is one, and the cluster's own error shows", () => {
    const level = 3 << CLUSTER_PACKED.LEVEL_SHIFT, resident = CLUSTER_PACKED.FINER_RESIDENT;
    expect(wantsFiner(level | 12, 7, false)).toBe(true);
    expect(wantsFiner((level | 12 | resident) >>> 0, 7, false)).toBe(false); // the finer group is resident: it draws
    expect(wantsFiner(level | 12, NONE, false)).toBe(false); // level 0: nothing finer
    expect(wantsFiner(level | 12, 7, true)).toBe(false); // fine enough as it is
  });

  it("is set by the cluster pass on a drawn cluster: DRAWN for its own group, WANTED for its refined one", () => {
    const code = CLUSTERS_KERNEL.code;
    expect(code).toContain(MARKS_KSL.text("wgsl"));
    const drawn = code.indexOf("candidates[room.x] = ClusterVisible(instance, item.index);");
    const marked = code.indexOf("mark(cluster.group, CLUSTER_MARK_DRAWN);");
    const wanted = code.indexOf("if (clusterWantsFiner(cluster.packed, cluster.refined, fineEnough)) { mark(cluster.refined, CLUSTER_MARK_WANTED); }");
    expect(drawn).toBeGreaterThan(0);
    expect(marked).toBeGreaterThan(drawn);
    expect(wanted).toBeGreaterThan(marked);
    // The marks' first word comes from the parameters, and the counters are raw words.
    expect(code).toContain("atomicOr(&counters[clusterMarkWord(params.marks, group, which)], clusterMarkBit(group));");
    expect(code).toMatch(/var<storage, read_write> counters: array<atomic<u32>>;/);
  });
});
