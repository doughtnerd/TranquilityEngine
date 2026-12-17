/**
 * An HLOD proxy's occluder stand-in (ADR 0786 §2.4 "Occlusion", T22): the proxy simplified to at most
 * `HLOD_STAND_IN_TRIANGLES` triangles, then hole-trimmed against the proxy as a model's stand-in is (ADR 0543 §3,
 * `models/lod/standInTrim.ts`: triangles whose own error passes 0.5 % of the diagonal are dropped, so the stand-in stays
 * inside the proxy and occludes conservatively). Its indices are into the proxy's own positions, so it is stored like a
 * model's stand-in (`OccluderStandIn`).
 *
 * Build-time, beside the proxy builders (the editor's worker and the Node export); games read the result. Null when the
 * proxy has no triangles, or the trimming module can't load (an untrimmed stand-in isn't conservative).
 *
 * Simplification is meshoptimizer's (`simplify` with `LockBorder` off: a proxy's border is a cell edge, not a seam the
 * buffer needs), as 0542's LOD levels.
 */
import { MeshoptSimplifier } from "meshoptimizer/simplifier";
import type { OccluderStandIn } from "../../scene/lod/types";
import { meshDistance, TriangleBvh } from "../lod/hausdorff";
import { loadStandInTrimmer } from "../lod/standInTrim";

/** At most this many triangles (§2.4: "trimmed to 512 triangles"). */
export const HLOD_STAND_IN_TRIANGLES = 512;

/** The stand-in of a proxy mesh (`positions` x, y, z; `indices` its triangles), or null (see the module comment). */
export async function hlodStandIn(positions: Float32Array, indices: Uint32Array, maxTriangles = HLOD_STAND_IN_TRIANGLES): Promise<OccluderStandIn | null> {
  const triangles = Math.floor(indices.length / 3);
  if (triangles === 0 || maxTriangles < 1) return null;
  await MeshoptSimplifier.ready;
  let coarse = indices.length % 3 ? indices.subarray(0, triangles * 3) : indices;
  if (triangles > maxTriangles) {
    // Error unbounded (1: the whole mesh's extent): the triangle count is the target; the trimming keeps what stays close.
    [coarse] = MeshoptSimplifier.simplify(coarse, positions, 3, maxTriangles * 3, 1);
    // The simplifier stops short of a target it can't reach without collapsing what it must keep: sloppy then.
    if (coarse.length / 3 > maxTriangles) [coarse] = MeshoptSimplifier.simplifySloppy(coarse, positions, 3, null, maxTriangles * 3, Number.MAX_VALUE);
  }
  if (coarse.length === 0) return null;
  let trim;
  try {
    trim = await loadStandInTrimmer();
  } catch {
    return null;
  }
  const trimmed = trim(positions, indices, coarse);
  if (trimmed.indices.length === 0) return null;
  // The whole stand-in's error, as a model's: the sampled two-way Hausdorff distance to the proxy over its diagonal.
  let lo0 = Infinity, lo1 = Infinity, lo2 = Infinity, hi0 = -Infinity, hi1 = -Infinity, hi2 = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    lo0 = Math.min(lo0, positions[i]!);
    lo1 = Math.min(lo1, positions[i + 1]!);
    lo2 = Math.min(lo2, positions[i + 2]!);
    hi0 = Math.max(hi0, positions[i]!);
    hi1 = Math.max(hi1, positions[i + 1]!);
    hi2 = Math.max(hi2, positions[i + 2]!);
  }
  const diagonal = Math.hypot(hi0 - lo0, hi1 - lo1, hi2 - lo2);
  const whole = indices.length % 3 ? indices.subarray(0, triangles * 3) : indices;
  const d = diagonal > 0 ? meshDistance({ positions, indices: whole, bvh: new TriangleBvh(positions, whole) }, { positions, indices: trimmed.indices }).max : 0;
  const error = d === 0 ? 0 : Number.isFinite(d) ? d / diagonal : 1;
  return { indices: trimmed.indices, error, triangleErrors: trimmed.triangleErrors, neighbors: trimmed.neighbors };
}
