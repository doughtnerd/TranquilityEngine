/**
 * @internal How the core says that the device refused a cluster kernel's pipeline (tasks FX35 and FX36, the register's
 * K57): a `PipelineDone` record on its results ring that failed, with a key of the range of the kernels that cull and
 * cut for the views and the shadow views (`passNames.ts`' `clustersEarly`; `render-core`'s `Pipelines::fail`, which
 * names the kernel in the error ring beside it). Such a kernel never runs, so a mesh flagged to draw by its clusters
 * on that device would be drawn by neither path: whoever reads the core's results keeps cluster meshes plain on it
 * (`frame/clusterRows.ts` on the page; `worker/WorkerCore.ts` in a worker, which says so in its answers). The late
 * kernels' range is left out: the early cull keeps nothing back for a late pass that does not run.
 */
import { PIPELINE_DONE, STATUS_OK } from "./abi";
import { keyRangeLabel } from "./passNames";

/** The key range of the kernels that cull and cut for the views and the shadow views (a key's high byte names it). */
const EARLY_KERNELS = "clustersEarly";

/** Whether the results-ring record of `opcode` at `at` in `data` says that the device refused such a kernel's pipeline. */
export function kernelRefused(opcode: number, data: DataView, at: number): boolean {
  if (opcode !== PIPELINE_DONE.opcode || data.getUint32(at + PIPELINE_DONE.fields.status.offset, true) === STATUS_OK) return false;
  return keyRangeLabel(data.getUint32(at + PIPELINE_DONE.fields.keyHash.offset, true) >>> 24) === EARLY_KERNELS;
}
