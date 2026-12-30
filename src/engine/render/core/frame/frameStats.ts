/**
 * @internal The core frame's statistics (ADR 0834; task C9, `frame/hooks.ts`' `FrameStatsPart`): after each frame the
 * core surface ran, `Graphics.frameStats` is filled with the keys Babylon's frame fills (`BabylonRenderer.writeFrameStats`)
 * for the stats the core answers, under the same names, so the timed comparison (`core-frame.md` §4.4) reads both
 * renderers on the same keys.
 *
 * | Stat | On the core frame |
 * |---|---|
 * | `passMs` | the newest frame's `PassTime` records in the results ring, by name (`PassRecord.ts`: `core / geometry`, `core / colour`, `core / tonemap`, `core / present`, a shadow map's `core / shadow<i>`, and the kinds' passes, `core / skin`, `instanceCull`, `pyramid`, `clustersEarly`, `clustersLate`, `clusterShadowCull`, `crowdShadowCull`, `crowds`, `terrain`, `terrainDetails`, `hairPrepass`, `decals`, `ambientOcclusion`, `contactShadows`), ms; one record object for the part's life, its values changing |
 * | `gpuMs` | the sum of those passes, ms, a few frames late (the device reads its timestamp queries back frames after the frame) |
 * | `drawCalls`, `triangles` | what Babylon's mean (`FrameStats`: in every pass this frame; `babylon/drawCounter.ts`): the device draws every pass of the frame issued (the shadow maps, geometry, colour, tone map, present), one a draw command whatever its instances, and their triangles, every instance counted; a draw skipped for a pipeline not ready is not counted (task S1). `execute_frame` writes them into the summary (`PlanSummary.draw_calls`, `.triangles`), which `CoreHost.executeFrame` reads again after the call; 0 for a frame whose `execute_frame` did not answer `STATUS_OK` (no pass drew it whole) |
 * | `drawListsMs` | the plan's list stages (`Lists`, `Streams`, `Casters` of `stageUs`), ms (ADR 0830: the core fills it from its own plan time) |
 * | `pipelinesMade` | `PipelineDone` records with `STATUS_OK` in the ring since the frame began |
 * | `shadersMade` | the shader modules the core made since the last frame this part filled: the difference of `Diagnostics.shaders_made`, a running count (layout revision 9), between two frames (`Results.diagnostics`) |
 * | `coreSeamMs` | 0: the core frame has no seams (ADR 0831) |
 * | `backend` | the core's device: `"webgpu"` on a GPU, `"none"` on the null device |
 *
 * **`gpuMs` and Chrome.** Chrome quantizes WebGPU timestamp queries to 100 µs unless its developer flag is on
 * (`--enable-webgpu-developer-features`), so a short pass often reads 0: such a pass is timed (its key is there, at 0)
 * and counts in the sum; a pass is never taken as untimed for reading 0. Only a pass whose encoder was submitted
 * arrives as a record. Where the device has no timestamp queries no record arrives, and `gpuMs` stays NaN and `passMs`
 * null, as with Babylon's frame (`FrameStats.gpuMs`: "NaN when unavailable").
 *
 * A frame the core refused (`summary.refused`) leaves every stat as it was. The page's own clock (`cpuMs`, `frameMs`,
 * `syncMs`, `syncParts`, `prepareMs`, `passesMs`, `submitMs`) and the sizes (`internalWidth` and the rest, `scale`) are
 * not this part's: the surface's clock and the presenter's configured size (D23) fill them.
 *
 * Allocates nothing a frame: the ring is read by the writer's visitor, made once.
 */
import type { MutableFrameStats } from "../../frameStats";
import { STATUS_OK } from "../abi";
import type { CoreHost, PlanResult } from "../CoreHost";
import { FrameStatsWriter } from "../FrameStatsWriter";
import type { CoreFrameContext, FrameStatsFactory, FrameStatsPart } from "./hooks";

/** See the file's header. One a surface. */
class CoreFrameStats implements FrameStatsPart {
  private readonly writer = new FrameStatsWriter("passes");
  private readonly backend: MutableFrameStats["backend"];
  /** `Diagnostics.shaders_made` at the last frame this part filled (0 before: the first frame counts all made since start). */
  private shadersSeen = 0;

  constructor(private readonly host: CoreHost) {
    this.backend = host.device === "gpu" ? "webgpu" : "none";
  }

  frame(out: MutableFrameStats, summary: PlanResult, status: number): void {
    if (summary.refused) return;
    const writer = this.writer;
    writer.begin();
    this.host.readResults(writer.visit);
    writer.finish(out, summary);
    if (status !== STATUS_OK) out.drawCalls = out.triangles = 0;
    // `Diagnostics.shaders_made` is a running count (wrapping past 2^32): the frame's is the difference
    const made = this.host.diagnostics().shadersMade;
    out.shadersMade = (made - this.shadersSeen) >>> 0;
    this.shadersSeen = made;
    out.coreSeamMs = 0;
    out.backend = this.backend;
  }
}

/** The frame stats' factory (`registerFrameStats` in `hooks.ts`). */
export const frameStats: FrameStatsFactory = (context: CoreFrameContext) => new CoreFrameStats(context.host);
