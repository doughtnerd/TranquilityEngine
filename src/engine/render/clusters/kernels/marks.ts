/**
 * Streaming's marks (ADR 0781 §6, wave 4's T18), the rules the cluster pass (`clusters.ts`) applies and the CPU
 * (`streaming.ts`) reads back: where a group's bit is (`layout.ts`'s `MARKS`) and when a drawn cluster wants its finer
 * group. In KSL (ADR 0250), so `MARKS_KSL.js()` runs the very rules the GPU compiles. Internal: not public API.
 *
 * - `clusterMarkWord(marks, group, which)`: the word of `group`'s `which` mark (`MARKS.WANTED`, `MARKS.DRAWN`), from the
 *   marks' first word `marks`.
 * - `clusterMarkBit(group)`: its bit in that word.
 * - `clusterWantsFiner(packed, refined, fineEnough)`: a drawn cluster wants its `refined` group when that group's page
 *   isn't resident (`FINER_RESIDENT` clear), there is one (`refined` isn't `NONE`), and the cluster's own error is
 *   perceptible (`fineEnough` false): it is drawn coarser than the view asks for, so the finer page is fetched.
 */
import { shaderSource, type ShaderSource } from "../../shaderSource/shaderSource";
import { CLUSTER_PACKED, MARKS, NONE } from "../layout";

export const MARKS_KSL: ShaderSource = shaderSource(/* KSL */ `
FN(KU, clusterMarkWord, KU marks, KU group, KU which) {
  return marks + ((group >> 5u) * ${MARKS.PER_32}u) + which;
}

FN(KU, clusterMarkBit, KU group) {
  return 1u << (group & 31u);
}

FN(KB, clusterWantsFiner, KU packed, KU refined, KB fineEnough) {
  return ((packed & ${CLUSTER_PACKED.FINER_RESIDENT >>> 0}u) == 0u) && (refined != ${NONE >>> 0}u) && !fineEnough;
}
`);

/** The marks' WGSL for a kernel that binds `counters` read-write and `params`: the rules and `mark(group, which)`. */
export const MARKS_WGSL = `${MARKS_KSL.text("wgsl")}

const CLUSTER_MARK_WANTED: u32 = ${MARKS.WANTED}u;
const CLUSTER_MARK_DRAWN: u32 = ${MARKS.DRAWN}u;

/** Sets \`group\`'s \`which\` mark. */
fn mark(group: u32, which: u32) {
  atomicOr(&counters[clusterMarkWord(params.marks, group, which)], clusterMarkBit(group));
}
`;
