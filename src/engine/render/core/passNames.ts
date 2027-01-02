/**
 * @internal The names the host gives the core's passes, in one place: the pass-time record (`PassRecord.ts`) and the
 * draw log (`DrawLog.ts`) both print them, and must not disagree.
 *
 * **Two numberings.** A *pass name id* (`PassTime.pass_name`, `DrawLogEntry.pass_name`) is the layout's `PASS_NAME_*`:
 * 1 to 6 for the fixed passes, `PASS_NAME_SHADOW_FIRST` and the `PASS_NAME_SHADOW_MOST` after it for the shadow maps,
 * 80 to 98 for the kinds' passes. A *key range* is the high byte of a pipeline key (`render_core::pipeline::keys::Pass`,
 * ids 0 to 25); the layout does not generate it, so {@link KEY_RANGE_NAMES} mirrors `keys.rs` by hand and
 * `passNames.test.ts` reads that file to check it. A kind's range name and its pass name are the same word. The one
 * range the layout does name is the host passes' (`KEY_RANGE_HOST`, 255: the keys of a pass a host declared).
 *
 * **What the low 24 bits of a key are.** The geometry (`gbuffer`), `colour`, `shadows` and `localShadows` passes draw the
 * kinds' draw records, and their local part is `index << 10 | echo`: `index` (14 bits, from 1) is the place of the draw's
 * full key in the pass's key table, assigned in the order keys are first asked for, so it is **per session**, not the
 * same from run to run; `echo` (10 bits) repeats the low ten bits of the full key's first feature word (the template's
 * variant bits). Every other range keeps its own bits (the cascades' `caster_key`, a compute pass's, tone map's and
 * present's variant bits). A key whose local bits are all set means the core could not say which pipeline it was.
 *
 * Imports only the generated layout. Internal to the render core.
 */
import {
  KEY_RANGE_HOST,
  PASS_NAME_CASCADES_AFTER,
  PASS_NAME_CASCADES_BEFORE,
  PASS_NAME_CLUSTER_SHADOW_CULL,
  PASS_NAME_CLUSTERS_EARLY,
  PASS_NAME_CLUSTERS_LATE,
  PASS_NAME_COLOUR,
  PASS_NAME_CROWD_SHADOW_CULL,
  PASS_NAME_CROWDS,
  PASS_NAME_DECALS,
  PASS_NAME_AMBIENT_OCCLUSION,
  PASS_NAME_CLOUDS,
  PASS_NAME_CONTACT_SHADOWS,
  PASS_NAME_FOG,
  PASS_NAME_SKY,
  PASS_NAME_VIRTUAL_SHADOWS,
  PASS_NAME_VOLUMETRIC_FOG,
  PASS_NAME_DISTANCE_FIELD,
  PASS_NAME_MANY_LIGHTS,
  PASS_NAME_GLOBAL_ILLUMINATION,
  PASS_NAME_TEMPORAL,
  PASS_NAME_REFLECTION_RAYS,
  PASS_NAME_REFLECTION_FILTER,
  PASS_NAME_SCREEN_PROBES,
  PASS_NAME_SCREEN_PROBE_FILTER,
  PASS_NAME_GATHER,
  PASS_NAME_GATHER_HISTORY,
  PASS_NAME_REFLECTION_BLUR,
  PASS_NAME_MANY_LIGHTS_RAYS,
  PASS_NAME_MANY_LIGHTS_SHADE,
  PASS_NAME_MANY_LIGHTS_FILTER,
  PASS_NAME_GEOMETRY,
  PASS_NAME_HAIR_PREPASS,
  PASS_NAME_INSTANCE_CULL,
  PASS_NAME_PRESENT,
  PASS_NAME_PYRAMID,
  PASS_NAME_SHADOW_FIRST,
  PASS_NAME_SHADOW_MOST,
  PASS_NAME_SKIN,
  PASS_NAME_TERRAIN,
  PASS_NAME_TERRAIN_DETAILS,
  PASS_NAME_TONEMAP,
} from "./abi";

/** The fixed and kind passes' names by pass name id (the shadow maps' `shadow<i>` are made by {@link passNameLabel}). */
export const PASS_NAMES: ReadonlyMap<number, string> = new Map<number, string>([
  [PASS_NAME_CASCADES_BEFORE, "cascadesBefore"],
  [PASS_NAME_CASCADES_AFTER, "cascadesAfter"],
  [PASS_NAME_GEOMETRY, "geometry"],
  [PASS_NAME_COLOUR, "colour"],
  [PASS_NAME_TONEMAP, "tonemap"],
  [PASS_NAME_PRESENT, "present"],
  [PASS_NAME_SKIN, "skin"],
  [PASS_NAME_INSTANCE_CULL, "instanceCull"],
  [PASS_NAME_PYRAMID, "pyramid"],
  [PASS_NAME_CLUSTERS_EARLY, "clustersEarly"],
  [PASS_NAME_CLUSTERS_LATE, "clustersLate"],
  [PASS_NAME_CLUSTER_SHADOW_CULL, "clusterShadowCull"],
  [PASS_NAME_CROWD_SHADOW_CULL, "crowdShadowCull"],
  [PASS_NAME_CROWDS, "crowds"],
  [PASS_NAME_TERRAIN, "terrain"],
  [PASS_NAME_TERRAIN_DETAILS, "terrainDetails"],
  [PASS_NAME_HAIR_PREPASS, "hairPrepass"],
  [PASS_NAME_DECALS, "decals"],
  [PASS_NAME_AMBIENT_OCCLUSION, "ambientOcclusion"],
  [PASS_NAME_CONTACT_SHADOWS, "contactShadows"],
  [PASS_NAME_VOLUMETRIC_FOG, "volumetricFog"],
  [PASS_NAME_VIRTUAL_SHADOWS, "virtualShadows"],
  [PASS_NAME_FOG, "fogOver"],
  [PASS_NAME_SKY, "sky"],
  [PASS_NAME_CLOUDS, "clouds"],
  [PASS_NAME_DISTANCE_FIELD, "distanceField"],
  [PASS_NAME_MANY_LIGHTS, "manyLights"],
  [PASS_NAME_GLOBAL_ILLUMINATION, "globalIllumination"],
  [PASS_NAME_TEMPORAL, "temporal"],
  [PASS_NAME_REFLECTION_RAYS, "reflectionRays"],
  [PASS_NAME_REFLECTION_FILTER, "reflectionFilter"],
  [PASS_NAME_SCREEN_PROBES, "screenProbes"],
  [PASS_NAME_SCREEN_PROBE_FILTER, "screenProbeFilter"],
  [PASS_NAME_GATHER, "gather"],
  [PASS_NAME_GATHER_HISTORY, "gatherHistory"],
  [PASS_NAME_REFLECTION_BLUR, "reflectionBlur"],
  [PASS_NAME_MANY_LIGHTS_RAYS, "manyLightsRays"],
  [PASS_NAME_MANY_LIGHTS_SHADE, "manyLightsShade"],
  [PASS_NAME_MANY_LIGHTS_FILTER, "manyLightsFilter"],
]);

/** The name of pass name id `id`: a fixed or kind pass's, a shadow map's `shadow<i>`, else `pass <id>`. */
export function passNameLabel(id: number): string {
  const known = PASS_NAMES.get(id);
  if (known !== undefined) return known;
  const shadow = id - PASS_NAME_SHADOW_FIRST;
  return shadow >= 0 && shadow < PASS_NAME_SHADOW_MOST ? `shadow${shadow}` : `pass ${id}`;
}

/**
 * The pipeline key ranges' names, by the key's high byte: `render_core::pipeline::keys::Pass::name`, ids 0 to 28 in
 * `keys.rs`' `PASSES` order. Mirrored by hand (the layout does not generate them); `passNames.test.ts` checks this
 * against the Rust file.
 */
export const KEY_RANGE_NAMES: readonly string[] = [
  "cascades",
  "gbuffer",
  "colour",
  "tonemap",
  "present",
  "shadows",
  "localShadows",
  "skin",
  "instanceCull",
  "pyramid",
  "clustersEarly",
  "clustersLate",
  "clusterShadowCull",
  "crowdShadowCull",
  "crowds",
  "terrain",
  "terrainDetails",
  "hairPrepass",
  "decals",
  "ambientOcclusion",
  "contactShadows",
  "volumetricFog",
  "virtualShadows",
  "fogOver",
  "sky",
  "clouds",
  "distanceField",
  "manyLights",
  "globalIllumination",
  "temporal",
];

/** The name of the host passes' key range (`KEY_RANGE_HOST`, layout revision 12): `keys.rs`' `HOST_RANGE_NAME`. */
export const KEY_RANGE_HOST_NAME = "hostPasses";

/** The name of key range `id` (a key's high byte): the host passes' for `KEY_RANGE_HOST`, `pass <id>` for one no pass has. */
export function keyRangeLabel(id: number): string {
  if (id === KEY_RANGE_HOST) return KEY_RANGE_HOST_NAME;
  return KEY_RANGE_NAMES[id] ?? `pass ${id}`;
}
