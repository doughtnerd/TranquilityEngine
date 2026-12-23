/**
 * Water surfaces on the Babylon backend (ADR 0072, 0075 stage 6). The counterpart of
 * `WaterRenderer`: one grid mesh and one PBR material per `WaterSurface`, updated each frame from
 * the component and the water clock. A material plugin splices the Gerstner wave sum
 * (`gerstner.ts`'s `GERSTNER_SHADER`) into Babylon's PBR vertex shader and the water colouring into
 * its fragment shader, so lights, shadows, the environment, probe reflections and the frame
 * graph's effects apply as on any material.
 *
 * Where the code goes:
 * - vertex: the wave function at CUSTOM_VERTEX_DEFINITIONS; the displacement and the analytic
 *   normal just before `worldPos` is computed (Babylon then derives `vNormalW` from the normal);
 *   two varyings of its own (`vMycoW`: rest x, rest z, height, Jacobian; `vMycoX`: the grid's
 *   world X axis), since WebGPU allows 16 vertex outputs and PBR with shadows uses most;
 * - fragment: ripple normals after `pbrBlockNormalFinal`, deep/shallow/foam colour at
 *   CUSTOM_FRAGMENT_UPDATE_ALPHA, roughness (rougher under foam) into `reflectivityBlock`.
 *
 * Wakes (ADR 0459, 0663): `wakes.ts` packs the World's `WaterWake`s once a frame, as a simulated
 * height field around the view camera's focus on the water (sized by the active tier's water quality,
 * or the first surface's `interaction`) and as trails for the wakes beyond it; two float textures carry
 * them (`mycoWakeTrail`, `mycoWakeField`) and `WAKE_SHADER` reads them: the slope bends the normal after
 * the ripples, the foam joins the crest foam, its height lightens crests as the waves' own does, and the
 * vertex rises by the field's height.
 *
 * The grid (ADR 0742): blocks of it far from the view camera are drawn with fewer of its vertices (`waterGrid.ts`), by
 * rewriting the mesh's index buffer when the choice changes. Every view draws the same blocks.
 *
 * Shores (ADR 0663 §2): a surface's baked depth map (`depthMap.ts`, `surfaceDepthMap`) is uploaded as a two-channel
 * half-float texture (`mycoDepthMap`: depth, shore distance; filtered, which both backends allow for half floats), with
 * `mycoShoreMap` mapping the rest position to its uv; without a map a 1×1 stand-in of deep water far from shore is bound,
 * so the path is the same. The vertex reads the depth at its rest position (a level-0 read, allowed in vertex shaders on
 * both backends) and shoals the waves with it and the shore distance (`mycoGerstnerShoaled`, ADR 0755: the whole sum capped
 * at breaking, faded over the last `waveMaskDepth` m, its sideways motion kept off the shore; the plain sum in deep
 * water far from shore); the
 * breaking amount rides in `vMycoX.w` (no new varying: WebGPU's 16 outputs are nearly used). The fragment reads the
 * depth, the shore distance and the direction to the sea again per pixel (sharper shore lines than the grid's vertices
 * give) and adds `SHORE_SHADER`'s white water: surf on breaking crests, a swash band up the shore placed by the
 * open-sea wave phase, shore foam out to `shoreFoam` m and, when the tier and the surface have contact foam, foam where
 * the opaque scene depth behind the water is within `contactFoam` m (`mycoSceneDepth`, the frame graph's depth pass:
 * drawn before the camera's render pass, and the water kept out of it while it reads it, `keepOutOfSceneDepth`). An
 * opaque surface is written back into the scene depth right after that pass (`sceneDepthBehind` is the copy made
 * before), so decals, soft particles, ambient occlusion and depth of field still see it; a transparent one stays out.
 * Shallow water blends toward the shallow colour over the last metre; a transparent surface (opacity below 1) also
 * fades out there, an opaque one stays opaque.
 *
 * Run-up (ADR 0765, `swash.ts`): with a map and `swash` above 0, the vertex rises by the run-up level at its rest
 * position (`mycoSwashAt`: the shore site read there, three depth map reads), so the water near shores rises over the
 * beach and drains back with the dominant wave's crests; the grid already spans the land, under the terrain. The
 * fragment works out the same level per pixel: the shallow fade and opacity follow the sheet's thickness, foam rides
 * its leading edge, and the 0663 swash band (which only stood in for a run-up) is left out. The shore foam is then the
 * swash's (ADR 0772, `mycoSwashFoam`): the breaking wave's foam rises with each run-up and decays to lace behind it,
 * its pattern (`mycoSwashGrain`: two scrolling, warped noise samples) carried up and back with the sheet, instead of
 * a band fixed to the still shore line. `mycoRunup` is all zeros without a map.
 *
 * Waves are packed into vec4 uniforms (UBO arrays are avoided, `waveUniforms`): `mycoWave0..7` hold
 * (direction x, direction z, wave number, amplitude) per wave and `mycoPhase0/1` the eight phases
 * (the fifth float of `WAVE_STRIDE`). The wave sum, the ripple noise and the colouring maths are KSL
 * (ADR 0250), compiled to WGSL for WebGPU and GLSL for the WebGL2 fallback; only the injection glue is
 * written per language. (Without the GLSL the fallback drew a flat plane at rest height while ships
 * rode the sampled waves, so troughs hid their hulls.)
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { ToHalfFloat } from "@babylonjs/core/Misc/halfFloat.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { World } from "../../core/World";
import { Graphics } from "../Graphics";
import { fl, shaderSource, type ShaderDialect } from "../shaderSource/shaderSource";
import { GERSTNER_SHADER, GERSTNER_SHOAL_SHADER, PHASE_UNIFORMS, WAVE_UNIFORMS, maxAmplitude, maxCurvature, waveUniforms } from "../water/gerstner";
import { WaterGrid, type WaterGridView } from "../water/waterGrid";
import { DEEP_WATER_DEPTH, FAR_FROM_SHORE, surfaceDepthMap, type WaterDepthMap } from "../water/depthMap";
import { SWASH_SHADER, swashUniform } from "../water/swash";
import { SHORE_SHADER, SHORE_TEXTURES } from "../water/shoreShader";
import { waterTime, type WaterSurface } from "../water/WaterSurface";
import { RIPPLE_SHADER, rippleTime } from "../water/ripples";
import { WAKE_SHADER, WAKE_TEXTURES, wakeNoiseOrigin, wakeTimes } from "../water/wakeShader";
import { MAX_WAKES, TRAIL_TEXELS, updateWakes, type WakeFrame } from "../water/wakes";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { BabylonWakeField, canRunWakeFieldOnGpu } from "./wakeFieldGpu";
import { waterLimits } from "../water/waterQuality";
import { keepOutOfSceneDepth, requestSceneDepth, sceneDepthBehind } from "./sceneDepthRegistry";
import { useEngineLightFalloff, useSpecularAntiAliasing } from "./enginePbr";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import { pbrInjections } from "./pbrInjection";
import { leaveOutOfPlanarViews } from "./planarReceiver";
import { surfaceOf } from "../surfaceRules";
import { stampSurface } from "./queues";
import { drawnHeight } from "./drawnSize";
import { renderSpace } from "../renderOrigin";
import { sceneOrigin } from "./sceneRenderSpace";

/** A reflection probe's map and strength (ADR 0054), or null for the scene's environment only. */
export type BabylonWaterProbe = (x: number, y: number, z: number) => { texture: BaseTexture; intensity: number } | null;

/** The values a water material's plugin binds, refreshed by `sync` each frame. */
interface WaterState {
  /** The wave uniforms (`waveUniforms`). */
  waves: Record<string, number[]>;
  count: number;
  time: number;
  deep: [number, number, number];
  shallow: [number, number, number];
  foam: [number, number, number];
  foamAmount: number;
  normalDetail: number;
  maxHeight: number;
  /** The surface's wave mask depth (ADR 0755, `PackedWaves.maskDepth`). */
  maskDepth: number;
  /** `mycoRunup` (`swash.ts`, ADR 0765): the run-up's height, dominant wave, reach and direction. */
  swash: number[];
  /** `mycoWake` and `mycoWakeArea` (`wakeShader.ts`), and the wake textures bound this frame. */
  wake: [number, number, number, number];
  wakeArea: [number, number, number, number];
  /** `mycoWakeOrigin` (ADR 0786 §3.2): the render origin's x, z wrapped for the wake grain (`wakeNoiseOrigin`). */
  wakeOrigin: number[];
  wakeTrail: BaseTexture | null;
  wakeField: BaseTexture | null;
  /** `mycoShoreMap` and `mycoShoreFoam` (`shoreShader.ts`), and the depth map (or its stand-in) bound this frame. */
  shoreMap: [number, number, number, number];
  shoreFoam: [number, number, number, number];
  depthMap: BaseTexture | null;
  /** What `mycoSceneDepth` binds while the camera drawing has no scene depth (or contact foam is off). */
  sceneStandIn: BaseTexture | null;
}

function createState(): WaterState {
  return { waves: {}, count: 0, time: 0, deep: [0, 0, 0], shallow: [0, 0, 0], foam: [0, 0, 0], foamAmount: 0, normalDetail: 0, maxHeight: 0, maskDepth: 0, swash: [0, 0, 0, 0], wake: [0, 0, 0, 0], wakeArea: [0, 0, 1, 1], wakeOrigin: [0, 0, 0, 0], wakeTrail: null, wakeField: null, shoreMap: [0, 1, 0, 0], shoreFoam: [0, 0, 0, 0], depthMap: null, sceneStandIn: null };
}


/** The plugin's uniform buffer entries (all vec4). */
function waterUniformBuffer(): { name: string; size: number; type: string }[] {
  const names = [...WAVE_UNIFORMS, ...PHASE_UNIFORMS, "mycoWaterA", "mycoWaterB", "mycoDeep", "mycoShallow", "mycoFoam", "mycoWake", "mycoWakeArea", "mycoWakeOrigin", "mycoShoreMap", "mycoShoreFoam", "mycoSceneView", "mycoRunup"];
  return names.map((name) => ({ name, size: 4, type: "vec4" }));
}

/**
 * The water's maths in KSL: the wave sum shoaled over the depth under the vertex (with the water's uniforms) and its
 * breaking amount, the ripples' slope (`RIPPLE_SHADER`, at the wrapped ripple time), the shallow and foam amounts, and
 * the white water near shores and things in the water (`mycoWhiteWater`, from `SHORE_SHADER`).
 */
const WATER_SHADER = shaderSource(
  GERSTNER_SHADER,
  GERSTNER_SHOAL_SHADER,
  SWASH_SHADER,
  WAKE_SHADER,
  RIPPLE_SHADER,
  SHORE_SHADER,
  /* KSL */ `
UNIFORM(KV4, mycoWaterA);
UNIFORM(KV4, mycoWaterB);
FN(KM3, mycoWaves, KF px, KF pz, KV2 site) {
  // site: (depth, shore distance) at the rest position (mycoDepthAt); the mask depth rides in mycoWaterB.y.
  return mycoGerstnerShoaled(px, pz, KI(UNI(mycoWaterA).x + 0.5), site.x, site.y, UNI(mycoWaterB).y);
}
FN(KF, mycoSwashAt, KV2 rest) {
  // The run-up level (ADR 0765) at a rest position: three depth map reads, only while the run-up is on.
  if (UNI(mycoRunup).x <= 0.0) { return 0.0; }
  return mycoSwashLevel(rest, mycoShoreAt(rest));
}
FN(KF, mycoBreaking, KF depth) {
  return mycoWaveBreaking(KI(UNI(mycoWaterA).x + 0.5), depth);
}
FN(KV3, mycoRipples, KV2 rest) {
  return mycoRippleSlope(rest, UNI(mycoWaterA).y, UNI(mycoWaterA).w);
}
FN(KV2, mycoShallowFoam, KV4 w, KF facing, KF r1x) {
  VAR(KF, maxH) = UNI(mycoWaterB).x;
  VAR(KF, crest) = select(0.5, clamp(w.z / max(maxH, 1e-6) * 0.5 + 0.5, 0.0, 1.0), maxH > 0.0);
  VAR(KF, shallow) = clamp(0.55 * crest + 0.45 * (1.0 - facing), 0.0, 1.0);
  // Foam where the surface is compressed (the Jacobian falls toward 0 where crests fold).
  VAR(KF, fold) = 1.0 - w.w + (r1x - 0.5) * 0.15;
  VAR(KF, amount) = clamp(UNI(mycoWaterA).z, 0.0, 1.0);
  VAR(KF, threshold) = 1.0 - amount;
  return KV2(shallow, select(0.0, smoothstep(threshold, threshold + 0.35, fold), amount > 0.0));
}
FN(KF, mycoSwashGrain, KV2 rest, KV2 seaward, KF theta) {
  // The swash foam's grain (0–1, ADR 0772): two samples of the foam noise at different scales and angles, each
  // scrolling on the water clock, read where the foam here was before the sheet carried it (mycoSwashDrift) and
  // warped by a slow noise so the cells don't read as a grid. The foam rides up the beach and back with the water and
  // its pattern keeps changing.
  VAR(KF, time) = UNI(mycoWake).z;
  VAR(KV2, p) = rest - seaward * mycoSwashDrift(theta);
  VAR(KV2, warp) = KV2(mycoWakeNoise(p * 0.23), mycoWakeNoise(p * 0.23 + KV2(37.0, 11.0))) - KV2(0.5);
  VAR(KV2, q) = p + warp * 2.5;
  VAR(KF, a) = mycoWakeGrain(q * 1.1, time);
  VAR(KF, b) = mycoWakeGrain(KV2(q.y * 0.6 - q.x * 0.8, q.x * 0.6 + q.y * 0.8) * 0.75 + KV2(23.0, 61.0), time);
  // The mean of two samples bunches about 0.5: stretch it back out to the single sample's spread.
  return clamp((a + b - 1.0) * 1.4 + 0.5, 0.0, 1.0);
}
FN(KV2, mycoWhiteWaterAt, KV4 w, KF breaking, KV2 slope, KV2 world, KV2 frag, KF viewDepth, KF rayScale) {
  // mycoWhiteWater's (foam, shallow fade) for a pixel. w: vMycoW; breaking: the vertex's breaking amount; slope: the
  // waves' local height gradient; world: render-space xz (the grain adds the wrapped origin); frag: the pixel; viewDepth and rayScale: see mycoSceneGap.
  VAR(KV4, site) = mycoShoreAt(KV2(w.x, w.y));
  VAR(KF, maxH) = UNI(mycoWaterB).x;
  VAR(KF, crest) = select(0.5, clamp(w.z / max(maxH, 1e-6) * 0.5 + 0.5, 0.0, 1.0), maxH > 0.0);
  VAR(KF, phase) = crest;
  VAR(KF, noise) = mycoWakeGrain((world + UNI(mycoWakeOrigin).xy) * 0.9, UNI(mycoWake).z);
  if (UNI(mycoRunup).x > 0.0) {
    // The run-up (ADR 0765): the water is level + depth deep here (the shallow fade follows the sheet), foam rides its
    // leading edge, and the foam band below (which stands in for a run-up) is left out. The shore foam is the swash's
    // own (ADR 0772): the breaking wave's foam, born as the bore and then the sheet's edge pass and decaying behind
    // them, out to shoreFoam m out to sea; the still shore line gets none of its own (a far shore distance), so no
    // band stands still while the water runs up and down. Its pattern is mycoSwashGrain's, carried with the sheet.
    VAR(KV2, rest) = KV2(w.x, w.y);
    VAR(KV2, seaward) = KV2(site.z, site.w);
    VAR(KF, level) = mycoSwashLevel(rest, site);
    VAR(KF, theta) = mycoSwashTheta(rest, site.y, seaward);
    VAR(KV4, wet) = KV4(site.x + level, ${fl(FAR_FROM_SHORE)}, site.z, site.w);
    VAR(KV2, white) = mycoWhiteWater(wet, breaking, dot(slope, seaward), crest, phase, 0.0, mycoSceneGap(frag, viewDepth, rayScale), noise);
    VAR(KF, cover) = max(mycoSwashFoamCover(wet.x, level, theta), mycoSwashFoam(rest, site, theta, UNI(mycoShoreFoam).x));
    VAR(KF, foam) = 0.0;
    if (cover > 0.0) { foam = mycoFoamBreakup(cover, mycoSwashGrain(rest, seaward, theta)); }
    return KV2(max(white.x, foam), white.y);
  }
  if (maxH > 0.0 && site.y < mycoSwashRunup(maxH) * 3.0) {
    // Near the shore the swash band follows the open-sea waves' phase: the shoaled height dies away at the shore line.
    VAR(KM3, sea) = mycoGerstner(w.x, w.y, KI(UNI(mycoWaterA).x + 0.5));
    phase = clamp(sea[0].y / maxH * 0.5 + 0.5, 0.0, 1.0);
  }
  return mycoWhiteWater(site, breaking, dot(slope, KV2(site.z, site.w)), crest, phase, maxH, mycoSceneGap(frag, viewDepth, rayScale), noise);
}
`,
);

/** The water's functions in `dialect` (its uniforms are the plugin's uniform buffer; its wake and shore textures are the plugin's samplers, declared here). */
const waterFunctions = (dialect: ShaderDialect): string => WAKE_TEXTURES.text(dialect) + SHORE_TEXTURES.text(dialect) + WATER_SHADER.text(dialect, { declarations: "omit" });

/**
 * Where the water's code goes in Babylon's PBR shaders, by injection point (the regular-expression
 * ones are `pbrInjection.ts`'s, ADR 0222). WGSL on WebGPU, GLSL on the WebGL2 fallback.
 */
function waterCustomCode(shaderType: string, language: ShaderLanguage = ShaderLanguage.WGSL): { [point: string]: string } {
  if (language === ShaderLanguage.GLSL) return waterCustomCodeGLSL(shaderType);
  if (shaderType === "vertex") {
    return {
      CUSTOM_VERTEX_DEFINITIONS: `${waterFunctions("wgsl")}\nvarying vMycoW: vec4f;\nvarying vMycoX: vec4f;`,
      // Before the world position's computation, so the displacement moves the vertex first.
      ...pbrInjections("wgsl", "vertex", { worldPosition: { before: [
        "let mycoD: vec2f = mycoDepthAt(positionUpdated.xz);",
        "let mycoG: mat3x3f = mycoWaves(positionUpdated.x, positionUpdated.z, mycoD);",
        "let mycoBreak: f32 = mycoBreaking(mycoD.x);",
        "let mycoRest: vec2f = positionUpdated.xz;",
        "#ifdef NORMAL",
        "normalUpdated = normalize(cross(mycoG[2], mycoG[1]));",
        "#endif",
        "positionUpdated = positionUpdated + mycoG[0];",
        "positionUpdated.y = positionUpdated.y + mycoWakeHeight((finalWorld * vec4f(positionUpdated, 1.0)).xz) + mycoSwashAt(mycoRest);",
      ].join("\n"), after: [
        "vertexOutputs.vMycoW = vec4f(mycoRest, mycoG[0].y, mycoG[1].x * mycoG[2].z - mycoG[1].z * mycoG[2].x);",
        "vertexOutputs.vMycoX = vec4f(normalize((finalWorld * vec4f(1.0, 0.0, 0.0, 0.0)).xyz), mycoBreak);",
      ].join("\n") } }),
    };
  }
  return {
    CUSTOM_FRAGMENT_DEFINITIONS: `varying vMycoW: vec4f;\nvarying vMycoX: vec4f;\n${waterFunctions("wgsl")}`,
    // Ripples bend the normal (in world space; the node is level, so its Z axis is X cross up), then
    // the colour and foam are worked out from the bent normal. Before the albedo block, just after
    // the normal is final.
    ...pbrInjections("wgsl", "fragment", {
      albedoBlock: [
        "var mycoFoam: f32 = 0.0;",
        "var mycoShallow: f32 = 0.0;",
        "var mycoShoal: f32 = 0.0;",
        "{",
        // The view-space position (for the scene depth behind the water) and the waves' own normal, before the ripples.
        "  let mycoPv = (scene.view * vec4f(fragmentInputs.vPositionW, 1.0)).xyz;",
        "  let mycoVd = abs(mycoPv.z);",
        "  let mycoRay = select(length(mycoPv) / max(mycoVd, 1e-4), 1.0, scene.projection[3][3] > 0.5);",
        "  let mycoN0 = normalW;",
        "  let ripples = mycoRipples(fragmentInputs.vMycoW.xy);",
        "  let axisX = normalize(fragmentInputs.vMycoX.xyz);",
        "  let axisZ = normalize(cross(axisX, vec3f(0.0, 1.0, 0.0)));",
        "  normalW = normalize(normalW - axisX * ripples.x - axisZ * ripples.y);",
        "  let wake = mycoWakeAt(fragmentInputs.vPositionW.xz);",
        "  normalW = normalize(normalW - vec3f(wake.x, 0.0, wake.y));",
        "  let view = normalize(scene.vEyePosition.xyz - fragmentInputs.vPositionW);",
        "  let amounts = mycoShallowFoam(fragmentInputs.vMycoW, clamp(dot(normalW, view), 0.0, 1.0), ripples.z);",
        "  let mycoSlope = vec2f(-dot(mycoN0, axisX), -dot(mycoN0, axisZ)) / max(mycoN0.y, 0.05);",
        "  let white = mycoWhiteWaterAt(fragmentInputs.vMycoW, fragmentInputs.vMycoX.w, mycoSlope, fragmentInputs.vPositionW.xz, fragmentInputs.position.xy, mycoVd, mycoRay);",
        "  mycoShoal = white.y;",
        "  mycoShallow = max(clamp(amounts.x + wake.w * 2.5, 0.0, 1.0), mycoShoal);",
        "  mycoFoam = max(max(amounts.y, wake.z), white.x);",
        "}",
      ].join("\n"),
      // vReflectivityColor holds metallic, roughness, IOR and F0 in the metallic workflow.
      reflectivity: "vec4f(0.0, mix(uniforms.vReflectivityColor.y, 0.9, mycoFoam), uniforms.vReflectivityColor.zw)",
    }),
    // A transparent surface fades out over the last metre of depth (foam stays); mycoShoreFoam.z is 0 on an opaque one.
    CUSTOM_FRAGMENT_UPDATE_ALPHA: "surfaceAlbedo = mix(mix(uniforms.mycoDeep.rgb, uniforms.mycoShallow.rgb, mycoShallow), uniforms.mycoFoam.rgb, mycoFoam);\nalpha = alpha * mix(1.0, max(1.0 - mycoShoal, mycoFoam), uniforms.mycoShoreFoam.z);",
  };
}

/** `waterCustomCode` for Babylon's GLSL PBR shaders (WebGL2): the same steps, in GLSL. */
function waterCustomCodeGLSL(shaderType: string): { [point: string]: string } {
  if (shaderType === "vertex") {
    return {
      CUSTOM_VERTEX_DEFINITIONS: `${waterFunctions("glsl")}\nvarying vec4 vMycoW;\nvarying vec4 vMycoX;`,
      ...pbrInjections("glsl", "vertex", { worldPosition: { before: [
        "vec2 mycoD = mycoDepthAt(positionUpdated.xz);",
        "mat3 mycoG = mycoWaves(positionUpdated.x, positionUpdated.z, mycoD);",
        "float mycoBreak = mycoBreaking(mycoD.x);",
        "vec2 mycoRest = positionUpdated.xz;",
        "#ifdef NORMAL",
        "normalUpdated = normalize(cross(mycoG[2], mycoG[1]));",
        "#endif",
        "positionUpdated = positionUpdated + mycoG[0];",
        "positionUpdated.y = positionUpdated.y + mycoWakeHeight((finalWorld * vec4(positionUpdated, 1.0)).xz) + mycoSwashAt(mycoRest);",
      ].join("\n"), after: [
        "vMycoW = vec4(mycoRest, mycoG[0].y, mycoG[1].x * mycoG[2].z - mycoG[1].z * mycoG[2].x);",
        "vMycoX = vec4(normalize((finalWorld * vec4(1.0, 0.0, 0.0, 0.0)).xyz), mycoBreak);",
      ].join("\n") } }),
    };
  }
  return {
    CUSTOM_FRAGMENT_DEFINITIONS: `varying vec4 vMycoW;\nvarying vec4 vMycoX;\n${waterFunctions("glsl")}`,
    ...pbrInjections("glsl", "fragment", {
      albedoBlock: [
        "float mycoFoamK = 0.0;",
        "float mycoShallowK = 0.0;",
        "float mycoShoalK = 0.0;",
        "{",
        // Before the local `view` below, which hides the view matrix's name.
        "  vec3 mycoPv = (view * vec4(vPositionW, 1.0)).xyz;",
        "  float mycoVd = abs(mycoPv.z);",
        "  float mycoRay = projection[3][3] > 0.5 ? 1.0 : length(mycoPv) / max(mycoVd, 1e-4);",
        "  vec3 mycoN0 = normalW;",
        "  vec3 ripples = mycoRipples(vMycoW.xy);",
        "  vec3 axisX = normalize(vMycoX.xyz);",
        "  vec3 axisZ = normalize(cross(axisX, vec3(0.0, 1.0, 0.0)));",
        "  normalW = normalize(normalW - axisX * ripples.x - axisZ * ripples.y);",
        "  vec4 wake = mycoWakeAt(vPositionW.xz);",
        "  normalW = normalize(normalW - vec3(wake.x, 0.0, wake.y));",
        "  vec3 view = normalize(vEyePosition.xyz - vPositionW);",
        "  vec2 amounts = mycoShallowFoam(vMycoW, clamp(dot(normalW, view), 0.0, 1.0), ripples.z);",
        "  vec2 mycoSlope = vec2(-dot(mycoN0, axisX), -dot(mycoN0, axisZ)) / max(mycoN0.y, 0.05);",
        "  vec2 white = mycoWhiteWaterAt(vMycoW, vMycoX.w, mycoSlope, vPositionW.xz, gl_FragCoord.xy, mycoVd, mycoRay);",
        "  mycoShoalK = white.y;",
        "  mycoShallowK = max(clamp(amounts.x + wake.w * 2.5, 0.0, 1.0), mycoShoalK);",
        "  mycoFoamK = max(max(amounts.y, wake.z), white.x);",
        "}",
      ].join("\n"),
      reflectivity: "vec4(0.0, mix(vReflectivityColor.y, 0.9, mycoFoamK), vReflectivityColor.zw)",
    }),
    CUSTOM_FRAGMENT_UPDATE_ALPHA: "surfaceAlbedo = mix(mix(mycoDeep.rgb, mycoShallow.rgb, mycoShallowK), mycoFoam.rgb, mycoFoamK);\nalpha *= mix(1.0, max(1.0 - mycoShoalK, mycoFoamK), mycoShoreFoam.z);",
  };
}

/** The material plugin carrying the water shader. */
class MycoWaterPlugin extends MycoMaterialPlugin {
  constructor(
    material: PBRMaterial,
    private readonly state: WaterState,
  ) {
    super(material, "MycoWater", 200, { MYCO_WATER: true });
    this.register();
  }

  override getClassName(): string {
    return "MycoWaterPlugin";
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[] } {
    return { ubo: waterUniformBuffer() };
  }

  override getSamplers(samplers: string[]): void {
    samplers.push("mycoWakeTrail", "mycoWakeField", "mycoDepthMap", "mycoSceneDepth");
  }

  override bindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh): void {
    const s = this.state;
    for (const name of [...WAVE_UNIFORMS, ...PHASE_UNIFORMS]) {
      const v = s.waves[name] ?? [0, 0, 0, 0];
      ubo.updateFloat4(name, v[0], v[1], v[2], v[3]);
    }
    ubo.updateFloat4("mycoWaterA", s.count, s.time, s.foamAmount, s.normalDetail);
    ubo.updateFloat4("mycoWaterB", s.maxHeight, s.maskDepth, 0, 0);
    ubo.updateFloat4("mycoRunup", s.swash[0], s.swash[1], s.swash[2], s.swash[3]);
    ubo.updateFloat4("mycoDeep", s.deep[0], s.deep[1], s.deep[2], 1);
    ubo.updateFloat4("mycoShallow", s.shallow[0], s.shallow[1], s.shallow[2], 1);
    ubo.updateFloat4("mycoFoam", s.foam[0], s.foam[1], s.foam[2], 1);
    ubo.updateFloat4("mycoWake", s.wake[0], s.wake[1], s.wake[2], s.wake[3]);
    ubo.updateFloat4("mycoWakeArea", s.wakeArea[0], s.wakeArea[1], s.wakeArea[2], s.wakeArea[3]);
    ubo.updateFloat4("mycoWakeOrigin", s.wakeOrigin[0]!, s.wakeOrigin[1]!, 0, 0);
    if (s.wakeTrail) ubo.setTexture("mycoWakeTrail", s.wakeTrail);
    if (s.wakeField) ubo.setTexture("mycoWakeField", s.wakeField);
    ubo.updateFloat4("mycoShoreMap", s.shoreMap[0], s.shoreMap[1], s.shoreMap[2], s.shoreMap[3]);
    ubo.updateFloat4("mycoShoreFoam", s.shoreFoam[0], s.shoreFoam[1], s.shoreFoam[2], s.shoreFoam[3]);
    if (s.depthMap) ubo.setTexture("mycoDepthMap", s.depthMap);
    // Contact foam: the depth the camera drawing now drew before its render pass (ADR 0109) without the water (ADR 0663:
    // before an opaque surface is written back into it), else nothing behind.
    const camera = s.shoreFoam[1] > 0 ? scene.activeCamera : null;
    const depth = camera ? sceneDepthBehind(scene, camera as TargetCamera) : null;
    if (depth) {
      ubo.updateFloat4("mycoSceneView", depth.width, depth.height, 1, 0);
      ubo.setTexture("mycoSceneDepth", depth.texture);
    } else {
      ubo.updateFloat4("mycoSceneView", 1, 1, 0, 0);
      if (s.sceneStandIn) ubo.setTexture("mycoSceneDepth", s.sceneStandIn);
    }
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    return shaderLanguage === ShaderLanguage.WGSL || shaderLanguage === ShaderLanguage.GLSL ? waterCustomCode(shaderType, shaderLanguage) : null;
  }
}

/** Curvature (1 / m) allowed for what the waves don't have: wakes and splashes near the view. */
const WAKE_CURVATURE = 0.05;

interface WaterEntry {
  mesh: Mesh;
  /** Which of the mesh's triangles are drawn (ADR 0742). */
  grid: WaterGrid;
  material: PBRMaterial;
  state: WaterState;
  /** The size and vertex count the geometry was built for. */
  built: { size: number; resolution: number };
  probe: BaseTexture | null;
  /** The depth map uploaded (ADR 0663 §2): the map object it came from, and its texture. */
  shore: { map: WaterDepthMap | null; texture: RawTexture | null };
}

/** The vertices per side a surface is drawn with on the active tier ("low" shader level: half). */
function babylonWaterResolution(resolution: number, shaderLevel: string): number {
  const r = Number.isFinite(resolution) ? resolution : 128;
  const scaled = shaderLevel === "low" ? r * 0.5 : r;
  return Math.max(2, Math.min(1024, Math.round(scaled)));
}

/** The side a surface is drawn with: its `size` (at least 1 mm); a size that isn't a number draws as a new surface's (100). */
function babylonWaterSize(size: number): number {
  return Number.isFinite(size) ? Math.max(Math.abs(size), 1e-3) : 100;
}

/** A depth map that can be drawn: a square grid with both channels filled. */
function usableDepthMap(map: WaterDepthMap | null): WaterDepthMap | null {
  if (!map) return null;
  const n = map.resolution;
  return Number.isInteger(n) && n > 0 && map.size > 0 && Number.isFinite(map.size) && map.depth?.length >= n * n && map.shore?.length >= n * n ? map : null;
}

/** A depth map's (depth, shore distance) texels as half floats, interleaved, in the map's grid order (row j is v). */
function depthMapTexels(map: WaterDepthMap): Uint16Array {
  const n = map.resolution * map.resolution;
  const out = new Uint16Array(n * 2);
  for (let k = 0; k < n; k++) {
    out[k * 2] = ToHalfFloat(map.depth[k]);
    out[k * 2 + 1] = ToHalfFloat(map.shore[k]);
  }
  return out;
}

/** A flat grid of `size`, `resolution` vertices per side, in the XZ plane facing +Y (wound as Babylon's left-handed default: right-hand-rule normal -Y). */
function waterGridData(size: number, resolution: number): VertexData {
  const n = resolution;
  const positions = new Float32Array(n * n * 3);
  const normals = new Float32Array(n * n * 3);
  const uvs = new Float32Array(n * n * 2);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const v = j * n + i;
      positions[v * 3] = (i / (n - 1) - 0.5) * size;
      positions[v * 3 + 2] = (j / (n - 1) - 0.5) * size;
      normals[v * 3 + 1] = 1;
      uvs[v * 2] = i / (n - 1);
      uvs[v * 2 + 1] = j / (n - 1);
    }
  }
  const indices = new Uint32Array((n - 1) * (n - 1) * 6);
  let k = 0;
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i, b = (j + 1) * n + i, c = (j + 1) * n + i + 1, d = j * n + i + 1;
      indices[k++] = a; indices[k++] = d; indices[k++] = b;
      indices[k++] = b; indices[k++] = d; indices[k++] = c;
    }
  }
  const data = new VertexData();
  data.positions = positions;
  data.normals = normals;
  data.uvs = uvs;
  data.indices = indices;
  return data;
}

const IDENTITY = Matrix.Identity();

export class BabylonWater {
  private readonly entries = new Map<WaterSurface, WaterEntry>();
  /** The wake textures (ADR 0459): a 1×1 stand-in bound while a mode's texture isn't in use, and the uploaded version. */
  private wakeBlank: RawTexture | null = null;
  private wakeTrail: RawTexture | null = null;
  private wakeField: RawTexture | null = null;
  private wakeFieldResolution = 0;
  /** The CPU field's texels as half floats, for the upload; and the field's 1×1 stand-in (half float, filtered like the field). */
  private wakeFieldHalf: Uint16Array | null = null;
  private fieldBlank: RawTexture | null = null;
  private wakeVersion = -1;
  /** ADR 0665: the field on the GPU where the engine can render to float targets, and whether it has run (so its texture holds the field). */
  private readonly gpuWakes: boolean;
  private gpuField: BabylonWakeField | null = null;
  private gpuFieldRan = false;
  /** ADR 0663 §2: the depth map's 1×1 stand-in (deep water, far from shore) and the scene depth's (nothing behind). */
  private depthBlank: RawTexture | null = null;
  private sceneBlank: RawTexture | null = null;
  /** While a drawn surface has contact foam, every camera keeps a depth pass (ADR 0109); this releases it. */
  private releaseDepth: (() => void) | null = null;

  constructor(
    private readonly scene: Scene,
    private readonly probeAt: BabylonWaterProbe = () => null,
    /** ADR 0665: a texture asset (a `WaterWake`'s footprint), linear, or null while it loads. */
    private readonly textureAt: (reference: string) => Texture | null = () => null,
  ) {
    this.gpuWakes = canRunWakeFieldOnGpu(scene.getEngine());
  }

  /**
   * Bring every surface's mesh up to date for this frame. `camera` is the view's: its focus on the
   * water picks which wakes are drawn and where the wake height field is centred.
   */
  sync(world: World, surfaces: readonly WaterSurface[], camera: TargetCamera | null = null): void {
    const seen = new Set<WaterSurface>();
    const time = waterTime(world);
    const level = Graphics.tier.shaderLevel;
    const first = surfaces.find((w) => w.isActiveAndEnabled);
    const wakes = first ? this.syncWakes(world, first, camera) : null;
    let contact = false;
    for (const w of surfaces) {
      seen.add(w);
      const entry = this.entry(w);
      const resolution = babylonWaterResolution(w.resolution, level);
      const size = babylonWaterSize(w.size);
      if (entry.built.size !== size || entry.built.resolution !== resolution) {
        entry.mesh.dispose(false, false);
        entry.mesh = this.makeMesh(entry.material, size, resolution);
        entry.grid = new WaterGrid(resolution, size);
        entry.built = { size, resolution };
      }
      const mesh = entry.mesh;
      const visible = w.isActiveAndEnabled;
      mesh.setEnabled(visible);
      if (!visible) continue;
      const e = w.node.entity;
      mesh.freezeWorldMatrix(w.node.transform ? Matrix.FromArray(renderSpace(world).matrix(world, e) as unknown as number[], e * 16) : IDENTITY);
      this.applyState(w, entry, time);
      this.chooseGrid(entry, maxCurvature(w._pack(time)), camera);
      this.applyWakes(entry, wakes, time);
      this.applyMaterial(w, entry);
      if (this.applyShore(w, entry)) contact = true;
    }
    for (const w of [...this.entries.keys()]) if (!seen.has(w)) this.release(w);
    this.keepSceneDepth(contact);
  }

  /**
   * The surface's shore uniforms and textures (ADR 0663 §2): its depth map, uploaded when the map object changes (else
   * the stand-in), its shore foam, contact foam (on when the tier's water quality for its `interaction` has it and its
   * `contactFoam` is above 0; the water is then kept out of the scene depth it reads, and written back into it after
   * the depth pass when opaque, ADR 0663) and the opacity fade (transparent surfaces only). Returns whether it draws
   * contact foam.
   */
  private applyShore(w: WaterSurface, entry: WaterEntry): boolean {
    const s = entry.state;
    const shore = entry.shore;
    const map = usableDepthMap(surfaceDepthMap(w));
    if (map !== shore.map) {
      shore.map = map;
      if (!map) {
        shore.texture?.dispose();
        shore.texture = null;
      } else {
        const n = map.resolution;
        const texels = depthMapTexels(map);
        if (shore.texture && shore.texture.getSize().width === n) shore.texture.update(texels);
        else {
          shore.texture?.dispose();
          shore.texture = this.depthTexture(texels, n);
        }
      }
    }
    this.depthBlank ??= this.depthTexture(new Uint16Array([ToHalfFloat(DEEP_WATER_DEPTH), ToHalfFloat(FAR_FROM_SHORE)]), 1);
    this.sceneBlank ??= RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, this.scene, false);
    s.depthMap = shore.texture ?? this.depthBlank;
    s.sceneStandIn = this.sceneBlank;
    s.shoreMap = map ? [1 / map.size, 1 / map.resolution, 0, 0] : [0, 1, 0, 0];
    const contact = waterLimits(w.interaction, Graphics.tier.water)?.contactFoam ? Math.max(0, numberOr(w.contactFoam, 0.4)) : 0;
    const opaque = clamp01(w.opacity, 1) >= 1;
    s.shoreFoam = [Math.max(0, numberOr(w.shoreFoam, 1.5)), contact, opaque ? 0 : 1, 0];
    keepOutOfSceneDepth(entry.mesh, contact > 0, opaque);
    return contact > 0;
  }

  /** A depth map texture: two half-float channels, filtered (both backends filter half floats), clamped at the edges. */
  private depthTexture(texels: Uint16Array, n: number): RawTexture {
    const t = new RawTexture(texels, n, n, Constants.TEXTUREFORMAT_RG, this.scene, false, false, Constants.TEXTURE_BILINEAR_SAMPLINGMODE, Constants.TEXTURETYPE_HALF_FLOAT);
    t.wrapU = t.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
    return t;
  }

  /** Ask for the scene depth while any drawn surface has contact foam, and let it go when none does. */
  private keepSceneDepth(on: boolean): void {
    // Contact foam reads only the depth behind the water: alone, it doesn't need the water written back (ADR 0663).
    if (on && !this.releaseDepth) this.releaseDepth = requestSceneDepth(this.scene, this, { behindOnly: true });
    else if (!on && this.releaseDepth) {
      this.releaseDepth();
      this.releaseDepth = null;
    }
  }

  /**
   * The World's wakes for this frame (ADR 0459, 0663), at the limits the first surface's `interaction` and `farWakes`
   * give on the active tier (every surface draws them that way), uploaded to the wake textures when they changed.
   */
  private syncWakes(world: World, surface: WaterSurface, camera: TargetCamera | null): WakeFrame {
    const limits = waterLimits(surface.interaction, Graphics.tier.water, surface.farWakes !== false);
    // The trails are packed in render space (ADR 0786 §3.2); the field stays in world space, placed by `applyWakes`.
    const o = sceneOrigin(this.scene);
    const frame = updateWakes(world, limits, this.focus(camera, surface), this.gpuWakes, o.x, o.z);
    if (frame.version === this.wakeVersion) return frame;
    this.wakeVersion = frame.version;
    if (frame.gpu) {
      if (this.gpuField?.resolution !== frame.gpu.resolution) {
        this.gpuField?.dispose();
        this.gpuField = new BabylonWakeField(this.scene, frame.gpu.resolution, this.textureAt);
        this.gpuFieldRan = false;
      }
      if (this.gpuField.run(frame.gpu)) this.gpuFieldRan = true;
    }
    if (frame.trailCount > 0) {
      this.wakeTrail ??= RawTexture.CreateRGBATexture(new Float32Array(TRAIL_TEXELS * MAX_WAKES * 4), TRAIL_TEXELS, MAX_WAKES, this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
      this.wakeTrail.update(frame.trail);
    }
    if (frame.field) {
      const n = frame.fieldResolution;
      if (this.wakeFieldResolution !== n) {
        this.wakeField?.dispose();
        // Half float and filtered, as the GPU field's packed target: the shader reads it once, bilinear (ADR 0665).
        this.wakeField = new RawTexture(new Uint16Array(n * n * 4), n, n, Constants.TEXTUREFORMAT_RGBA, this.scene, false, false, Constants.TEXTURE_BILINEAR_SAMPLINGMODE, Constants.TEXTURETYPE_HALF_FLOAT);
        this.wakeFieldHalf = new Uint16Array(n * n * 4);
        this.wakeFieldResolution = n;
      }
      const half = this.wakeFieldHalf!, field = frame.field;
      for (let k = 0; k < field.length; k++) half[k] = ToHalfFloat(field[k]!);
      this.wakeField!.update(half);
    }
    return frame;
  }

  /** Where the camera looks on the water (its view ray meeting the surface's plane), else straight below it, world XZ; null without a camera. */
  private focus(camera: TargetCamera | null, surface: WaterSurface): { x: number; z: number } | null {
    if (!camera) return null;
    // World space, as the wake field is laid out: the camera is render space (ADR 0786 §3.2).
    const o = sceneOrigin(this.scene);
    const r = camera.globalPosition, px = r.x + o.x, py = r.y + o.y, pz = r.z + o.z;
    const d = camera.getDirection(Vector3.Forward(this.scene.useRightHandedSystem));
    const y = surface.node.transform?.worldPosition.y ?? 0;
    const t = d.y < -0.05 ? (y - py) / d.y : -1;
    return t > 0 && t < 500 ? { x: px + d.x * t, z: pz + d.z * t } : { x: px, z: pz };
  }

  private applyWakes(entry: WaterEntry, frame: WakeFrame | null, time: number): void {
    const s = entry.state;
    const gpu = !!frame?.gpu && this.gpuFieldRan;
    const field = gpu || (!!frame?.field && !!this.wakeField);
    const trails = field && this.wakeTrail ? frame!.trailCount : 0;
    s.wake = [field ? 1 : 0, trails, ...wakeTimes(time)];
    // ADR 0786 §3.2: the field is laid out in world XZ, the surface's pixels are render space.
    const o = sceneOrigin(this.scene);
    s.wakeArea = frame && field ? [frame.fieldOrigin[0] - o.x, frame.fieldOrigin[1] - o.z, frame.fieldSize, frame.fieldResolution] : [0, 0, 1, 1];
    wakeNoiseOrigin(o.x, o.z, s.wakeOrigin);
    this.wakeBlank ??= RawTexture.CreateRGBATexture(new Float32Array(4), 1, 1, this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
    s.wakeTrail = trails > 0 ? this.wakeTrail : this.wakeBlank;
    this.fieldBlank ??= new RawTexture(new Uint16Array(4), 1, 1, Constants.TEXTUREFORMAT_RGBA, this.scene, false, false, Constants.TEXTURE_BILINEAR_SAMPLINGMODE, Constants.TEXTURETYPE_HALF_FLOAT);
    s.wakeField = gpu ? this.gpuField!.packed : field ? this.wakeField : this.fieldBlank;
  }

  private entry(w: WaterSurface): WaterEntry {
    let entry = this.entries.get(w);
    if (!entry) {
      const state = createState();
      const material = new PBRMaterial("myco-water", this.scene);
          material.maxSimultaneousLights = 8;
      useEngineLightFalloff(material);
      useSpecularAntiAliasing(material);
      material.albedoColor.set(1, 1, 1);
      material.metallic = 0;
      material.roughness = 0.08;
      new MycoWaterPlugin(material, state);
      entry = { mesh: this.makeMesh(material, 1, 2), grid: new WaterGrid(2, 1), material, state, built: { size: -1, resolution: -1 }, probe: null, shore: { map: null, texture: null } };
      this.entries.set(w, entry);
    }
    return entry;
  }

  private makeMesh(material: PBRMaterial, size: number, resolution: number): Mesh {
    const mesh = new Mesh("myco-water", this.scene);
    waterGridData(size, resolution).applyToMesh(mesh, true); // updatable: `chooseGrid`
    mesh.material = material;
    // Displaced vertices leave the flat grid's bounds; the grid is usually on screen anyway.
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.receiveShadows = true;
    mesh.isPickable = false;
    // ADR 0785 §1.3: water takes a planar probe that covers it like any receiver (its ripples bend the read), but its
    // own waves never draw in the mirrored views, where their crests would reflect into the surface.
    leaveOutOfPlanarViews(mesh);
    return mesh;
  }

  /** Draw each block of the grid as coarsely as `camera` can't tell (ADR 0742); without one, all of it. */
  private chooseGrid(entry: WaterEntry, curvature: number, camera: TargetCamera | null): void {
    const { mesh, grid } = entry;
    let view: WaterGridView | null = null;
    if (camera) {
      const world = mesh.getWorldMatrix();
      const eye = Vector3.TransformCoordinates(camera.globalPosition, world.clone().invert());
      const engine = this.scene.getEngine();
      // ADR 0821 gap 35: the pixels the view draws this frame, not the canvas's.
      const pixels = drawnHeight(camera, engine.getRenderHeight() * camera.viewport.height);
      const orthographic = camera.mode === Camera.ORTHOGRAPHIC_CAMERA;
      const scale = Math.hypot(world.m[4], world.m[5], world.m[6]); // the local up axis: what the waves' height is drawn at
      view = {
        x: eye.x,
        y: eye.y,
        z: eye.z,
        // An error and its distance scale together in perspective.
        pixelsPerUnit: orthographic ? (pixels / Math.max(Math.abs((camera.orthoTop ?? 1) - (camera.orthoBottom ?? -1)), 1e-6)) * scale : pixels / (2 * Math.tan(camera.fov / 2)),
        orthographic,
      };
    }
    if (!grid.select(view, curvature + WAKE_CURVATURE)) return;
    const geometry = mesh.geometry!, buffer = geometry.getIndexBuffer();
    if (!buffer) return;
    // The mesh's own array has room for every triangle; its buffer keeps its size, and the submesh draws the part written.
    const indices = mesh.getIndices() as Uint32Array;
    const count = grid.write(indices);
    this.scene.getEngine().updateDynamicIndexBuffer(buffer, indices.subarray(0, count));
    const drawn = mesh.subMeshes[0]!;
    drawn.indexCount = count;
    if (!drawn.getBoundingInfo()) drawn.setBoundingInfo(mesh.getBoundingInfo()); // a part of a mesh is asked for its own
  }

  private applyState(w: WaterSurface, entry: WaterEntry, time: number): void {
    const packed = w._pack(time);
    const s = entry.state;
    waveUniforms(packed, s.waves);
    s.count = packed.count;
    s.time = rippleTime(time);
    s.deep = linearRgb(w.deepColor);
    s.shallow = linearRgb(w.shallowColor);
    s.foam = linearRgb(w.foamColor);
    s.foamAmount = clamp01(w.foamAmount, 0.5);
    s.normalDetail = Math.max(0, numberOr(w.normalDetail, 0.5));
    s.maxHeight = maxAmplitude(packed);
    s.maskDepth = packed.maskDepth;
    // The run-up needs the shore map: without one every point is far from shore, so it is left off (no extra reads).
    if (usableDepthMap(surfaceDepthMap(w))) swashUniform(packed, w.swash, w.waveScale, s.swash);
    else s.swash.fill(0);
  }

  private applyMaterial(w: WaterSurface, entry: WaterEntry): void {
    const m = entry.material;
    m.roughness = clamp01(w.roughness, 0.08);
    // three's `reflectivity` is a remap of the index of refraction.
    const r = clamp01(w.reflectivity, 0.5);
    m.indexOfRefraction = (1 + 0.4 * r) / (1 - 0.4 * r);
    const opacity = clamp01(w.opacity, 1);
    m.alpha = opacity;
    const mode = opacity < 1 ? PBRMaterial.PBRMATERIAL_ALPHABLEND : PBRMaterial.PBRMATERIAL_OPAQUE;
    if (m.transparencyMode !== mode) m.transparencyMode = mode;
    stampSurface(m, surfaceOf(opacity < 1 ? "transparent" : "opaque")); // ADR 0779 §3 (shared surfaces: no allocation)
    // A reflection probe whose box holds the surface's centre (ADR 0054).
    const p = entry.mesh.getAbsolutePosition();
    const probe = this.probeAt(p.x, p.y, p.z);
    const tex = probe?.texture ?? null;
    if (entry.probe !== tex) {
      m.reflectionTexture = tex;
      entry.probe = tex;
    }
    m.environmentIntensity = probe ? probe.intensity : 1;
  }

  /** The surfaces drawn now (enabled) and their meshes (ADR 0276). */
  *drawn(): Iterable<{ surface: WaterSurface; mesh: Mesh }> {
    for (const [surface, e] of this.entries) if (e.mesh.isEnabled()) yield { surface, mesh: e.mesh };
  }

  /** The drawn surfaces (diagnostics). */
  state(): { surfaces: number } {
    return { surfaces: this.entries.size };
  }

  release(w: WaterSurface): void {
    const e = this.entries.get(w);
    if (!e) return;
    e.mesh.dispose(false, false);
    e.material.dispose();
    e.shore.texture?.dispose();
    this.entries.delete(w);
  }

  dispose(): void {
    for (const w of [...this.entries.keys()]) this.release(w);
    for (const t of [this.wakeBlank, this.fieldBlank, this.wakeTrail, this.wakeField, this.depthBlank, this.sceneBlank]) t?.dispose();
    this.fieldBlank = null;
    this.wakeFieldHalf = null;
    this.gpuField?.dispose();
    this.gpuField = null;
    this.wakeBlank = this.wakeTrail = this.wakeField = this.depthBlank = this.sceneBlank = null;
    this.keepSceneDepth(false);
    this.wakeFieldResolution = 0;
    this.wakeVersion = -1;
  }
}

function linearRgb(c: { r: number; g: number; b: number }): [number, number, number] {
  const l = new Color3(c.r, c.g, c.b).toLinearSpace();
  return [l.r, l.g, l.b];
}

/**
 * A surface setting as drawn: a value that isn't a finite number (scene data, a script) draws as a new surface's
 * `fallback`, as `babylonWaterSize` does for the size, never as NaN in the shader.
 */
function numberOr(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

/** A 0–1 setting as drawn; `fallback` (a new surface's value) when it isn't a number. */
function clamp01(v: unknown, fallback: number): number {
  return Math.min(Math.max(numberOr(v, fallback), 0), 1);
}
