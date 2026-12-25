/**
 * The frame statistics the core answers (`FrameStats`, ADR 0780 §3.3; `api-and-models.md` section 1's table): one pass over
 * the results ring's records and the plan's summary, written into the renderer's stats object. `Results.frameStats` calls
 * {@link FrameStatsWriter.write}; `Results.ts`' header says, stat by stat, where each comes from.
 *
 * Which stat a record fills, and when:
 * - Every stat written here is written only for a frame the core planned (`plan.refused` false); a refused frame leaves the
 *   stats as the renderer wrote them, since the renderer draws that frame itself.
 * - `drawCalls`, `triangles`, `drawListsMs` and `pipelinesMade` are this frame's: written every such frame (0 when the frame
 *   made none).
 * - A stat that arrives late (`gpuMs`, `passMs`, the cluster and many-lights counters) is written when its record is in
 *   the ring and otherwise left as it was, like the Babylon renderer holds the last frame it measured.
 * - `gpuMs`, `passMs` and `lightEnergy` are getters that note a read (`createFrameStats`): nothing here reads them, only sets.
 *
 * Allocates nothing: the ring's visitor is made once, and its state is in typed arrays.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer but the stats' types.
 */
import type { MutableFrameStats } from "../frameStats";
import { COUNTERS, COUNTERS_KIND_CLUSTERS, COUNTERS_KIND_MANY_LIGHTS, FRAME_DONE, PASS_TIME, PIPELINE_DONE, STATUS_OK } from "./abi";
import { PassRecord } from "./PassRecord";
import { CLUSTERS_LANE, MANY_LIGHTS_LANE } from "./counterLanes";
import type { PlanCounts } from "./Results";
import { walkResults } from "./ResultsRing";

/** The plan's stages whose time is building the frame's draw lists (`Stage::Lists`, `Streams`, `Casters` of `frame.rs`). */
const LIST_STAGES = [3, 4, 5] as const;

/** Slots of the writer's state, in one `Float64Array` (a count and a time are both exact in a double). */
const S = {
  Pipelines: 0,
  FrameDoneSeen: 1,
  FrameDoneAt: 2,
  GpuMicros: 3,
  PassTimeSeen: 4,
  LightsSeen: 5,
  LightsFrame: 6,
  Lights: 7,
  Grid: 8,
  Pages: 9,
  Energy: 10,
  Reference: 11,
  ClustersSeen: 12,
  ClustersFrame: 13,
  ClusterInstances: 14,
  Clusters: 15,
  ClusterTriangles: 16,
  Size: 17,
} as const;

/** Fills a `FrameStats` from the results ring and the plan's summary. One per `Results`. */
export class FrameStatsWriter {
  private readonly s = new Float64Array(S.Size);
  private readonly passes = new PassRecord();

  /** Writes the stats the core answers into `out`; `data` is the memory as it is now and `ring` the results ring's header address. */
  write(out: MutableFrameStats, plan: PlanCounts, data: DataView, ring: number): void {
    if (plan.refused) return;
    const s = this.s;
    s.fill(0);
    walkResults(data, ring, this.visit);

    out.drawCalls = plan.drawCalls;
    out.triangles = plan.triangles;
    let listUs = 0;
    for (let i = 0; i < LIST_STAGES.length; i++) listUs += plan.stageUs[LIST_STAGES[i]!]!;
    out.drawListsMs = listUs / 1000;
    out.pipelinesMade = s[S.Pipelines]!;

    if (s[S.FrameDoneSeen]) {
      out.gpuMs = s[S.GpuMicros]! / 1000;
      // the pass times come with the frame's GPU time: `passMs` is null where `gpuMs` is NaN
      if (s[S.PassTimeSeen]) out.passMs = this.passes.record;
    }
    if (s[S.LightsSeen]) {
      out.sampledLights = s[S.Lights]!;
      out.lightGridIndices = s[S.Grid]!;
      out.lightPagesRequested = s[S.Pages]!;
      out.lightEnergy = s[S.Energy]!;
      out.lightReferenceFrames = s[S.Reference]!;
      out.lightCountersLate = Math.max(0, plan.frame - s[S.LightsFrame]!);
    }
    if (s[S.ClustersSeen]) {
      out.clusterInstances = s[S.ClusterInstances]!;
      out.clusters = s[S.Clusters]!;
      out.clusterTriangles = s[S.ClusterTriangles]!;
    }
  }

  private readonly visit = (opcode: number, data: DataView, at: number): void => {
    const s = this.s;
    switch (opcode) {
      case PIPELINE_DONE.opcode:
        if (data.getUint32(at + PIPELINE_DONE.fields.status.offset, true) === STATUS_OK) s[S.Pipelines]!++;
        return;
      case FRAME_DONE.opcode: {
        // the newest frame's time wins, whatever the order the records came in
        const frame = data.getUint32(at + FRAME_DONE.fields.frame.offset, true);
        if (s[S.FrameDoneSeen] && frame < s[S.FrameDoneAt]!) return;
        s[S.FrameDoneSeen] = 1;
        s[S.FrameDoneAt] = frame;
        s[S.GpuMicros] = data.getUint32(at + FRAME_DONE.fields.gpuMicros.offset, true);
        return;
      }
      case PASS_TIME.opcode: {
        if (!s[S.PassTimeSeen]) {
          s[S.PassTimeSeen] = 1;
          this.passes.begin();
        }
        const id = data.getUint32(at + PASS_TIME.fields.passName.offset, true);
        this.passes.add(id, data.getUint32(at + PASS_TIME.fields.micros.offset, true) / 1000);
        return;
      }
      case COUNTERS.opcode: {
        const f = COUNTERS.fields;
        const kind = data.getUint32(at + f.kind.offset, true);
        const frame = data.getUint32(at + f.frame.offset, true);
        const lane = at + f.values.offset;
        if (kind === COUNTERS_KIND_MANY_LIGHTS) {
          if (s[S.LightsSeen] && frame < s[S.LightsFrame]!) return;
          s[S.LightsSeen] = 1;
          s[S.LightsFrame] = frame;
          s[S.Lights] = data.getUint32(lane + MANY_LIGHTS_LANE.lights * 4, true);
          s[S.Grid] = data.getUint32(lane + MANY_LIGHTS_LANE.gridIndices * 4, true);
          s[S.Pages] = data.getUint32(lane + MANY_LIGHTS_LANE.pagesRequested * 4, true);
          s[S.Energy] = data.getFloat32(lane + MANY_LIGHTS_LANE.energy * 4, true);
          s[S.Reference] = data.getUint32(lane + MANY_LIGHTS_LANE.referenceFrames * 4, true);
        } else if (kind === COUNTERS_KIND_CLUSTERS) {
          if (s[S.ClustersSeen] && frame < s[S.ClustersFrame]!) return;
          s[S.ClustersSeen] = 1;
          s[S.ClustersFrame] = frame;
          s[S.ClusterInstances] = data.getUint32(lane + CLUSTERS_LANE.instances * 4, true);
          s[S.Clusters] = data.getUint32(lane + CLUSTERS_LANE.clusters * 4, true);
          s[S.ClusterTriangles] = data.getUint32(lane + CLUSTERS_LANE.triangles * 4, true);
        }
        return;
      }
    }
  };
}
