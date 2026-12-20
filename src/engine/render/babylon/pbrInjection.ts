/**
 * The places this engine patches Babylon's PBR shaders (ADR 0222), in one module.
 *
 * Babylon's material plugins take custom code by injection point. Most are Babylon's own named
 * points (`CUSTOM_FRAGMENT_DEFINITIONS`...), which callers spell themselves. The rest are not in the
 * shader, so the code goes where a regular expression matches the include-expanded source (a key
 * starting with "!"; Babylon replaces every match, and the replacement replaces the matched text).
 * Babylon expands its includes before plugin code goes in, so `#include<pbrBlockNormalFinal>` and
 * the like are no longer there to match: the points here are statements and calls of the expanded
 * shader, in WGSL and in GLSL.
 *
 * A point is asked for by name (`PBR_POINTS`) and the module owns three things the callers used to
 * repeat: the pattern per shader language, the rule that a replacement re-declares what it replaced
 * (the matched statement or call head comes back out, so the caller writes only what it adds), and
 * the key/replacement entries Babylon takes (`pbrInjections`). Callers never see a pattern.
 *
 * How a point takes code:
 * - "statement": code goes before Babylon's statement, which the module then re-declares; the
 *   point also takes `{ before, after }` to add code after it (the vertex `worldPos`, for the
 *   varyings that read it);
 * - "after": Babylon's matched lines come back first, then the code;
 * - "argument": the code is the call's argument, the module writes the call's head;
 * - "value": the code is the value of a variable, the module writes its declaration;
 * - "read": the code replaces every read of one of Babylon's PBR uniforms (WGSL only: GLSL passes
 *   them as function parameters, which a replacement would break);
 * - "perLight": the code goes in once per light of Babylon's unrolled light loop, `{X}` in it standing for that
 *   light's index (its place in the mesh's `lightSources`);
 * - "perLightAfter" (ADR 0785): as "perLight", after Babylon's matched lines instead of before them;
 * - "perLightCondition" (ADR 0783): the code is a preprocessor condition joined with `||` to one of Babylon's per-light
 *   `#if` lines, `{X}` standing for the light's index;
 * - "lighting" (ADR 0691): the code goes in once per light wherever Babylon adds a light's diffuse or specular to its
 *   totals: in the unrolled loop (each light Babylon computes in `main`) and in the clustered-light loop (ADR 0079,
 *   each light of a cluster, inside `computeClusteredLighting`). The module wraps the code in a block that names the
 *   same things in both places (`N`, `V`, `lightColor`, `shadow`; `preInfo`, `info`, `surfaceAlbedo` and
 *   `reflectivityOut` are Babylon's own in both), so one piece of code serves both loops. It makes two entries;
 * - "replace": the code replaces each match (an expression in place of one of Babylon's).
 *
 * The "lighting" points are regular expressions rather than Babylon's `CUSTOMUSERLIGHTING` hook
 * (`computeCustomDiffuseLighting(info, diffuseBase, shadow)`): that hook is only in the unrolled loop, sees the light's
 * `info` but not its `preInfo` (L, H, N·L), replaces the whole accumulation (clear coat, sheen and transmission too),
 * and is one define for the whole material, so two plugins can't share it.
 */
/** The shader languages Babylon's PBR material ships in: WGSL on WebGPU, GLSL on WebGL2. */
export type PbrLanguage = "wgsl" | "glsl";

/** The PBR shader a point is in. */
export type PbrStage = "vertex" | "fragment";

/** Every named point, and the shader it is in. */
export const PBR_POINTS = {
  /** Vertex: where the world position is computed; code before it moves the vertex. */
  worldPosition: "vertex",
  /**
   * Vertex (ADR 0685, 0761): the object-space position the motion vector's previous clip position is computed from
   * (`previousViewProjection * finalPreviousWorld * position`), in place of this frame's `positionUpdated`: where a plugin
   * that moves vertices over time (wind) says where the vertex was last frame. The code is a vec3 expression. Babylon
   * computes it twice in the expanded shader: in `main` for meshes without bone velocities and in the prepass include.
   */
  previousPosition: "vertex",
  /** Fragment: the albedo block's declaration, just after the normal is final (code here may change `normalW`). */
  albedoBlock: "fragment",
  /**
   * Fragment (ADR 0785 §6.5): statements right after the per-pixel normal is final (the normal map, detail map, forced
   * forward normal and the two-sided flip applied), before the albedo block. Code here may set `normalW` (DBuffer decal
   * normals: `normalize(normalW * w1 + Nd)`); everything after it (lighting, the geometry pass's normal output,
   * reflections) reads the result. In scope: `normalW`, `viewDirectionW`, the position (`vPositionW` in GLSL,
   * `fragmentInputs.vPositionW` in WGSL) and the fragment's coordinate. A point of its own, so the decal plugin doesn't
   * share `albedoBlock`'s restated declaration with another plugin.
   */
  surfaceNormal: "fragment",
  /** Fragment: the first argument of `reflectivityBlock` (a vec4: metallic, roughness, IOR, F0). */
  reflectivity: "fragment",
  /** Fragment: the normal handed to the clear coat block, in place of the geometric normal. */
  clearcoatNormal: "fragment",
  /** Fragment: the metallic workflow's reflectance factors (a vec4: F0 tint, factor in alpha); the code is the value. */
  reflectanceFactors: "fragment",
  /** Fragment: after Babylon computes the primary probe's reflection. */
  probeReflection: "fragment",
  /**
   * Fragment (ADR 0784 §6): statements right after Babylon samples the environment for the clear coat, before the clear
   * coat's reflectance scales it (`pbrBlockClearcoat`, inside `#if defined(REFLECTION)`). Code here may set
   * `environmentClearCoatRadiance` (vec4, rgb the incoming radiance along the clear coat's reflection, before the
   * material's environment intensity, which Babylon multiplies in after). It runs inside Babylon's `clearcoatBlock`
   * function, not `main`: in scope are that function's parameters (`vPositionW`, `geometricNormalW`, `viewDirectionW`,
   * `vLightingIntensity`, the reflection's infos and samplers) and locals (`clearCoatNormalW`, `clearCoatRoughness`,
   * `clearCoatReflectionVector`), and module-scope names: WGSL's `fragmentInputs` and `uniforms` and declared textures,
   * GLSL's `gl_FragCoord` and samplers. Babylon gives no other point for the clear coat's radiance.
   */
  clearcoatRadiance: "fragment",
  /**
   * Fragment, once per light (ADR 0688): statements just after Babylon computes light `{X}`'s `shadow` (1 for a light
   * without a shadow map), before it adds it to its totals and multiplies the light's contribution by it.
   */
  lightShadow: "fragment",
  /**
   * Fragment, once per light (ADR 0783 §1): a preprocessor condition under which light `{X}` adds nothing at all. It is
   * joined with `||` to the `#if` that opens the light's body in Babylon's light loop (`lightFragment`: shadow-only
   * materials and lights excluded from a lightmap take its empty branch), so the whole body compiles out (its colour,
   * shadow, totals and every plugin's per-light code), while the light's uniforms and samplers stay declared and bound
   * (Babylon's lists of them stop at the first light that isn't defined, so turning `LIGHT{X}` off is no way out). The
   * code is `defined(…)` terms joined by `&&` (which binds before the `||`), e.g. `defined(CLUSTLIGHT{X}) && defined(MINE)`.
   */
  lightSkip: "fragment",
  /**
   * Fragment (ADR 0783 §1): statements once every light is summed, before the final lit components read the totals
   * (`aggShadow=aggShadow/numLights;`, the head of `pbrBlockFinalLitComponents`). Code here may add to `diffuseBase`
   * (lighting before albedo) and, inside `#ifdef SPECULARTERM`, `specularBase`. In scope: `normalW`, `viewDirectionW`,
   * `surfaceAlbedo`, `reflectivityOut` and the fragment's coordinate. The many-lights pass's textures go in here.
   */
  lightTotals: "fragment",
  /**
   * Fragment, once per light (ADR 0785 §3.2): statements right after Babylon computes area light `{X}`'s LTC result
   * (`computeAreaPreLightingInfo`, textured or not), inside that light's area-light branch, before its diffuse and
   * specular are taken from it. Code here may replace `preInfo.areaLightDiffuse` (vec3, the identity's form factor) and,
   * inside `#ifdef SPECULARTERM`, `preInfo.areaLightSpecular` (vec3, the GGX LTC's form factor); `preInfo.areaLightFresnel`
   * (LTC2's terms) is the shape's too. It runs for every area light Babylon draws (`RectAreaLight`, one per light slot), so
   * a disc or tube is a branch on a per-light uniform, no define. In scope: `preInfo`, `viewDirectionW`, `normalW`,
   * `roughness`, the position (`vPositionW` in GLSL, `fragmentInputs.vPositionW` in WGSL), the light's `vLightData{X}`
   * (centre in xyz), `vLightWidth{X}`, `vLightHeight{X}` (half-axes in xyz), and the LTC tables `areaLightsLTC1Sampler`,
   * `areaLightsLTC2Sampler` (WGSL: and their `…SamplerSampler`s). `{X}` stands for the light's index.
   */
  areaLighting: "fragment",
  /**
   * Fragment (ADR 0811 §2): the Fresnel of Babylon's area specular (`computeAreaSpecularLighting`'s `fresnel`, a vec3),
   * which the function then multiplies by the light's specular colour (`specularColor`) and the GGX LTC's form factor.
   * The code is a vec3 expression in its place; it may read the function's parameters `info` (`areaLightFresnel`: LTC2's
   * two terms), `specularColor` (the light's), `reflectance0` and `reflectance90` (the material's F0 and F90).
   */
  areaSpecularFresnel: "fragment",
  /**
   * Fragment, geometry configuration only (ADR 0785 §6.6): the alpha the geometry pass writes to its normal target, Babylon's
   * `writeGeometryInfo` (1 where the surface draws, 0 where a depth-prepass transparent is below its cutoff). The code is
   * the float expression in its place; it may read `writeGeometryInfo`. Both of Babylon's normal writes (view and world
   * space) take it. The engine's geometry flags (`geometryFlags.ts`) go here.
   */
  geometryNormalAlpha: "fragment",
  /**
   * Fragment, geometry configuration only (ADR 0780 §1.4): the blue channel of the geometry pass's linear motion vector
   * (Babylon writes 0; its target is RG unless the plan asks for RGBA). The code is the float expression in its place; it
   * may read `writeGeometryInfo`. The material's `reactive` goes here, for the upscaler's composition mask.
   */
  linearVelocityBlue: "fragment",
  /**
   * Fragment: after `finalIrradiance` takes the environment's diffuse irradiance (before energy conservation, albedo and
   * ambient occlusion scale it); code here may set `finalIrradiance` (light probe volumes, ADR 0687). Inside `#ifdef REFLECTION`.
   */
  irradiance: "fragment",
  /**
   * Fragment: the share of the environment's diffuse Babylon's translucency (`SS_TRANSLUCENCY`) keeps on the front,
   * `1.0 - subSurfaceOut.translucencyIntensity` as shipped. The code is the float expression in its place.
   */
  translucencyFront: "fragment",
  /**
   * Fragment: what Babylon's translucency adds to the environment's diffuse, the environment seen through the surface
   * (`subSurfaceOut.refractionIrradiance` as shipped). The code is the vec3 expression in its place.
   */
  translucencyIrradiance: "fragment",
  /**
   * Fragment, once per light (ADR 0691): code that may set `info.diffuse`, the light's diffuse lighting (light colour ×
   * attenuation × the diffuse term × N·L; before albedo, which Babylon applies to the sum, and before `shadow`, which
   * Babylon multiplies in as it adds it). It runs where Babylon adds the light to its totals: in the unrolled loop
   * (lights that aren't clustered or area lights, in Babylon's default branch: not with `CUSTOMUSERLIGHTING` or an
   * excluded light's lightmap) and in the clustered loop. It reads `preInfo` (L, H, NdotL, NdotV, VdotH, attenuation,
   * roughness), `N`, `V`, `lightColor`, `shadow` (1 in the clustered loop: clustered lights cast none), `surfaceAlbedo`
   * and `reflectivityOut`. Babylon's tangent frame isn't in scope in the clustered loop: a plugin passes its own
   * per-pixel values (a strand tangent) in private globals it declares and sets in `main`. `{X}` and `$` aren't allowed.
   */
  directDiffuse: "fragment",
  /**
   * Fragment, once per light (ADR 0691): as `directDiffuse`, for `info.specular` (light colour × attenuation × the
   * specular term × N·L, before `shadow`). Inside `#ifdef SPECULARTERM`.
   */
  directSpecular: "fragment",
  /**
   * Fragment (ADR 0691): where the summed diffuse lighting is final, just before the final colour adds it to the
   * specular. `finalDiffuse` (direct diffuse × albedo × lighting intensity × ambient occlusion), `finalAmbient`,
   * `finalIrradiance` (the environment's diffuse, inside `#ifdef REFLECTION`) and the specular terms
   * (`finalSpecularScaled`, `finalRadianceScaled`, each inside its own define) are in scope; code here may read or set them.
   */
  finalDiffuse: "fragment",
  /**
   * Fragment (ADR 0691): the threshold of Babylon's alpha test (`ALPHATESTVALUE`, a define) where the albedo and alpha
   * blocks compare alpha with it. The code is a float expression; it is read inside those functions, so it may only
   * use globals (a plugin sets a private global in `main` first: hashed alpha).
   */
  alphaTestCutoff: "fragment",
  /**
   * Fragment (ADR 0691 §1): the value of Babylon's parallax occlusion's most steps (`maxSamples`, a float constant;
   * 15 as shipped), the step count at a grazing view (head-on it takes `minSamples`, 4). The code is a float literal.
   */
  parallaxMaxSamples: "fragment",
  /** Fragment (ADR 0691 §1): the bound of Babylon's parallax occlusion loop (`iMaxSamples`, an int constant; 15). The code is an int literal. */
  parallaxIterations: "fragment",
  /** Fragment, WGSL only: reads of the clear coat's (intensity, roughness). */
  clearcoatParams: "fragment",
  /** Fragment, WGSL only: reads of the sheen's (colour, intensity). */
  sheenColor: "fragment",
  /** Fragment, WGSL only: reads of the sheen's roughness. */
  sheenRoughness: "fragment",
  /** Fragment, WGSL only: reads of the sub-surface block's (refraction, translucency, ...) intensities. */
  subSurfaceIntensity: "fragment",
  /** Fragment, WGSL only: reads of the sub-surface block's thickness parameters. */
  thicknessParam: "fragment",
  /** Fragment, WGSL only: reads of the refraction's infos (y holds 1 / IOR). */
  refractionInfos: "fragment",
  /** Fragment, WGSL only: reads of the iridescence's (intensity, IOR, minimum and maximum thickness). */
  iridescenceParams: "fragment",
  /** Fragment, WGSL only: reads of the anisotropy's (direction, strength). */
  anisotropy: "fragment",
} as const satisfies Record<string, PbrStage>;

/** A point's name. */
export type PbrPoint = keyof typeof PBR_POINTS;

/** What a point is given: code, or for the "statement" points code before and after the re-declared statement. */
export type PbrCode = string | { before?: string; after?: string };

type Spelling = { match: string; restate: string };

/** A "perLightCondition" spelling: the condition goes, joined by `||`, between `restate` and `tail`, which restate the match. */
type Conditional = Spelling & { index: number; tail: string };

/** A "lighting" point's spelling: the code goes between `before` and `after`, which restate the match (with its captures). */
type Around = { match: string; before: string; after: string };

type Definition =
  | { kind: "statement"; wgsl: Spelling; glsl: Spelling }
  | { kind: "after"; wgsl: Spelling; glsl: Spelling }
  | { kind: "argument"; wgsl: Spelling; glsl: Spelling }
  | { kind: "value"; wgsl: Spelling & { head: string; tail: string }; glsl: Spelling & { head: string; tail: string } }
  | { kind: "read"; wgsl: string }
  | { kind: "perLight"; wgsl: Spelling & { index: number }; glsl: Spelling & { index: number } }
  | { kind: "perLightAfter"; wgsl: Spelling & { index: number }; glsl: Spelling & { index: number } }
  | { kind: "perLightCondition"; wgsl: Conditional[]; glsl: Conditional[] }
  | { kind: "lighting"; unrolled: Around & { index: number }; clustered: Around }
  | { kind: "replace"; wgsl: Spelling; glsl: Spelling };

/** A point matched by `match` (Babylon's "!" key form) and re-declared as `restate`. */
const statement = (match: string, restate: string): Spelling => ({ match, restate });

/** A uniform read in WGSL: the member of the `uniforms` block, as a whole word. */
const uniformRead = (name: string): Definition => ({ kind: "read", wgsl: `!uniforms\\.${name}\\b` });

const DEFINITIONS: { [P in PbrPoint]: Definition } = {
  worldPosition: {
    kind: "statement",
    wgsl: statement("!var\\s+worldPos\\s*:\\s*vec4f\\s*=\\s*finalWorld\\s*\\*\\s*vec4f\\(\\s*positionUpdated\\s*,\\s*1\\.0\\s*\\)\\s*;", "var worldPos: vec4f = finalWorld * vec4f(positionUpdated, 1.0);"),
    glsl: statement("!vec4\\s+worldPos\\s*=\\s*finalWorld\\s*\\*\\s*vec4\\(\\s*positionUpdated\\s*,\\s*1\\.0\\s*\\)\\s*;", "vec4 worldPos = finalWorld * vec4(positionUpdated, 1.0);"),
  },
  // The `positionUpdated` of each previous-position product (the bone-velocity one, `* previousInfluence *`, is left).
  previousPosition: {
    kind: "replace",
    wgsl: statement("!(vPreviousPosition\\s*=\\s*uniforms\\.previousViewProjection\\s*\\*\\s*finalPreviousWorld\\s*\\*\\s*vec4f\\(\\s*)positionUpdated\\b", "$1"),
    glsl: statement("!(vPreviousPosition\\s*=\\s*previousViewProjection\\s*\\*\\s*finalPreviousWorld\\s*\\*\\s*vec4\\(\\s*)positionUpdated\\b", "$1"),
  },
  albedoBlock: {
    kind: "statement",
    wgsl: statement("!var\\s+albedoOpacityOut\\s*:\\s*albedoOpacityOutParams\\s*;", "var albedoOpacityOut: albedoOpacityOutParams;"),
    glsl: statement("!albedoOpacityOutParams\\s+albedoOpacityOut\\s*;", "albedoOpacityOutParams albedoOpacityOut;"),
  },
  // ADR 0785 §6.5: the two-sided flip of the final normal (`#if defined(TWOSIDEDLIGHTING) && defined(NORMAL)` with its
  // MIRRORED branch: the only one of the three such blocks that has it), restated whole; the code follows it.
  surfaceNormal: {
    kind: "after",
    wgsl: statement("!(#if\\s+defined\\(TWOSIDEDLIGHTING\\)\\s*&&\\s*defined\\(NORMAL\\)\\s*#if\\s+defined\\(MIRRORED\\)\\s*normalW\\s*=[^;]*;\\s*#else\\s*normalW\\s*=[^;]*;\\s*#endif\\s*#endif)", "$1"),
    glsl: statement("!(#if\\s+defined\\(TWOSIDEDLIGHTING\\)\\s*&&\\s*defined\\(NORMAL\\)\\s*#if\\s+defined\\(MIRRORED\\)\\s*normalW\\s*=[^;]*;\\s*#else\\s*normalW\\s*=[^;]*;\\s*#endif\\s*#endif)", "$1"),
  },
  reflectivity: {
    kind: "argument",
    wgsl: statement("!reflectivityBlock\\(\\s*uniforms\\.vReflectivityColor", "reflectivityBlock("),
    glsl: statement("!reflectivityBlock\\(\\s*vReflectivityColor", "reflectivityBlock("),
  },
  clearcoatNormal: {
    kind: "argument",
    wgsl: statement("!clearcoatOut\\s*=\\s*clearcoatBlock\\(\\s*fragmentInputs\\.vPositionW\\s*,\\s*geometricNormalW", "clearcoatOut = clearcoatBlock(fragmentInputs.vPositionW, "),
    glsl: statement("!clearcoatOut\\s*=\\s*clearcoatBlock\\(\\s*vPositionW\\s*,\\s*geometricNormalW", "clearcoatOut = clearcoatBlock(vPositionW, "),
  },
  reflectanceFactors: {
    kind: "value",
    wgsl: { match: "!var\\s+metallicReflectanceFactors\\s*:\\s*vec4f\\s*=\\s*uniforms\\.vMetallicReflectanceFactors\\s*;", restate: "", head: "var metallicReflectanceFactors: vec4f = ", tail: ";" },
    glsl: { match: "!vec4\\s+metallicReflectanceFactors\\s*=\\s*vMetallicReflectanceFactors\\s*;", restate: "", head: "vec4 metallicReflectanceFactors = ", tail: ";" },
  },
  probeReflection: {
    kind: "after",
    wgsl: statement("!#define CUSTOM_REFLECTION\\s*#endif\\s*#endif", "#define CUSTOM_REFLECTION\n#endif\n#endif"),
    glsl: statement("!#define CUSTOM_REFLECTION\\s*#endif\\s*#endif", "#define CUSTOM_REFLECTION\n#endif\n#endif"),
  },
  // ADR 0784 §6: the clear coat's debug copy of its radiance, the statement right after `sampleReflectionTexture` filled
  // it (the call itself is spelled differently in each language, its arguments behind preprocessor lines), restated
  // whole with its `#if` line; the code goes before it.
  clearcoatRadiance: {
    kind: "statement",
    wgsl: statement("!#if\\s+DEBUGMODE\\s*>\\s*0\\s*outParams\\.environmentClearCoatRadiance\\s*=\\s*environmentClearCoatRadiance\\s*;", "#if DEBUGMODE>0\noutParams.environmentClearCoatRadiance=environmentClearCoatRadiance;"),
    glsl: statement("!#if\\s+DEBUGMODE\\s*>\\s*0\\s*outParams\\.environmentClearCoatRadiance\\s*=\\s*environmentClearCoatRadiance\\s*;", "#if DEBUGMODE>0\noutParams.environmentClearCoatRadiance=environmentClearCoatRadiance;"),
  },
  // Each light's `aggShadow` line, through to the next `#ifdef SHADOWCSMDEBUG<index>` (the same light's, a few lines
  // on), which carries the index: the code goes before the line, `{X}` becoming the captured index.
  lightShadow: {
    kind: "perLight",
    wgsl: { match: "!aggShadow\\s*\\+=\\s*shadow\\s*;([\\s\\S]*?#ifdef\\s+SHADOWCSMDEBUG(\\d+))", restate: "aggShadow+=shadow;$1", index: 2 },
    glsl: { match: "!aggShadow\\s*\\+=\\s*shadow\\s*;([\\s\\S]*?#ifdef\\s+SHADOWCSMDEBUG(\\d+))", restate: "aggShadow+=shadow;$1", index: 2 },
  },
  // ADR 0783 §1, 0810: two `#if`s of each light in `lightFragment`, both carrying the light's index, each restated with
  // the code joined by `||`. The first opens the light's body (its `#else` holds the colour, the pre-lighting and the
  // lobes). The second is the `#ifndef SHADOWONLY` of the light's totals (`diffuseBase+=info.diffuse*shadow;` and the
  // other lobes'), which Babylon keeps outside the first: with only the first, a skipped light's totals added the
  // previous light's `info` again. It becomes `#if defined(SHADOWONLY) || …` with an empty branch and the totals in its
  // `#else` (the block has no `#else` of its own), matched through the light's `#elif … LIGHTMAPEXCLUDED{X}`, a few
  // lines on, which carries the index.
  lightSkip: {
    kind: "perLightCondition",
    wgsl: [
      { match: "!#if\\s+defined\\(SHADOWONLY\\)\\s*\\|\\|\\s*defined\\(LIGHTMAP\\)\\s*&&\\s*defined\\(LIGHTMAPEXCLUDED(\\d+)\\)\\s*&&\\s*defined\\(LIGHTMAPNOSPECULAR\\1\\)", restate: "#if defined(SHADOWONLY) || defined(LIGHTMAP) && defined(LIGHTMAPEXCLUDED$1) && defined(LIGHTMAPNOSPECULAR$1)", index: 1, tail: "" },
      { match: "!#ifndef\\s+SHADOWONLY(\\s*#ifdef\\s+CUSTOMUSERLIGHTING\\b[\\s\\S]*?#elif\\s+defined\\(LIGHTMAP\\)\\s*&&\\s*defined\\(LIGHTMAPEXCLUDED(\\d+)\\))", restate: "#if defined(SHADOWONLY)", index: 2, tail: "\n#else$1" },
    ],
    glsl: [
      { match: "!#if\\s+defined\\(SHADOWONLY\\)\\s*\\|\\|\\s*defined\\(LIGHTMAP\\)\\s*&&\\s*defined\\(LIGHTMAPEXCLUDED(\\d+)\\)\\s*&&\\s*defined\\(LIGHTMAPNOSPECULAR\\1\\)", restate: "#if defined(SHADOWONLY) || defined(LIGHTMAP) && defined(LIGHTMAPEXCLUDED$1) && defined(LIGHTMAPNOSPECULAR$1)", index: 1, tail: "" },
      { match: "!#ifndef\\s+SHADOWONLY(\\s*#ifdef\\s+CUSTOMUSERLIGHTING\\b[\\s\\S]*?#elif\\s+defined\\(LIGHTMAP\\)\\s*&&\\s*defined\\(LIGHTMAPEXCLUDED(\\d+)\\))", restate: "#if defined(SHADOWONLY)", index: 2, tail: "\n#else$1" },
    ],
  },
  // ADR 0783 §1: the head of the final lit components, once every light is summed (the same in both languages).
  lightTotals: {
    kind: "statement",
    wgsl: statement("!aggShadow\\s*=\\s*aggShadow\\s*/\\s*numLights\\s*;", "aggShadow=aggShadow/numLights;"),
    glsl: statement("!aggShadow\\s*=\\s*aggShadow\\s*/\\s*numLights\\s*;", "aggShadow=aggShadow/numLights;"),
  },
  // ADR 0785 §3.2: the PBR branch's untextured area call (one per light; its light data carries the index) through the
  // `#endif` closing the textured/untextured choice, so the code runs after either. Babylon's non-PBR branch
  // (`info=computeAreaLighting…`) isn't matched.
  areaLighting: {
    kind: "perLightAfter",
    wgsl: { match: "!(preInfo\\s*=\\s*computeAreaPreLightingInfo\\([^;]*?\\b(?:vLightData|light(?=\\d+\\.vLightData\\b))(\\d+)[^;]*;\\s*#endif)", restate: "$1", index: 2 },
    glsl: { match: "!(preInfo\\s*=\\s*computeAreaPreLightingInfo\\([^;]*?\\b(?:vLightData|light(?=\\d+\\.vLightData\\b))(\\d+)[^;]*;\\s*#endif)", restate: "$1", index: 2 },
  },
  // ADR 0811 §2: the declaration of the Fresnel in Babylon's `computeAreaSpecularLighting` (pbrDirectLightingFunctions),
  // restated whole with its ";" (WGSL: `reflectance0*specularColor*…`; GLSL: `specularColor*…*reflectance0`).
  areaSpecularFresnel: {
    kind: "value",
    wgsl: { match: "!var\\s+fresnel\\s*:\\s*vec3f\\s*=\\s*reflectance0\\s*\\*\\s*specularColor\\s*\\*\\s*info\\.areaLightFresnel\\.x\\s*\\+\\s*\\(\\s*vec3f\\(\\s*1\\.0\\s*\\)\\s*-\\s*specularColor\\s*\\)\\s*\\*\\s*info\\.areaLightFresnel\\.y\\s*\\*\\s*reflectance90\\s*;", restate: "", head: "var fresnel: vec3f=(", tail: ");" },
    glsl: { match: "!vec3\\s+fresnel\\s*=\\s*specularColor\\s*\\*\\s*info\\.areaLightFresnel\\.x\\s*\\*\\s*reflectance0\\s*\\+\\s*\\(\\s*vec3\\(\\s*1\\.0\\s*\\)\\s*-\\s*specularColor\\s*\\)\\s*\\*\\s*info\\.areaLightFresnel\\.y\\s*\\*\\s*reflectance90\\s*;", restate: "", head: "vec3 fresnel=(", tail: ");" },
  },
  // ADR 0785 §6.6: Babylon's geometry-configuration normal writes, the whole statement (the replacement ends with ";", so
  // nothing is left behind it on its own line), the vector captured.
  geometryNormalAlpha: {
    kind: "value",
    wgsl: { match: "!fragData\\[PREPASS_NORMAL_INDEX\\]\\s*=\\s*vec4f\\(([^;\\n]*),\\s*writeGeometryInfo\\s*\\)\\s*;", restate: "", head: "fragData[PREPASS_NORMAL_INDEX]=vec4f($1,", tail: ");" },
    glsl: { match: "!WRITE_GEOMETRY_FRAGMENT_OUTPUT\\(\\s*PREPASS_NORMAL_INDEX\\s*,\\s*vec4\\(([^;\\n]*),\\s*writeGeometryInfo\\s*\\)\\s*\\)\\s*;", restate: "", head: "WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_NORMAL_INDEX,vec4($1,", tail: "));" },
  },
  // ADR 0780 §1.4: the linear motion write, `vec4(velocity, 0.0, writeGeometryInfo)`.
  linearVelocityBlue: {
    kind: "value",
    wgsl: { match: "!fragData\\[PREPASS_VELOCITY_LINEAR_INDEX\\]\\s*=\\s*vec4f\\(\\s*velocity\\s*,\\s*0\\.0\\s*,\\s*writeGeometryInfo\\s*\\)\\s*;", restate: "", head: "fragData[PREPASS_VELOCITY_LINEAR_INDEX]=vec4f(velocity,", tail: ",writeGeometryInfo);" },
    glsl: { match: "!WRITE_GEOMETRY_FRAGMENT_OUTPUT\\(\\s*PREPASS_VELOCITY_LINEAR_INDEX\\s*,\\s*vec4\\(\\s*velocity\\s*,\\s*0\\.0\\s*,\\s*writeGeometryInfo\\s*\\)\\s*\\)\\s*;", restate: "", head: "WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_VELOCITY_LINEAR_INDEX,vec4(velocity,", tail: ",writeGeometryInfo));" },
  },
  irradiance: {
    kind: "after",
    wgsl: statement("!var\\s+finalIrradiance\\s*:\\s*vec3f\\s*=\\s*reflectionOut\\.environmentIrradiance\\s*;", "var finalIrradiance: vec3f = reflectionOut.environmentIrradiance;"),
    glsl: statement("!vec3\\s+finalIrradiance\\s*=\\s*reflectionOut\\.environmentIrradiance\\s*;", "vec3 finalIrradiance = reflectionOut.environmentIrradiance;"),
  },
  // Babylon's translucency in the final lit components (pbrBlockFinalLitComponents), the same in both languages. Each
  // statement is restated whole with its ";": Babylon puts a line break after plugin code, and Babylon's WGSL
  // processing drops a ";" left at the start of the next line.
  translucencyFront: {
    kind: "value",
    wgsl: { match: "!finalIrradiance\\s*\\*=\\s*\\(\\s*1\\.0\\s*-\\s*subSurfaceOut\\.translucencyIntensity\\s*\\)\\s*;", restate: "", head: "finalIrradiance*=(", tail: ");" },
    glsl: { match: "!finalIrradiance\\s*\\*=\\s*\\(\\s*1\\.0\\s*-\\s*subSurfaceOut\\.translucencyIntensity\\s*\\)\\s*;", restate: "", head: "finalIrradiance*=(", tail: ");" },
  },
  translucencyIrradiance: {
    kind: "value",
    wgsl: { match: "!finalIrradiance\\s*\\+=\\s*subSurfaceOut\\.refractionIrradiance\\s*;", restate: "", head: "finalIrradiance+=(", tail: ");" },
    glsl: { match: "!finalIrradiance\\s*\\+=\\s*subSurfaceOut\\.refractionIrradiance\\s*;", restate: "", head: "finalIrradiance+=(", tail: ");" },
  },
  // ADR 0691. Unrolled loop: the diffuse code goes where Babylon's default branch adds the light's diffuse (the
  // `SHADOWCSMDEBUG<index>` line, which carries the index), the specular code just before it adds the specular, a few
  // lines on. Clustered loop: before `result.diffuse += info.diffuse` / `result.specular += info.specular`. Babylon
  // spells these the same in both languages.
  directDiffuse: {
    kind: "lighting",
    unrolled: { match: "!#ifdef\\s+SHADOWCSMDEBUG(\\d+)\\s+diffuseBase\\s*\\+=\\s*info\\.diffuse\\s*\\*\\s*shadowDebug\\1\\s*;", before: "", after: "#ifdef SHADOWCSMDEBUG$1\ndiffuseBase+=info.diffuse*shadowDebug$1;", index: 1 },
    clustered: { match: "!result\\.diffuse\\s*\\+=\\s*info\\.diffuse\\s*;", before: "", after: "result.diffuse+=info.diffuse;" },
  },
  directSpecular: {
    kind: "lighting",
    unrolled: { match: "!(#ifdef\\s+SHADOWCSMDEBUG(\\d+)\\s+diffuseBase\\s*\\+=\\s*info\\.diffuse\\s*\\*\\s*shadowDebug\\2\\s*;[\\s\\S]*?)(specularBase\\s*\\+=\\s*info\\.specular\\s*\\*\\s*shadow\\s*;)", before: "$1", after: "$3", index: 2 },
    clustered: { match: "!result\\.specular\\s*\\+=\\s*info\\.specular\\s*;", before: "", after: "result.specular+=info.specular;" },
  },
  finalDiffuse: {
    kind: "after",
    wgsl: statement("!finalAmbient\\s*\\*=\\s*aoOut\\.ambientOcclusionColor\\s*;\\s*finalDiffuse\\s*\\*=\\s*ambientOcclusionForDirectDiffuse\\s*;", "finalAmbient*=aoOut.ambientOcclusionColor;finalDiffuse*=ambientOcclusionForDirectDiffuse;"),
    glsl: statement("!finalAmbient\\s*\\*=\\s*aoOut\\.ambientOcclusionColor\\s*;\\s*finalDiffuse\\s*\\*=\\s*ambientOcclusionForDirectDiffuse\\s*;", "finalAmbient*=aoOut.ambientOcclusionColor;finalDiffuse*=ambientOcclusionForDirectDiffuse;"),
  },
  // The alpha test's comparisons (`alpha<ALPHATESTVALUE`, `outParams.alpha<ALPHATESTVALUE`); not the geometry
  // output's `finalColor.a>ALPHATESTVALUE`.
  alphaTestCutoff: {
    kind: "replace",
    wgsl: statement("!(\\balpha\\s*<\\s*)ALPHATESTVALUE\\b", "$1"),
    glsl: statement("!(\\balpha\\s*<\\s*)ALPHATESTVALUE\\b", "$1"),
  },
  // ADR 0691 §1: the constants of Babylon's `parallaxOcclusion` (bumpFragmentFunctions), module-scope in WGSL.
  parallaxMaxSamples: {
    kind: "value",
    wgsl: { match: "!const\\s+maxSamples\\s*:\\s*f32\\s*=\\s*[\\d.]+\\s*;", restate: "", head: "const maxSamples: f32 = ", tail: ";" },
    glsl: { match: "!const\\s+float\\s+maxSamples\\s*=\\s*[\\d.]+\\s*;", restate: "", head: "const float maxSamples = ", tail: ";" },
  },
  parallaxIterations: {
    kind: "value",
    wgsl: { match: "!const\\s+iMaxSamples\\s*:\\s*i32\\s*=\\s*\\d+\\s*;", restate: "", head: "const iMaxSamples: i32 = ", tail: ";" },
    glsl: { match: "!const\\s+int\\s+iMaxSamples\\s*=\\s*\\d+\\s*;", restate: "", head: "const int iMaxSamples = ", tail: ";" },
  },
  clearcoatParams: uniformRead("vClearCoatParams"),
  sheenColor: uniformRead("vSheenColor"),
  sheenRoughness: uniformRead("vSheenRoughness"),
  subSurfaceIntensity: uniformRead("vSubSurfaceIntensity"),
  thicknessParam: uniformRead("vThicknessParam"),
  refractionInfos: uniformRead("vRefractionInfos"),
  iridescenceParams: uniformRead("vIridescenceParams"),
  anisotropy: uniformRead("vAnisotropy"),
};

const join = (...parts: (string | undefined)[]): string => parts.filter((p) => p).join("\n");

/**
 * A "lighting" point's code as it goes in each loop, `{X}` standing for the unrolled light's index: in a block that
 * names the light's colour, the normal, the view direction and its shadow alike in both, and in the unrolled loop
 * only for lights Babylon computes there (a clustered light's `info` is its cluster's sum, computed in the clustered
 * loop; an area light's `preInfo` holds no single direction).
 */
const LIGHTING_BLOCKS: Record<PbrLanguage, { unrolled: (code: string) => string; clustered: (code: string) => string }> = {
  wgsl: {
    unrolled: (code) => `#if !defined(CLUSTLIGHT{X}) && !defined(AREALIGHT{X})\n{\nlet N: vec3f = normalW;\nlet V: vec3f = viewDirectionW;\nlet lightColor: vec3f = diffuse{X}.rgb;\n${code}\n}\n#endif`,
    clustered: (code) => `{\nlet shadow: f32 = 1.0;\nlet lightColor: vec3f = light.vLightDiffuse.rgb;\n${code}\n}`,
  },
  glsl: {
    unrolled: (code) => `#if !defined(CLUSTLIGHT{X}) && !defined(AREALIGHT{X})\n{\nvec3 N = normalW;\nvec3 V = viewDirectionW;\nvec3 lightColor = diffuse{X}.rgb;\n${code}\n}\n#endif`,
    clustered: (code) => `{\nfloat shadow = 1.0;\nvec3 lightColor = light.vLightDiffuse.rgb;\n${code}\n}`,
  },
};

/**
 * The entries for Babylon's `getCustomCode` that put `points`' code in the PBR `shader` of `language`:
 * spread them beside Babylon's own `CUSTOM_*` points. A point in the other shader, or one the language
 * has no spelling of, throws: that is a bug in the caller, and a silent miss would draw plain PBR.
 *
 * `layer` (ADR 0691 §4) is for a second plugin on one material at the same "lighting" point. Babylon joins the code of
 * every plugin that gives the same key and replaces each match with it once, so two plugins' replacements, each
 * restating Babylon's statement, would add the light twice. A plugin at layer n > 0 gets keys of its own (the same
 * pattern behind n empty groups); Babylon applies them after the layer below, whose restated statement they match
 * again, so its code runs after the other plugin's, before the same sum. "lighting" and "after" points take a layer: an
 * "after" point restates a declaration (`finalIrradiance`), so two plugins at one layer would declare it twice.
 */
export function pbrInjections(language: PbrLanguage, shader: PbrStage, points: { [P in PbrPoint]?: PbrCode }, options: { layer?: number } = {}): { [key: string]: string } {
  const entries: { [key: string]: string } = {};
  const layer = options.layer ?? 0;
  const layered = (key: string): string => (layer > 0 ? `!${"(?:)".repeat(layer)}${key.slice(1)}` : key);
  for (const name of Object.keys(points) as PbrPoint[]) {
    const code = points[name];
    if (code === undefined) continue;
    if (PBR_POINTS[name] !== shader) throw new Error(`PBR point "${name}" is in the ${PBR_POINTS[name]} shader, not the ${shader} shader`);
    const def = DEFINITIONS[name];
    if (def.kind === "read") {
      if (language !== "wgsl") throw new Error(`PBR point "${name}" has no GLSL spelling`);
      if (typeof code !== "string") throw new Error(`PBR point "${name}" takes plain code`);
      entries[def.wgsl] = code;
      continue;
    }
    if (typeof code !== "string" && def.kind !== "statement") throw new Error(`PBR point "${name}" takes plain code`);
    if (layer > 0 && def.kind !== "lighting" && def.kind !== "after") throw new Error(`PBR point "${name}" takes no layer: only "lighting" and "after" points do`);
    if (def.kind === "lighting") {
      const plain = code as string;
      if (plain.includes("$") || plain.includes("{X}")) throw new Error(`PBR point "${name}" takes no "$" or "{X}" in its code`); // Babylon reads "$n" as a capture
      const blocks = LIGHTING_BLOCKS[language];
      const { unrolled, clustered } = def;
      entries[layered(unrolled.match)] = `${unrolled.before}${blocks.unrolled(plain).replace(/\{X\}/g, `$${unrolled.index}`)}\n${unrolled.after}`;
      entries[layered(clustered.match)] = `${clustered.before}${blocks.clustered(plain)}\n${clustered.after}`;
      continue;
    }
    if (def.kind === "replace") {
      if ((code as string).includes("$")) throw new Error(`PBR point "${name}" takes no "$" in its code`);
      entries[def[language].match] = `${def[language].restate}(${code as string})`;
      continue;
    }
    const { before, after } = typeof code === "string" ? { before: code, after: undefined } : code;
    switch (def.kind) {
      case "statement":
        entries[def[language].match] = join(before, def[language].restate, after);
        break;
      case "after":
        entries[layered(def[language].match)] = join(def[language].restate, before);
        break;
      case "argument":
        entries[def[language].match] = `${def[language].restate}${before ?? ""}`;
        break;
      case "value":
        entries[def[language].match] = `${def[language].head}${before ?? ""}${def[language].tail}`;
        break;
      case "perLight":
        if (before?.includes("$")) throw new Error(`PBR point "${name}" takes no "$" in its code`); // Babylon reads "$n" as a capture
        entries[def[language].match] = join(before?.replace(/\{X\}/g, `$${def[language].index}`), def[language].restate);
        break;
      case "perLightAfter":
        if (before?.includes("$")) throw new Error(`PBR point "${name}" takes no "$" in its code`);
        entries[def[language].match] = join(def[language].restate, before?.replace(/\{X\}/g, `$${def[language].index}`));
        break;
      case "perLightCondition":
        if (!before || before.includes("$") || before.includes("\n")) throw new Error(`PBR point "${name}" takes a one-line condition with no "$"`);
        for (const c of def[language]) entries[c.match] = `${c.restate} || ${before.replace(/\{X\}/g, `$${c.index}`)}${c.tail}`;
        break;
    }
  }
  return entries;
}
