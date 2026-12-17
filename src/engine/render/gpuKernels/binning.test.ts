// ADR 0781 §4.5 and 0786 §4.5: one binning module for clusters and crowds. The chunk rule runs as the JavaScript of the
// KSL the prefix kernels compile; the scan is run here as the kernel runs it (chunks, workgroup scan, walk) and checked
// against the plain exclusive sum; both cultures' kernels are built from it.
import { describe, expect, it } from "vitest";
import { BIN_PREFIX_KERNEL, BIN_SCATTER_KERNEL } from "../clusters/kernels/binning";
import { CROWD_CULL_KERNEL, CROWD_PREFIX_KERNEL } from "../crowds/culling";
import { BIN_PREFIX_LANES, BINNING_RULES, binPrefixWgsl, binScatterSlotWgsl } from "./binning";

const ksl = BINNING_RULES.js();
const lo = ksl.fn("binChunkLo") as unknown as (t: number, n: number, lanes: number) => number;
const hi = ksl.fn("binChunkHi") as unknown as (t: number, n: number, lanes: number) => number;

/** The prefix kernel's work, invocation by invocation: chunk sums, an inclusive scan, then each chunk's walk. */
function kernelStarts(counts: number[], lanes: number): number[] {
  const n = counts.length;
  const sums = Array.from({ length: lanes }, (_, t) => counts.slice(lo(t, n, lanes), hi(t, n, lanes)).reduce((a, b) => a + b, 0));
  const totals = sums.slice();
  for (let d = 1; d < lanes; d <<= 1) {
    const before = sums.slice();
    for (let t = d; t < lanes; t++) sums[t] = before[t]! + before[t - d]!;
  }
  const starts = new Array<number>(n).fill(-1);
  for (let t = 0; t < lanes; t++) {
    let start = sums[t]! - totals[t]!;
    for (let b = lo(t, n, lanes); b < hi(t, n, lanes); b++) {
      starts[b] = start;
      start += counts[b]!;
    }
  }
  return starts;
}

describe("binning (ADR 0781 §4.5, 0786 §4.5)", () => {
  it("splits any number of bins into chunks that cover each bin once, in order", () => {
    for (const n of [0, 1, 2, 255, 256, 257, 511, 1000, 4096, 70000]) {
      let next = 0;
      for (let t = 0; t < BIN_PREFIX_LANES; t++) {
        const a = lo(t, n, BIN_PREFIX_LANES), b = hi(t, n, BIN_PREFIX_LANES);
        expect(b).toBeGreaterThanOrEqual(a);
        if (b > a) {
          expect(a).toBe(next);
          next = b;
        }
      }
      expect(next).toBe(n);
    }
  });

  it("gives each bin the sum of the counts before it", () => {
    let seed = 7;
    const random = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) % 9;
    for (const [n, lanes] of [[0, 256], [3, 256], [300, 256], [1000, 256], [40, 8], [41, 4]] as const) {
      const counts = Array.from({ length: n }, random);
      const plain: number[] = [];
      counts.reduce((sum, c) => (plain.push(sum), sum + c), 0);
      expect(kernelStarts(counts, lanes)).toEqual(plain);
    }
  });

  it("builds the scan around the caller's records and writes", () => {
    const code = binPrefixWgsl({ entry: "sum", bins: "params.n", count: (b) => `counts[${b}]`, write: "firsts[b] = start;\nlasts[b] = start + count;" });
    expect(code).toContain(`@workgroup_size(${BIN_PREFIX_LANES})`);
    expect(code).toContain("fn sum(@builtin(local_invocation_index) t: u32)");
    expect(code).toContain("let n = params.n;");
    expect(code).toContain("total += counts[b];");
    expect(code).toContain("    firsts[b] = start;\n    lasts[b] = start + count;\n    start += count;");
    expect(binScatterSlotWgsl("slot", "bins", "first", "cursor")).toContain("return bins[at].first + atomicAdd(&bins[at].cursor, 1u);");
  });

  it("is the one scan clusters and crowds both compile", () => {
    const scan = "let lo = binChunkLo(t, n, BIN_LANES);";
    expect(BIN_PREFIX_KERNEL.code).toContain(scan);
    expect(CROWD_PREFIX_KERNEL.code).toContain(scan);
    expect(BIN_PREFIX_KERNEL.workgroup).toBe(BIN_PREFIX_LANES);
    expect(CROWD_PREFIX_KERNEL.workgroup).toBe(BIN_PREFIX_LANES);
    for (const code of [BIN_PREFIX_KERNEL.code, CROWD_PREFIX_KERNEL.code]) expect(code).toContain(BINNING_RULES.text("wgsl"));
    expect(BIN_SCATTER_KERNEL.code).toContain("visible[views[v].visibleFirst + binSlot(params.firstBin + bin)] = item;");
    expect(CROWD_CULL_KERNEL.code).toContain("visible[binSlot(bin)] = i;");
  });
});
