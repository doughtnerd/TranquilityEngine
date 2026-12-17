/**
 * What a built HLOD proxy feeds the other systems (ADR 0786 §2.4, T22), made at build beside the proxy: per mesh, its
 * occluder stand-in for 0543's software buffer (`standIn.ts`) and its mesh distance field for 0784's global field
 * (`distanceField/build.ts`'s builder at the default setting: 64 voxels along the mesh's longest side, the voxel never
 * under 5 cm). The proxy writer stores both in the entry (`proxyFile.ts`).
 *
 * A mesh the stand-in or the field builder can't make one for gets null there: it still draws, it just doesn't occlude
 * (beyond 0543's own rule for small meshes) or merge into the field. Build-time; games read the result.
 */
import { DEFAULT_DISTANCE_FIELD, type DistanceFieldBuild } from "../../scene/distanceField/types";
import type { OccluderStandIn } from "../../scene/lod/types";
import { buildMeshField } from "../distanceField/build";
import { distanceFieldCacheKey } from "../distanceField/cache";
import type { StoredMeshField } from "../distanceField/format";
import type { HlodProxyFeeds } from "./proxyFile";
import { hlodStandIn } from "./standIn";
import type { HlodProxy } from "./types";

/** Each mesh's stand-in and field, by the proxy's mesh order. */
export async function hlodProxyFeeds(proxy: HlodProxy, field: DistanceFieldBuild = DEFAULT_DISTANCE_FIELD): Promise<Required<Pick<HlodProxyFeeds, "standIns" | "fields">>> {
  const standIns: (OccluderStandIn | null)[] = [];
  const fields: (StoredMeshField | null)[] = [];
  for (const m of proxy.meshes) {
    const positions = m.streams.positions;
    standIns.push(await hlodStandIn(positions, m.indices).catch(() => null));
    const source = { positions, indices: m.indices };
    fields.push(await buildMeshField(source, field).then((f) => ({ key: distanceFieldCacheKey(source, field), field: f }), () => null));
  }
  return { standIns, fields };
}
