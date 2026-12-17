/**
 * Binning's shared kernels (ADR 0781 §4.5, ADR 0786 §4.5 step 2): after a count kernel has counted the items of each
 * bin, one workgroup's **prefix sum** turns the counts into each bin's first slot and its indirect arguments, then a
 * **scatter** writes each item into its bin's next slot. Cluster culling (`render/clusters/kernels/binning.ts`) and crowd
 * culling (`render/crowds/culling.ts`) both build their kernels from here; each keeps its own count (what an item's bin
 * is) and its records, so the WGSL is generated around names the caller gives.
 *
 * - **Prefix sum** (`binPrefixWgsl`): `BIN_PREFIX_LANES` invocations of one workgroup; invocation `t` owns the chunk of
 *   bins `[binChunkLo, binChunkHi)` (`BINNING_RULES`), sums its counts, the workgroup scans the sums (Hillis–Steele,
 *   inclusive, then less its own total), and each invocation walks its chunk again writing each bin's start. The caller's
 *   `write` statements run per bin with `b`, `count` and `start` in scope (arguments, cursor resets).
 * - **Scatter** (`binScatterSlotWgsl`): a bin's next slot, its start plus an atomic cursor.
 * The chunk bounds are KSL (`BINNING_RULES`), tested as JavaScript.
 *
 * References: Hillis and Steele, "Data Parallel Algorithms" (CACM 1986), the inclusive scan; Bevy `meshlet`
 * (MIT/Apache-2.0, `79896718`) writes one list for its one draw, bins per material are ours (ADR 0781 §4.5).
 * Renderer-neutral. Internal: not public API.
 */
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";

/** Invocations of the prefix sum's single workgroup. */
export const BIN_PREFIX_LANES = 256;

/** Which bins invocation `t` of `lanes` owns: `[binChunkLo, binChunkHi)` of `n`. */
export const BINNING_RULES: ShaderSource = shaderSource(/* KSL */ `
FN(KU, binChunkLo, KU t, KU n, KU lanes) {
  VAR(KU, chunk) = (n + lanes - 1u) / lanes;
  return min(t * chunk, n);
}
FN(KU, binChunkHi, KU t, KU n, KU lanes) {
  VAR(KU, chunk) = (n + lanes - 1u) / lanes;
  return min(binChunkLo(t, n, lanes) + chunk, n);
}
`);

/** What `binPrefixWgsl` generates around. */
export interface BinPrefixSpec {
  /** The entry point's name (`main`). */
  readonly entry?: string;
  /** A WGSL expression: how many bins. */
  readonly bins: string;
  /** A WGSL expression of bin `b`'s count, given `b` (a `u32` expression). */
  readonly count: (b: string) => string;
  /** WGSL statements run once per bin in order, with `b`, `count` and `start` (its first slot) in scope. */
  readonly write: string;
}

/**
 * The prefix sum's workgroup storage and entry point (`@workgroup_size(BIN_PREFIX_LANES)`). Needs `BINNING_RULES` in
 * the module (`BINNING_RULES.text("wgsl")`, once) and whatever `bins`, `count` and `write` name.
 */
export function binPrefixWgsl(spec: BinPrefixSpec): string {
  return `
const BIN_LANES: u32 = ${BIN_PREFIX_LANES}u;
var<workgroup> binSums: array<u32, ${BIN_PREFIX_LANES}>;

@compute @workgroup_size(${BIN_PREFIX_LANES})
fn ${spec.entry ?? "main"}(@builtin(local_invocation_index) t: u32) {
  let n = ${spec.bins};
  let lo = binChunkLo(t, n, BIN_LANES);
  let hi = binChunkHi(t, n, BIN_LANES);
  var total = 0u;
  for (var b = lo; b < hi; b++) { total += ${spec.count("b")}; }
  binSums[t] = total;
  workgroupBarrier();
  for (var d = 1u; d < BIN_LANES; d <<= 1u) {
    var add = 0u;
    if (t >= d) { add = binSums[t - d]; }
    workgroupBarrier();
    binSums[t] += add;
    workgroupBarrier();
  }
  var start = binSums[t] - total;
  for (var b = lo; b < hi; b++) {
    let count = ${spec.count("b")};
${spec.write
  .trim()
  .split("\n")
  .map((l) => `    ${l.trim()}`)
  .join("\n")}
    start += count;
  }
}
`;
}

/**
 * A scatter's slot function: `fn <name>(at: u32) -> u32`, bin `at`'s start plus its cursor's next value, from the array
 * `bins` (records with a plain `start` field and an atomic `cursor` field; names given).
 */
export function binScatterSlotWgsl(name: string, bins: string, start: string, cursor: string): string {
  return `
fn ${name}(at: u32) -> u32 {
  return ${bins}[at].${start} + atomicAdd(&${bins}[at].${cursor}, 1u);
}
`;
}
