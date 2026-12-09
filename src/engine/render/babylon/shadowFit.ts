/**
 * ADR 0709 §2: how many fragment samplers a PBR draw's defines declare, and dropping shadows until they fit a budget.
 * Pure functions of Babylon's define names (`pbrFragmentSamplersDeclaration`, `lightFragmentDeclaration`); the
 * material plugin that applies them is `shadowBudget.ts`. Not public API (ADR 0010).
 */
export type Defines = Record<string, unknown>;

/** PBR defines that each declare one fragment sampler (`pbrFragmentSamplersDeclaration` and the includes it pulls in). */
const ONE_SAMPLER = [
  "ALBEDO", "BASE_WEIGHT", "BASE_DIFFUSE_ROUGHNESS", "AMBIENT", "OPACITY", "EMISSIVE", "LIGHTMAP", "REFLECTIVITY",
  "MICROSURFACEMAP", "METALLIC_REFLECTANCE", "REFLECTANCE", "DECAL", "BUMP", "DETAIL", "ENVIRONMENTBRDF", "IBL_CDF_FILTERING",
  "SS_THICKNESSANDMASK_TEXTURE", "SS_REFRACTIONINTENSITY_TEXTURE", "SS_TRANSLUCENCYINTENSITY_TEXTURE", "SS_TRANSLUCENCYCOLOR_TEXTURE",
  "ANISOTROPIC_TEXTURE",
] as const;
/** Defines that declare a sampler only inside a feature's block, as [feature, define]. */
const FEATURE_SAMPLER: readonly (readonly [string, string])[] = [
  ["CLEARCOAT", "CLEARCOAT_TEXTURE"], ["CLEARCOAT", "CLEARCOAT_TEXTURE_ROUGHNESS"], ["CLEARCOAT", "CLEARCOAT_BUMP"], ["CLEARCOAT", "CLEARCOAT_TINT_TEXTURE"],
  ["IRIDESCENCE", "IRIDESCENCE_TEXTURE"], ["IRIDESCENCE", "IRIDESCENCE_THICKNESS_TEXTURE"],
  ["SHEEN", "SHEEN_TEXTURE"], ["SHEEN_ROUGHNESS", "SHEEN_TEXTURE_ROUGHNESS"],
];

const on = (d: Defines, name: string): boolean => !!d[name];

/** The fragment samplers a lit draw's PBR defines declare, shadow maps left out. */
export function materialTextures(d: Defines): number {
  let n = 0;
  for (const name of ONE_SAMPLER) if (on(d, name)) n++;
  for (const [feature, name] of FEATURE_SAMPLER) if (on(d, feature) && on(d, name)) n++;
  // An environment: one map, or three without LOD-based roughness, and its irradiance map.
  if (on(d, "REFLECTION")) n += (on(d, "LODBASEDMICROSFURACE") ? 1 : 3) + (on(d, "USEIRRADIANCEMAP") ? 1 : 0);
  if (on(d, "SUBSURFACE") && on(d, "SS_REFRACTION")) n += on(d, "LODBASEDMICROSFURACE") ? 1 : 3;
  if (on(d, "AREALIGHTUSED")) n += 2; // the LTC tables
  const lights = typeof d.MAXLIGHTCOUNT === "number" ? d.MAXLIGHTCOUNT : 0;
  for (let i = 0; i < lights; i++) {
    if (!on(d, `LIGHT${i}`)) continue;
    if (on(d, `IESLIGHTTEXTURE${i}`)) n++;
    if (on(d, `PROJECTEDLIGHTTEXTURE${i}`)) n++;
    if (on(d, `AREALIGHT${i}`) && on(d, `RECTAREALIGHTEMISSIONTEXTURE${i}`)) n++;
    if (on(d, `CLUSTLIGHT${i}`)) n += 2; // the light data and the tile mask
  }
  return n;
}

/** The samplers light `i`'s shadow declares: none, its map, or its map and a depth copy (PCSS). */
export function shadowTextures(d: Defines, i: number): number {
  if (!on(d, `LIGHT${i}`) || !on(d, `SHADOW${i}`)) return 0;
  return on(d, `SHADOWPCSS${i}`) ? 2 : 1;
}

/** The shadow defines Babylon sets per light (`PrepareDefinesForLight`). */
const SHADOW_DEFINES = [
  "SHADOW", "SHADOWCSM", "SHADOWCSMDEBUG", "SHADOWCSMNUM_CASCADES", "SHADOWCSMUSESHADOWMAXZ", "SHADOWCSMNOBLEND", "SHADOWCSM_RIGHTHANDED",
  "SHADOWPCF", "SHADOWPCSS", "SHADOWPOISSON", "SHADOWESM", "SHADOWCLOSEESM", "SHADOWCUBE", "SHADOWLOWQUALITY", "SHADOWMEDIUMQUALITY",
] as const;

/** Light `i` lights the draw without its shadow. */
export function dropShadow(d: Defines, i: number): void {
  for (const name of SHADOW_DEFINES) d[`${name}${i}`] = false;
}

/**
 * Drop shadows until the draw's samplers fit `budget`: `own` are the samplers it needs besides shadow maps, and
 * `distance(i)` ranks light `i` (larger drops first). Returns the indices dropped, in order.
 */
export function fitShadows(d: Defines, own: number, budget: number, distance: (i: number) => number): number[] {
  const lights = typeof d.MAXLIGHTCOUNT === "number" ? d.MAXLIGHTCOUNT : 0;
  const shadowed: number[] = [];
  let total = own;
  for (let i = 0; i < lights; i++) {
    const t = shadowTextures(d, i);
    if (t === 0) continue;
    shadowed.push(i);
    total += t;
  }
  if (total <= budget) return [];
  const order = shadowed.map((i) => ({ i, far: distance(i) })).sort((a, b) => b.far - a.far || b.i - a.i);
  const dropped: number[] = [];
  for (const { i } of order) {
    if (total <= budget) break;
    total -= shadowTextures(d, i);
    dropShadow(d, i);
    dropped.push(i);
  }
  return dropped;
}
