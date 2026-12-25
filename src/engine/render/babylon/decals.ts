/**
 * Decal volumes on Babylon (ADR 0395): the backend half of `DecalHost`.
 *
 * Each batch is one unit box (-0.5..0.5) drawn as thin instances, one per decal, with a material carrying
 * `MycoDecalPlugin`. The box draws its back faces after the opaque meshes and before the passes that finish the opaque
 * image (the decal queue, ADR 0779 §2: first among the render pass's blended draws, or a pass of its own when the render
 * pass splits, `scenePasses.ts`; decals among themselves by `placeDecal`'s band), with depth test off and no depth
 * write, so it works with the camera inside it and the geometry pass never draws it (Babylon's geometry pass skips
 * materials that don't write depth). In the fragment shader the plugin reads
 * the scene depth (ADR 0109) where the box covers the screen, rebuilds the world position of the surface behind it,
 * moves it into the decal's box, discards it outside the box or where nothing was drawn, and hands Babylon's PBR shader
 * that surface's position, a normal from the position's screen derivatives and the decal's UV in place of the box's
 * own varyings. So the scene's lights, image-based lighting, fog and height fog shade the decal where it lands, and a
 * shader graph's nodes see the surface's UV.
 *
 * ADR 0785 §6 changes where `alpha` and `multiply` decals go: into the DBuffer (`decalBuffer.ts`), drawn in Babylon's
 * geometry configuration with the surface's normal and receive flag read from the geometry pass, writing premultiplied
 * planes in place of colour (`dbufferOutputs`); the opaque materials then mix the resolved planes into their surface
 * before lighting (`decalSurface.ts`), so these decals take the surface's shadows, GI and fog. Their boxes are on no
 * layer, so only the DBuffer draws them. `additive` decals stay in the decal queue as above: emissive and unlit, their
 * light attenuated by the fog with no fog colour added (§6.8, `setFogTransmittanceOnly`).
 *
 * Shadow maps are not applied to a decal box itself (Babylon works their coordinates out per vertex, from the box): the
 * decal mesh doesn't receive shadows. While a camera has no scene depth yet the material binds a 1×1 stand-in and
 * discards everything, so it is always ready and never holds a World's first frames.
 *
 * Materials: the built-in decal material (lit, rough, the texture's colour and alpha) per (texture, blend), or one copy
 * of a material asset or shader graph per (asset, blend) from the material library (ADR 0127), never the asset. A graph
 * of the `decal` target (§6.7, `MYCO_DECAL_GRAPH`) also scales each DBuffer plane's weight by its opacity output (Base
 * Color, Normal, Mask) and gives the mask plane its Ambient Occlusion; on an additive decal it emits its Emission times
 * its Emission Opacity. An alpha decal whose graph emits (`decal.emits`) also draws an emissive copy at step 5 (§6.8): the
 * same decals in a second box with the graph's additive look, emitting its Emission, as an additive decal of it would.
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import { Buffer } from "@babylonjs/core/Buffers/buffer.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import "@babylonjs/core/Meshes/thinInstanceMesh.js"; // Mesh.thinInstance*
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { ReusedFloats } from "../../core/reusedFloats";
import { DECAL_AFFECTS_ALL, type DecalAffects, type DecalBatch, type DecalBlend, type DecalHost, type DecalLook } from "../decals";
import { DBufferDecals, dbufferDrawing } from "./decalBuffer";
import { readDecalsOn, stopReadingDecalsOn } from "./decalSurface";
import { dbufferBlendParameters } from "./geometryPasses";
import { decalGraphEmits } from "./graphMaterial";
import { setFogTransmittanceOnly } from "./heightFog";
import { requestSceneDepth, sceneDepth } from "./sceneDepthRegistry";
import { placeDecal } from "./layeredQuads";
import { linearRgba } from "./linearColor";
import { SharedLooks, type SharedLook } from "./sharedLooks";
import type { BabylonMaterialLibrary } from "./materialLibrary";
import { MycoMaterialPlugin } from "./mycoMaterialPlugin";
import type { SlotContribution } from "../feature/slots";
import { setThinInstanceMatrices } from "./thinInstanceMatrices";
import { surfaceOf } from "../surfaceRules";
import { stampDrawRole, stampSurface } from "./queues";

/**
 * The per-instance attributes beside Babylon's `matrix` and `instanceColor`: the box's inverse (rows 0..2), UV scale and
 * offset, and the fades: the angle fade's two cosines, the side edge fade, and the bottom and top edge fades packed in
 * one float (`packEdges`, ADR 0775: a sixth attribute would pass WebGPU's 16 a pipeline with velocity on).
 */
const ATTR = { r0: "mycoDecalR0", r1: "mycoDecalR1", r2: "mycoDecalR2", uv: "mycoDecalUv", ang: "mycoDecalAng" } as const;
/**
 * The five sit interleaved in one instanced buffer, 4 floats each in this order (the order the plugin lists them), so
 * Babylon's WebGPU engine binds them as one vertex buffer: WebGPU allows 8 a pipeline, and the box's streams, the
 * matrices, the previous matrices (velocity on) and the colour leave room for one.
 */
const EXTRA = [ATTR.r0, ATTR.r1, ATTR.r2, ATTR.uv, ATTR.ang] as const;
const EXTRA_STRIDE = 4 * EXTRA.length;

class DecalDefines extends MaterialDefines {
  MYCO_DECAL = true;
  MYCO_DECAL_MULTIPLY = false;
  /** ADR 0785 §6.2: an alpha or multiply decal, drawn into the DBuffer (its geometry configuration writes the planes). */
  MYCO_DECAL_DBUFFER = false;
  /** ADR 0785 §6.7: the channels it changes, and how much of its normal blends in (a number: one program per value). */
  MYCO_DECAL_ALBEDO = true;
  MYCO_DECAL_NORMAL = true;
  MYCO_DECAL_MASK = true;
  MYCO_DECAL_NORMAL_BLEND = 1;
}

/**
 * ADR 0785 §6.2: the DBuffer planes a decal writes at the end of `main`, in Babylon's geometry configuration, where the
 * draw's attachments are the planes (`decalBuffer.ts`: the albedo, world-normal, reflectivity and local-position slots
 * hold `db0`–`db3`; the last only with the tint plane). Premultiplied by the decal's alpha times its fades; a channel it
 * doesn't change writes 0 with alpha 0 (left as it is). A multiply decal writes only its tint: into `db3`, or, without
 * the tint plane, its luminance into `db0`'s weight. The normal is written only with a normal map (`BUMP`): without
 * one the decal's normal is the surface's, and writing it would flatten the surface's own bumps (HDRP writes it; Godot
 * blends no normal without a normal texture, `scene_forward_clustered.glsl:1620-1630`).
 */
function dbufferOutputs(wgsl: boolean): string {
  const v4 = wgsl ? "vec4f" : "vec4";
  const v3 = wgsl ? "vec3f" : "vec3";
  const f = wgsl ? "f32" : "float";
  const write = (slot: string, value: string): string => (wgsl ? `fragData[PREPASS_${slot}_INDEX] = ${value};` : `WRITE_GEOMETRY_FRAGMENT_OUTPUT(PREPASS_${slot}_INDEX, ${value});`);
  const local = (name: string, value: string): string => (wgsl ? `var ${name} = ${value};` : `${name.startsWith("mycoDbV") ? "vec3" : "float"} ${name} = ${value};`);
  return [
    "#if defined(MYCO_DECAL_DBUFFER) && defined(PREPASS)",
    "{",
    local("mycoDbA", "clamp(alpha * mycoDecalFade, 0.0, 1.0)"),
    // A decal graph's Base Color Opacity also scales a multiply decal's tint (its albedo).
    "#ifdef MYCO_DECAL_MULTIPLY",
    "#ifdef MYCO_DECAL_GRAPH",
    "mycoDbA = mycoDbA * mycoDecalOpacity.x;",
    "#endif",
    local("mycoDbVTint", `mix(${v3}(1.0), mycoDecalAlbedo, mycoDbA)`),
    write("WORLD_NORMAL", `${v4}(0.0)`),
    write("REFLECTIVITY", `${v4}(0.0)`),
    "#ifdef PREPASS_LOCAL_POSITION",
    write("ALBEDO", `${v4}(0.0)`),
    write("LOCAL_POSITION", `${v4}(mycoDbVTint, 1.0)`),
    "#else",
    write("ALBEDO", `${v4}(0.0, 0.0, 0.0, 1.0 - dot(mycoDbVTint, ${v3}(0.2126, 0.7152, 0.0722)))`),
    "#endif",
    "#else",
    local("mycoDbAa", "0.0"),
    local("mycoDbAn", "0.0"),
    local("mycoDbAm", "0.0"),
    "#ifdef MYCO_DECAL_ALBEDO",
    "mycoDbAa = mycoDbA;",
    "#endif",
    "#if defined(MYCO_DECAL_NORMAL) && defined(BUMP)",
    `mycoDbAn = mycoDbA * ${f}(MYCO_DECAL_NORMAL_BLEND);`,
    "#endif",
    "#ifdef MYCO_DECAL_MASK",
    "mycoDbAm = mycoDbA;",
    "#endif",
    local("mycoDbMetal", "0.0"),
    local("mycoDbRough", "1.0"),
    local("mycoDbAO", "1.0"),
    "#ifndef UNLIT",
    "#ifdef METALLICWORKFLOW",
    "mycoDbMetal = reflectivityOut.metallic;",
    "#endif",
    "mycoDbRough = roughness;",
    "mycoDbAO = aoOut.ambientOcclusionColor.r;",
    "#endif",
    // ADR 0785 §6.7: a decal graph's opacities (HDRP's Affect options) and its occlusion.
    "#ifdef MYCO_DECAL_GRAPH",
    "mycoDbAa = mycoDbAa * mycoDecalOpacity.x;",
    "mycoDbAn = mycoDbAn * mycoDecalOpacity.y;",
    "mycoDbAm = mycoDbAm * mycoDecalOpacity.z;",
    "mycoDbAO = mycoDecalAo;",
    "#endif",
    write("ALBEDO", `${v4}(mycoDecalAlbedo * mycoDbAa, mycoDbAa)`),
    write("WORLD_NORMAL", `${v4}((normalW * 0.5 + 0.5) * mycoDbAn, mycoDbAn)`),
    write("REFLECTIVITY", `${v4}(${v3}(mycoDbMetal, mycoDbAO, mycoDbRough) * mycoDbAm, mycoDbAm)`),
    "#ifdef PREPASS_LOCAL_POSITION",
    write("LOCAL_POSITION", `${v4}(1.0)`),
    "#endif",
    "#endif",
    // WGSL has no fragment outputs to write by index: Babylon's prepass block (`pbrBlockPrePass`) fills a local
    // `fragData` array and copies it to `fragmentOutputs.fragDataN` before this code runs, so the planes written above
    // are copied again here. Without the copy every DBuffer decal on WebGPU wrote Babylon's geometry values instead: a
    // multiply decal's own colour at full weight and a mirror's roughness (black, reflective walls under the eaves).
    ...(wgsl ? Array.from({ length: 8 }, (_, i) => `#if SCENE_MRT_COUNT>${i}\nfragmentOutputs.fragData${i} = fragData[${i}];\n#endif`) : []),
    "}",
    "#endif",
  ].join("\n");
}

/**
 * ADR 0785 §6.2: in the DBuffer draw, the surface's normal is the geometry pass's (view space, the flags in its alpha),
 * and a pixel whose surface doesn't receive decals (flag bit 0, `render/geometryFlags.ts`) is discarded.
 */
const dbufferSurface = (wgsl: boolean): string =>
  wgsl
    ? [
        "#if defined(MYCO_DECAL_DBUFFER) && defined(PREPASS)",
        "  let mycoG = textureLoad(mycoDecalSurface, vec2i(fragmentInputs.position.xy), 0);",
        "  if ((i32(mycoG.a + 0.5) & 1) == 0) { discard; }",
        "  mycoN = normalize((uniforms.mycoDecalInvView * vec4f(mycoG.xyz, 0.0)).xyz);",
        "#endif",
      ].join("\n")
    : [
        "#if defined(MYCO_DECAL_DBUFFER) && defined(PREPASS)",
        "  vec4 mycoG = texelFetch(mycoDecalSurface, ivec2(gl_FragCoord.xy), 0);",
        "  if ((int(mycoG.a + 0.5) & 1) == 0) { discard; }",
        "  mycoN = normalize((mycoDecalInvView * vec4(mycoG.xyz, 0.0)).xyz);",
        "#endif",
      ].join("\n");

/** GLSL: a varying's declaration isn't a read (`varying vec3 vPositionW;`), nor is a `#define`'s name. */
const notDeclared = (type: string): string => `(?<!(?:varying|in)\\s+(?:(?:highp|mediump|lowp)\\s+)?${type}\\s+)(?<!#define\\s+)`;

/** The UV varyings Babylon's PBR fragment shader samples textures with: the main UV, and each texture's own (`vAlbedoUV`…). */
const UV_NAMES = "(?:vMainUV1|v[A-Z][A-Za-z0-9]*UV)";

/**
 * The decal's shader code for Babylon's PBR shaders (see the file comment), in one language, by where it goes. Vertex: the
 * box's world position and the instance's inverse, UV and angle fade go to the fragment shader. Fragment: the surface is
 * rebuilt at the start of `main`, and every read of the box's position, normal and UV varyings (`patches`: no slot is at
 * those, they rewrite Babylon's own text) reads the surface's instead.
 */
function decalParts(wgsl: boolean) {
  const vertex = wgsl
      ? {
          definitions: [
            `attribute ${ATTR.r0}: vec4f;`, `attribute ${ATTR.r1}: vec4f;`, `attribute ${ATTR.r2}: vec4f;`, `attribute ${ATTR.uv}: vec4f;`, `attribute ${ATTR.ang}: vec4f;`,
            "varying vMycoBox: vec3f;", "varying vMycoR0: vec4f;", "varying vMycoR1: vec4f;", "varying vMycoR2: vec4f;", "varying vMycoUvT: vec4f;", "varying vMycoAng: vec4f;",
          ].join("\n"),
          end: [
            "vertexOutputs.vMycoBox = worldPos.xyz;",
            `vertexOutputs.vMycoR0 = vertexInputs.${ATTR.r0};`, `vertexOutputs.vMycoR1 = vertexInputs.${ATTR.r1};`, `vertexOutputs.vMycoR2 = vertexInputs.${ATTR.r2};`,
            `vertexOutputs.vMycoUvT = vertexInputs.${ATTR.uv};`, `vertexOutputs.vMycoAng = vertexInputs.${ATTR.ang};`,
          ].join("\n"),
        }
      : {
          definitions: [
            `attribute vec4 ${ATTR.r0};`, `attribute vec4 ${ATTR.r1};`, `attribute vec4 ${ATTR.r2};`, `attribute vec4 ${ATTR.uv};`, `attribute vec4 ${ATTR.ang};`,
            "varying vec3 vMycoBox;", "varying vec4 vMycoR0;", "varying vec4 vMycoR1;", "varying vec4 vMycoR2;", "varying vec4 vMycoUvT;", "varying vec4 vMycoAng;",
          ].join("\n"),
          end: [
            "vMycoBox = worldPos.xyz;",
            `vMycoR0 = ${ATTR.r0};`, `vMycoR1 = ${ATTR.r1};`, `vMycoR2 = ${ATTR.r2};`, `vMycoUvT = ${ATTR.uv};`, `vMycoAng = ${ATTR.ang};`,
          ].join("\n"),
        };
  // The edge fade (ADR 0775): 0 at the box's edge, full strength `band` in (as a fraction of the box), the line where it
  // reaches full strength wavering by value noise along the edge (in texture repeats), so stains end raggedly as real
  // ones do rather than along the box's straight edge. Full strength between half the band and the band.
  const edgeFns = wgsl
    ? [
        "fn mycoDecalHash(i: f32) -> f32 { return fract(sin(i * 12.9898) * 43758.5453); }",
        "fn mycoDecalNoise(x: f32) -> f32 { let i = floor(x); var f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(mycoDecalHash(i), mycoDecalHash(i + 1.0), f); }",
        "fn mycoDecalEdge(t: f32, band: f32, along: f32) -> f32 { if (band < 1e-4) { return 1.0; } let n = 0.65 * mycoDecalNoise(along) + 0.35 * mycoDecalNoise(along * 2.7 + 5.3); return smoothstep(0.0, band, t * (1.0 + n)); }",
      ]
    : [
        "float mycoDecalHash(float i) { return fract(sin(i * 12.9898) * 43758.5453); }",
        "float mycoDecalNoise(float x) { float i = floor(x); float f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(mycoDecalHash(i), mycoDecalHash(i + 1.0), f); }",
        "float mycoDecalEdge(float t, float band, float along) { if (band < 1e-4) { return 1.0; } float n = 0.65 * mycoDecalNoise(along) + 0.35 * mycoDecalNoise(along * 2.7 + 5.3); return smoothstep(0.0, band, t * (1.0 + n)); }",
      ];
  // Multiply: towards white as the decal fades (Babylon's multiply blend ignores alpha); else alpha fades. An additive
  // decal graph (ADR 0785 §6.7) emits its Emission times its Emission Opacity: HDRP's emissive decal, no base colour.
  const fade = (v4: string, v3: string): string =>
    ["#if defined(MYCO_DECAL_GRAPH) && !defined(MYCO_DECAL_DBUFFER) && !defined(MYCO_DECAL_MULTIPLY)", `finalColor = ${v4}(mycoDecalEmission * mycoDecalOpacity.w, finalColor.a);`, "#endif",
    "#ifdef MYCO_DECAL_MULTIPLY", `finalColor = ${v4}(mix(${v3}(1.0), finalColor.rgb, clamp(finalColor.a * mycoDecalFade, 0.0, 1.0)), 1.0);`, "#else", `finalColor = ${v4}(finalColor.rgb, finalColor.a * mycoDecalFade);`, "#endif"].join("\n");
  if (wgsl) {
    const fragment = {
      top: null,
      definitions: [
        "varying vMycoBox: vec3f;", "varying vMycoR0: vec4f;", "varying vMycoR1: vec4f;", "varying vMycoR2: vec4f;", "varying vMycoUvT: vec4f;", "varying vMycoAng: vec4f;",
        "var mycoDecalDepth: texture_2d<f32>;",
        "var mycoDecalDepthSampler: sampler;",
        "var mycoDecalSurface: texture_2d<f32>;",
        "var<private> mycoDecalAlbedo: vec3f;",
        "var<private> mycoDecalPos: vec3f;",
        "var<private> mycoDecalNormal: vec3f = vec3f(0.0, 0.0, 1.0);",
        "var<private> mycoDecalUV: vec2f;",
        "var<private> mycoDecalFade: f32 = 1.0;",
        ...edgeFns,
      ].join("\n"),
      begin: `{
  let mycoDims = vec2f(textureDimensions(mycoDecalDepth));
  let mycoPx = vec2i(clamp(fragmentInputs.position.xy, vec2f(0.0), mycoDims - 1.0));
  let mycoD = abs(textureLoad(mycoDecalDepth, mycoPx, 0).r);
  let mycoPv = (scene.view * vec4f(fragmentInputs.vMycoBox, 1.0)).xyz;
  var mycoSv = mycoPv * (mycoD / max(abs(mycoPv.z), 1e-6));
  if (scene.projection[3][3] > 0.5) { mycoSv = vec3f(mycoPv.xy, sign(mycoPv.z) * mycoD); }
  let mycoW = (uniforms.mycoDecalInvView * vec4f(mycoSv, 1.0)).xyz;
  var mycoN = cross(dpdx(mycoW), dpdy(mycoW));
  mycoN = mycoN / max(length(mycoN), 1e-12);
  if (dot(mycoN, scene.vEyePosition.xyz - mycoW) < 0.0) { mycoN = -mycoN; }
${dbufferSurface(true)}
  let mycoP4 = vec4f(mycoW, 1.0);
  let mycoL = vec3f(dot(fragmentInputs.vMycoR0, mycoP4), dot(fragmentInputs.vMycoR1, mycoP4), dot(fragmentInputs.vMycoR2, mycoP4));
  let mycoFacing = dot(mycoN, -normalize(fragmentInputs.vMycoR2.xyz));
  let mycoT = mycoL.xy + vec2f(0.5);
  let mycoUV = mycoT * fragmentInputs.vMycoUvT.xy + fragmentInputs.vMycoUvT.zw;
  let mycoEw = floor(fragmentInputs.vMycoAng.w + 0.5);
  let mycoEb = floor(mycoEw / 1024.0);
  let mycoSide = fragmentInputs.vMycoAng.z;
  mycoDecalFade = smoothstep(fragmentInputs.vMycoAng.y, fragmentInputs.vMycoAng.x, mycoFacing)
    * mycoDecalEdge(mycoT.x, mycoSide, mycoUV.y * 5.0) * mycoDecalEdge(1.0 - mycoT.x, mycoSide, mycoUV.y * 5.0 + 17.0)
    * mycoDecalEdge(mycoT.y, mycoEb / 1023.0, mycoUV.x * 5.0) * mycoDecalEdge(1.0 - mycoT.y, (mycoEw - mycoEb * 1024.0) / 1023.0, mycoUV.x * 5.0 + 31.0);
  if (uniforms.mycoDecal.x < 0.5 || mycoD == 0.0 || any(abs(mycoL) > vec3f(0.5)) || mycoDecalFade <= 0.0) { discard; }
  mycoDecalPos = mycoW;
  mycoDecalNormal = mycoN;
  mycoDecalUV = mycoUV;
}`,
      alpha: "mycoDecalAlbedo = surfaceAlbedo;",
      beforeOutput: fade("vec4f", "vec3f"),
      end: dbufferOutputs(true),
    };
    const patches: [string, string][] = [
      ["!fragmentInputs\\.vPositionW\\b", "mycoDecalPos"],
      ["!fragmentInputs\\.vNormalW\\b", "mycoDecalNormal"],
      [`!fragmentInputs\\.${UV_NAMES}\\b`, "mycoDecalUV"],
    ];
    return { vertex, fragment, patches };
  }
  const fragment = {
    // Before `precision highp float`, so with explicit precision; before every function that may read them.
    top: "highp vec3 mycoDecalPos;\nhighp vec3 mycoDecalNormal;\nhighp vec2 mycoDecalUV;\nhighp float mycoDecalFade;\nhighp vec3 mycoDecalAlbedo;",
    definitions: [
      "varying vec3 vMycoBox;", "varying vec4 vMycoR0;", "varying vec4 vMycoR1;", "varying vec4 vMycoR2;", "varying vec4 vMycoUvT;", "varying vec4 vMycoAng;",
      "uniform sampler2D mycoDecalDepth;",
      "uniform sampler2D mycoDecalSurface;",
      ...edgeFns,
    ].join("\n"),
    begin: `{
  mycoDecalFade = 1.0;
  float mycoD = abs(texture2D(mycoDecalDepth, gl_FragCoord.xy / mycoDecal.yz).r);
  vec3 mycoPv = (view * vec4(vMycoBox, 1.0)).xyz;
  vec3 mycoSv = mycoPv * (mycoD / max(abs(mycoPv.z), 1e-6));
  if (projection[3][3] > 0.5) { mycoSv = vec3(mycoPv.xy, sign(mycoPv.z) * mycoD); }
  vec3 mycoW = (mycoDecalInvView * vec4(mycoSv, 1.0)).xyz;
  vec3 mycoN = cross(dFdx(mycoW), dFdy(mycoW));
  mycoN = mycoN / max(length(mycoN), 1e-12);
  if (dot(mycoN, vEyePosition.xyz - mycoW) < 0.0) { mycoN = -mycoN; }
${dbufferSurface(false)}
  vec4 mycoP4 = vec4(mycoW, 1.0);
  vec3 mycoL = vec3(dot(vMycoR0, mycoP4), dot(vMycoR1, mycoP4), dot(vMycoR2, mycoP4));
  float mycoFacing = dot(mycoN, -normalize(vMycoR2.xyz));
  vec2 mycoT = mycoL.xy + vec2(0.5);
  vec2 mycoUV = mycoT * vMycoUvT.xy + vMycoUvT.zw;
  float mycoEw = floor(vMycoAng.w + 0.5);
  float mycoEb = floor(mycoEw / 1024.0);
  float mycoSide = vMycoAng.z;
  mycoDecalFade = smoothstep(vMycoAng.y, vMycoAng.x, mycoFacing)
    * mycoDecalEdge(mycoT.x, mycoSide, mycoUV.y * 5.0) * mycoDecalEdge(1.0 - mycoT.x, mycoSide, mycoUV.y * 5.0 + 17.0)
    * mycoDecalEdge(mycoT.y, mycoEb / 1023.0, mycoUV.x * 5.0) * mycoDecalEdge(1.0 - mycoT.y, (mycoEw - mycoEb * 1024.0) / 1023.0, mycoUV.x * 5.0 + 31.0);
  if (mycoDecal.x < 0.5 || mycoD == 0.0 || any(greaterThan(abs(mycoL), vec3(0.5))) || mycoDecalFade <= 0.0) { discard; }
  mycoDecalPos = mycoW;
  mycoDecalNormal = mycoN;
  mycoDecalUV = mycoUV;
}`,
    alpha: "mycoDecalAlbedo = surfaceAlbedo;",
    beforeOutput: fade("vec4", "vec3"),
    end: dbufferOutputs(false),
  };
  const patches: [string, string][] = [
    [`!${notDeclared("vec3")}\\bvPositionW\\b`, "mycoDecalPos"],
    [`!${notDeclared("vec3")}\\bvNormalW\\b`, "mycoDecalNormal"],
    [`!${notDeclared("vec2")}\\b${UV_NAMES}\\b`, "mycoDecalUV"],
  ];
  return { vertex, fragment, patches };
}

const PARTS = { wgsl: decalParts(true), glsl: decalParts(false) };

/** @internal A decal on one (unshared) PBR material (see the file comment). */
export class MycoDecalPlugin extends MycoMaterialPlugin {
  private readonly invView = new Matrix();
  /** ADR 0785 §6.2: an alpha or multiply decal, drawn into the DBuffer. */
  private readonly dbuffer: boolean;
  private readonly affects: DecalAffects;
  private readonly normalBlend: number;

  constructor(
    material: Material,
    private readonly blend: DecalBlend,
    /**
     * What the depth sampler binds while the camera drawing has no scene depth yet (its first frames, a graph
     * rebuild): the plugin then discards every fragment. Always ready, so a decal never holds a World's first frames
     * (ADR 0120) waiting for the depth those frames make.
     */
    private readonly fallback: (() => BaseTexture | null) | null = null,
    look: Pick<DecalLook, "affects" | "normalBlend"> = {},
  ) {
    super(material, "MycoDecal", 240, new DecalDefines());
    this.dbuffer = blend !== "additive";
    this.affects = look.affects ?? DECAL_AFFECTS_ALL;
    // Three decimals: one program per value a project uses, not one per float.
    this.normalBlend = Math.round(Math.min(1, Math.max(0, look.normalBlend ?? 1)) * 1000) / 1000;
    this.registerForExtraEvents = true; // `hardBindForSubMesh`: the DBuffer's blend, at every draw
    this.register();
  }

  override getClassName(): string {
    return "MycoDecalPlugin";
  }

  /** It binds the view's values only (ADR 0735). */
  override keptValues(): void {}

  override prepareDefines(defines: DecalDefines): void {
    defines.MYCO_DECAL = true;
    defines.MYCO_DECAL_MULTIPLY = this.blend === "multiply";
    defines.MYCO_DECAL_DBUFFER = this.dbuffer;
    defines.MYCO_DECAL_ALBEDO = this.affects.albedo;
    defines.MYCO_DECAL_NORMAL = this.affects.normal;
    defines.MYCO_DECAL_MASK = this.affects.mask;
    defines.MYCO_DECAL_NORMAL_BLEND = this.normalBlend;
  }

  override getAttributes(attributes: string[]): void {
    attributes.push(ATTR.r0, ATTR.r1, ATTR.r2, ATTR.uv, ATTR.ang);
  }

  /**
   * ADR 0785 §6.2: in the DBuffer draw, each attachment's blend (`dbufferBlendParameters`), after Babylon set the
   * material's alpha mode on the first. The draw resets them when it ends (`decalBuffer.ts`).
   */
  override hardBindForSubMesh(_ubo: UniformBuffer, scene: Scene, engine: AbstractEngine): void {
    if (!this.dbuffer) return;
    const draw = dbufferDrawing(scene);
    if (!draw) return;
    const blends = dbufferBlendParameters(draw.tint);
    const state = engine.alphaState;
    for (let i = 0; i < blends.length; i++) {
      const b = blends[i]!;
      state.setAlphaBlendFunctionParameters(b[0], b[1], b[2], b[3], i);
      state.setAlphaEquationParameters(Constants.GL_ALPHA_EQUATION_ADD, Constants.GL_ALPHA_EQUATION_ADD, i);
      state.setAlphaBlend(true, i);
    }
  }

  override bindForSubMesh(ubo: UniformBuffer, scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh): void {
    const camera = scene.activeCamera;
    const depth = camera ? sceneDepth(scene, camera as TargetCamera) : null;
    if (!camera || !depth) {
      ubo.updateFloat4("mycoDecal", 0, 1, 1, 0); // discard everything this frame
      const stand = this.fallback?.();
      if (stand) {
        ubo.setTexture("mycoDecalDepth", stand);
        ubo.setTexture("mycoDecalSurface", stand);
      }
      return;
    }
    camera.getViewMatrix().invertToRef(this.invView);
    ubo.updateFloat4("mycoDecal", 1, depth.width, depth.height, 0);
    ubo.updateMatrix("mycoDecalInvView", this.invView);
    ubo.setTexture("mycoDecalDepth", depth.texture);
    // ADR 0785 §6.2: the geometry pass's normals and flags, while the DBuffer draw runs (the stand-in otherwise: unread).
    const surface = this.dbuffer ? dbufferDrawing(scene)?.surface() : null;
    const stand = surface ?? this.fallback?.();
    if (stand) ubo.setTexture("mycoDecalSurface", stand);
  }

  override slotContribution(): SlotContribution {
    const { wgsl, glsl } = PARTS;
    return {
      owner: this.name,
      uniforms: [
        { name: "mycoDecal", type: "vec4f" },
        { name: "mycoDecalInvView", type: "mat4x4f" },
      ],
      textures: [
        { name: "mycoDecalDepth", dim: "2d" },
        { name: "mycoDecalSurface", dim: "2d" },
      ],
      slots: [
        { slot: "vertex.definitions", wgsl: wgsl.vertex.definitions, glsl: glsl.vertex.definitions },
        { slot: "vertex.end", wgsl: wgsl.vertex.end, glsl: glsl.vertex.end },
        { slot: "fragment.top", wgsl: wgsl.fragment.top, glsl: glsl.fragment.top },
        { slot: "fragment.definitions", wgsl: wgsl.fragment.definitions, glsl: glsl.fragment.definitions },
        { slot: "fragment.begin", wgsl: wgsl.fragment.begin, glsl: glsl.fragment.begin },
        { slot: "fragment.alpha", wgsl: wgsl.fragment.alpha, glsl: glsl.fragment.alpha },
        { slot: "fragment.beforeOutput", wgsl: wgsl.fragment.beforeOutput, glsl: glsl.fragment.beforeOutput },
        { slot: "fragment.end", wgsl: wgsl.fragment.end, glsl: glsl.fragment.end },
      ],
    };
  }

  /** The contribution's entries, then the patches that make every read of the box's position, normal and UV read the surface's: they rewrite Babylon's own text, where no slot is. */
  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    const slots = super.getCustomCode(shaderType, shaderLanguage);
    if (shaderType !== "fragment") return slots;
    return { ...slots, ...Object.fromEntries((shaderLanguage === ShaderLanguage.WGSL ? PARTS.wgsl : PARTS.glsl).patches) };
  }
}

/**
 * Set a decal material's draw state: back faces, no depth test or write, blended by `blend` (unlit unless `alpha`).
 * `look` gives a DBuffer decal's channels and normal blend (ADR 0785 §6.7).
 */
export function asDecalMaterial(m: Material, blend: DecalBlend, fallback: (() => BaseTexture | null) | null = null, look: Pick<DecalLook, "affects" | "normalBlend"> = {}): void {
  m.backFaceCulling = true;
  m.cullBackFaces = false; // the box's back faces: it draws with the camera inside it too
  m.disableDepthWrite = true; // also keeps it out of the geometry pass (it skips materials that don't write depth)
  m.depthFunction = Constants.ALWAYS;
  m.alphaMode = blend === "multiply" ? Constants.ALPHA_MULTIPLY : blend === "additive" ? Constants.ALPHA_ADD : Constants.ALPHA_COMBINE;
  if (m instanceof PBRMaterial) {
    m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
    if (blend !== "alpha") m.unlit = true;
    // Alpha fades the whole decal, its reflections too: Babylon's default keeps specular and radiance over alpha (for
    // glass), and at grazing angles Fresnel then drew a decal's transparent texels as an opaque dark sheet (ADR 0759).
    m.useSpecularOverAlpha = false;
    m.useRadianceOverAlpha = false;
  }
  // ADR 0779 §3: a decal blends with its blend; its draws are in the decal queue (§2 step 5): first among the blended
  // draws of a single render pass, and a pass of their own, after the opaque pass and before the passes that finish the
  // opaque image (SSR, SSGI, the fog's apply), when the render pass splits (`scenePasses.ts`).
  stampSurface(m, surfaceOf("transparent", blend));
  // ADR 0785 §6.7: only additive decals stay in the decal queue (emissive, after the opaque pass); alpha and multiply
  // ones draw in the DBuffer, which no queue holds.
  if (blend === "additive") stampDrawRole(m, "decal");
  // ADR 0785 §6.8: an emissive decal fades into fog like a lit sign: the fog's transmittance only, no fog colour.
  setFogTransmittanceOnly(m, blend === "additive");
  new MycoDecalPlugin(m, blend, fallback, look);
}

/** What the decals borrow from the renderer. */
export interface BabylonDecalDeps {
  readonly scene: Scene;
  readonly materials: BabylonMaterialLibrary;
  warnOnce(key: string, message: string): void;
}

/** @internal */
export class BabylonDecals implements DecalHost {
  private readonly looks: SharedLooks;
  private readonly batches = new Set<BabylonDecalBatch>();
  /** The alpha and multiply batches (ADR 0785 §6.2), in a list the DBuffer walks each frame. */
  private readonly dbufferBatches: BabylonDecalBatch[] = [];
  /** While any batch has decals, every camera keeps a depth pass (ADR 0109); this releases it. */
  private releaseDepth: (() => void) | null = null;
  /** A 1×1 texture the decal materials bind while a camera has no scene depth yet (made on first use). */
  private standIn: BaseTexture | null = null;
  private readonly fallback = (): BaseTexture => (this.standIn ??= RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, this.deps.scene, false));
  /** ADR 0785 §6.2: the alpha and multiply decal boxes, which the DBuffer draws (changed in place, never per frame). */
  private readonly dbufferMeshes: AbstractMesh[] = [];
  private readonly dbuffer: DBufferDecals;

  constructor(private readonly deps: BabylonDecalDeps) {
    this.looks = new SharedLooks(deps);
    // ADR 0785 §6.4: with the decals feature loaded, the scene's opaque materials read the DBuffer (compiled in once).
    readDecalsOn(deps.scene);
    this.dbuffer = new DBufferDecals(deps.scene, {
      meshes: this.dbufferMeshes,
      // ADR 0815: while the scene has such a batch, with decals to draw now or not.
      present: () => this.dbufferBatches.length > 0,
      warnOnce: (key, message) => deps.warnOnce(key, message),
    });
  }

  /** @internal A DBuffer decal box made (`add`) or gone. */
  dbufferMesh(mesh: AbstractMesh, add: boolean): void {
    const at = this.dbufferMeshes.indexOf(mesh);
    if (add && at < 0) this.dbufferMeshes.push(mesh);
    else if (!add && at >= 0) this.dbufferMeshes.splice(at, 1);
  }

  createBatch(name: string, look: DecalLook): DecalBatch {
    const b = new BabylonDecalBatch(this, name, look);
    this.batches.add(b);
    this.updateDepth();
    if (look.blend !== "additive") this.dbufferBatches.push(b);
    return b;
  }

  /** @internal */
  get scene(): Scene {
    return this.deps.scene;
  }

  /** @internal Keep the scene depth on while the scene has a decal batch, with decals to draw now or not (ADR 0815). */
  updateDepth(): void {
    const any = this.batches.size > 0;
    if (any && !this.releaseDepth) this.releaseDepth = requestSceneDepth(this.deps.scene, this);
    else if (!any && this.releaseDepth) {
      this.releaseDepth();
      this.releaseDepth = null;
    }
  }

  /** @internal The shared material for `look`, made (or retried, while its asset loads) now. */
  acquire(look: DecalLook): { key: string; look: SharedLook } {
    const surface = look.blend === "alpha" ? surfaceKey(look) : "";
    const key = `${look.material}|${look.texture}|${look.blend}${surface}`;
    const fallback = this.fallback;
    const materials = this.deps.materials;
    const shared = this.looks.acquire(key, {
      asset: look.material,
      texture: look.texture,
      name: look.material ? `decal:${look.material}:${look.blend}` : `decal:${look.texture || "plain"}:${look.blend}`,
      missing: { key: `decal-material|${look.material}`, message: `decal material "${look.material}" couldn't be loaded; the decal doesn't draw.` },
      adapt: (m) => asDecalMaterial(m, look.blend, fallback, look),
      configure: (m) => {
        asDecalMaterial(m, look.blend, fallback, look);
        if (look.blend === "alpha") builtInSurface(m, look, materials);
      },
    });
    return { key, look: shared };
  }

  /** @internal Retry a look whose asset was loading, or whose texture wasn't on yet. */
  refresh(key: string): void {
    this.looks.refresh(key);
  }

  /** @internal */
  release(key: string): void {
    this.looks.release(key);
  }

  /** @internal */
  forget(b: BabylonDecalBatch): void {
    this.batches.delete(b);
    const at = this.dbufferBatches.indexOf(b);
    if (at >= 0) this.dbufferBatches.splice(at, 1);
    this.updateDepth();
  }

  dispose(): void {
    for (const b of [...this.batches]) b.dispose();
    this.dbuffer.dispose();
    stopReadingDecalsOn(this.deps.scene);
    this.looks.dispose();
    this.releaseDepth?.();
    this.releaseDepth = null;
    this.standIn?.dispose();
    this.standIn = null;
  }
}

/** Whether `kept` holds a copy of `given`: the same length and floats. */
function holds(kept: Float32Array, given: Float32Array): boolean {
  if (kept.length !== given.length) return false;
  for (let i = 0; i < given.length; i++) if (kept[i] !== given[i]) return false;
  return true;
}

/** A copy of `given` in `store`: written over the last one while the length is the same (ADR 0821 gap 22). */
function keep(store: ReusedFloats, given: Float32Array): Float32Array {
  const kept = store.sized(given.length);
  kept.set(given);
  return kept;
}

class BabylonDecalBatch implements DecalBatch {
  private mesh: Mesh | null = null;
  private readonly key: string;
  private readonly shared: SharedLook;
  private capacity = 0;
  count = 0;
  /** What its buffers hold, as it was given (matrices, colours, UVs, angles, edges): decals are handed over every frame, and seldom change. */
  private readonly stores = [new ReusedFloats(), new ReusedFloats(), new ReusedFloats(), new ReusedFloats(), new ReusedFloats()] as const;
  private given: [Float32Array, Float32Array, Float32Array, Float32Array, Float32Array] | null = null;
  private filled = 0;
  private buffers: { matrix: Float32Array; color: Float32Array; extra: Float32Array } | null = null;
  /** The GPU buffer of `buffers.extra` (the five attributes interleaved, `EXTRA`). */
  private extra: Buffer | null = null;
  private order = 0;
  private visible = false;
  private disposed = false;
  /**
   * ADR 0785 §6.8: an alpha decal whose graph emits light: its emissive copy at step 5, the same decals in a second box
   * with the graph's additive look (made the first time the batch's material is found to emit).
   */
  private emissive: { readonly key: string; readonly shared: SharedLook; mesh: Mesh | null } | null = null;

  constructor(
    private readonly owner: BabylonDecals,
    private readonly name: string,
    private readonly look: DecalLook,
  ) {
    const { key, look: shared } = owner.acquire(look);
    this.key = key;
    this.shared = shared;
  }

  setInstances(count: number, matrices: Float32Array, colors: Float32Array, uvs: Float32Array, angles: Float32Array, edges: Float32Array = NO_EDGES): void {
    if (this.disposed) return;
    this.count = count;
    if (count > 0 && !this.mesh) {
      const mesh = CreateBox(`decals:${this.name}`, { size: 1 }, this.owner.scene);
      mesh.isPickable = false;
      mesh.receiveShadows = false;
      // ADR 0785 §6.8: alpha and multiply decals are part of the surface (the DBuffer), which its own fog covers. An
      // additive decal's light is attenuated by the fog and adds no fog colour (its material's fog is transmittance only,
      // `asDecalMaterial`); with volumetric fog it draws before the apply pass, which attenuates it once.
      mesh.applyFog = this.look.blend === "additive";
      mesh.alwaysSelectAsActiveMesh = true; // thin instances anywhere: no box culling
      if (this.look.blend !== "additive") {
        // ADR 0785 §6.2: drawn by the DBuffer alone, from its own list: on no layer, so no camera's culling picks it.
        mesh.layerMask = 0;
        this.owner.dbufferMesh(mesh, true);
      }
      placeDecal(mesh, this.order);
      mesh.setEnabled(this.visible);
      this.mesh = mesh;
    }
    const mesh = this.mesh;
    // With or without a box: a batch whose decals are all out of range (ADR 0815) still finishes loading its look.
    this.owner.refresh(this.key);
    if (mesh) {
      this.fill(mesh, count, matrices, colors, uvs, angles, edges);
      mesh.thinInstanceCount = count;
      if (this.shared.material && mesh.material !== this.shared.material) mesh.material = this.shared.material;
      mesh.setEnabled(this.visible && count > 0 && !!this.shared.material);
    }
    this.syncEmissive(count);
    this.owner.updateDepth();
  }

  /** ADR 0785 §6.8: the emissive copy of an alpha decal whose graph emits, made, filled and shown as the batch is. */
  private syncEmissive(count: number): void {
    if (!this.emissive) {
      const m = this.shared.material;
      if (this.look.blend !== "alpha" || !this.look.material || !m || !decalGraphEmits(m)) return;
      const { key, look } = this.owner.acquire({ ...this.look, blend: "additive" });
      this.emissive = { key, shared: look, mesh: null };
    }
    const e = this.emissive;
    if (count > 0 && !e.mesh && this.buffers) {
      const mesh = CreateBox(`decals:${this.name}:emissive`, { size: 1 }, this.owner.scene);
      mesh.isPickable = false;
      mesh.receiveShadows = false;
      mesh.applyFog = true; // as an additive decal's: the fog's transmittance only (its material's), or the volumetric apply's
      mesh.alwaysSelectAsActiveMesh = true;
      placeDecal(mesh, this.order);
      this.bind(mesh);
      e.mesh = mesh;
    }
    const mesh = e.mesh;
    if (!mesh) return;
    mesh.thinInstanceCount = count;
    this.owner.refresh(e.key);
    if (e.shared.material && mesh.material !== e.shared.material) mesh.material = e.shared.material;
    mesh.setEnabled(this.visible && count > 0 && !!e.shared.material && !!this.shared.material);
  }

  /** Point `mesh` at the batch's buffers: its matrices, colours and the five attributes. */
  private bind(mesh: Mesh): void {
    const b = this.buffers!;
    setThinInstanceMatrices(mesh, b.matrix);
    mesh.thinInstanceSetBuffer("instanceColor", b.color, 4, false);
    EXTRA.forEach((kind, i) => mesh.setVerticesBuffer(this.extra!.createVertexBuffer(kind, i * 4, 4, EXTRA_STRIDE, true)));
  }

  /** Writes the decals to the GPU, unless it has them. */
  private fill(mesh: Mesh, count: number, matrices: Float32Array, colors: Float32Array, uvs: Float32Array, angles: Float32Array, edges: Float32Array): void {
    if (count === 0) return;
    const g = this.given;
    if (g && count <= this.filled && holds(g[0], matrices) && holds(g[1], colors) && holds(g[2], uvs) && holds(g[3], angles) && holds(g[4], edges)) return;
    this.filled = count;
    const st = this.stores;
    if (g) {
      g[0] = keep(st[0], matrices);
      g[1] = keep(st[1], colors);
      g[2] = keep(st[2], uvs);
      g[3] = keep(st[3], angles);
      g[4] = keep(st[4], edges);
    } else this.given = [keep(st[0], matrices), keep(st[1], colors), keep(st[2], uvs), keep(st[3], angles), keep(st[4], edges)];
    if (count > this.capacity) {
      this.capacity = Math.max(8, count * 2);
      const n = this.capacity;
      this.buffers = { matrix: new Float32Array(n * 16), color: new Float32Array(n * 4), extra: new Float32Array(n * EXTRA_STRIDE) };
      const old = this.extra;
      this.extra = new Buffer(this.owner.scene.getEngine(), this.buffers.extra, true, EXTRA_STRIDE, false, true);
      this.bind(mesh);
      if (this.emissive?.mesh) this.bind(this.emissive.mesh);
      old?.dispose();
    }
    const b = this.buffers!;
    // In place, no arrays per decal.
    b.matrix.set(count * 16 < matrices.length ? matrices.subarray(0, count * 16) : matrices);
    linearRgba(colors, b.color, count);
    const x = b.extra;
    for (let i = 0; i < count; i++) {
      Matrix.FromArrayToRef(matrices as unknown as number[], i * 16, tmp);
      tmp.invertToRef(inv);
      // Babylon's matrices are row-vector (p' = p · M), so the column-vector rows of the inverse are its columns.
      const m = inv.m, o = i * EXTRA_STRIDE;
      x[o] = m[0]!, x[o + 1] = m[4]!, x[o + 2] = m[8]!, x[o + 3] = m[12]!;
      x[o + 4] = m[1]!, x[o + 5] = m[5]!, x[o + 6] = m[9]!, x[o + 7] = m[13]!;
      x[o + 8] = m[2]!, x[o + 9] = m[6]!, x[o + 10] = m[10]!, x[o + 11] = m[14]!;
      x[o + 12] = uvs[i * 4]!, x[o + 13] = uvs[i * 4 + 1]!, x[o + 14] = uvs[i * 4 + 2]!, x[o + 15] = uvs[i * 4 + 3]!;
      const start = angles[i * 2]!;
      x[o + 16] = start;
      x[o + 17] = Math.min(angles[i * 2 + 1]!, start - 1e-4);
      x[o + 18] = Math.min(0.5, Math.max(0, edges[i * 3] ?? 0));
      x[o + 19] = packEdges(edges[i * 3 + 1] ?? 0, edges[i * 3 + 2] ?? 0);
    }
    mesh.thinInstanceCount = count;
    mesh.thinInstanceBufferUpdated("matrix");
    mesh.thinInstanceBufferUpdated("instanceColor");
    const glow = this.emissive?.mesh;
    if (glow) {
      glow.thinInstanceCount = count;
      glow.thinInstanceBufferUpdated("matrix");
      glow.thinInstanceBufferUpdated("instanceColor");
    }
    this.extra!.updateDirectly(b.extra, 0, count);
  }

  setOrder(order: number): void {
    this.order = order;
    if (this.mesh) placeDecal(this.mesh, order);
    if (this.emissive?.mesh) placeDecal(this.emissive.mesh, order);
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.mesh?.setEnabled(visible && this.count > 0 && !!this.shared.material);
    const e = this.emissive;
    e?.mesh?.setEnabled(visible && this.count > 0 && !!e.shared.material && !!this.shared.material);
  }

  loaded(): boolean {
    return this.shared.ready && !!this.shared.material;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.mesh) this.owner.dbufferMesh(this.mesh, false);
    this.mesh?.dispose(false, false);
    this.mesh = null;
    if (this.emissive) {
      this.emissive.mesh?.dispose(false, false);
      this.owner.release(this.emissive.key);
      this.emissive = null;
    }
    this.extra?.dispose();
    this.extra = null;
    this.count = 0;
    this.owner.release(this.key);
    this.owner.forget(this);
  }
}

const tmp = new Matrix();
const inv = new Matrix();
const NO_EDGES = new Float32Array(0);

/** What makes an alpha decal's material differ beyond its asset and texture (ADR 0785 §6.7), as text. */
function surfaceKey(look: DecalLook): string {
  const a = look.affects ?? DECAL_AFFECTS_ALL;
  return `|${a.albedo ? "a" : ""}${a.normal ? "n" : ""}${a.mask ? "m" : ""}|${look.normalBlend ?? 1}|${look.normalMap ?? ""}|${look.maskMap ?? ""}|${look.roughness ?? 1}|${look.metallic ?? 0}`;
}

/**
 * ADR 0785 §6.7: the built-in decal material's surface: its roughness and metalness, its normal map, and its mask map in
 * glTF order (R occlusion, G roughness, B metalness, Babylon's metallic texture read that way), both as data (linear).
 */
function builtInSurface(m: PBRMaterial, look: DecalLook, materials: BabylonMaterialLibrary): void {
  m.roughness = look.roughness ?? 1;
  m.metallic = look.metallic ?? 0;
  if (look.normalMap) {
    const apply = (t: Texture | null): void => {
      if (t) m.bumpTexture = t;
    };
    apply(materials.texture(look.normalMap, "graphData", apply, "surface"));
  }
  if (look.maskMap) {
    m.useAmbientOcclusionFromMetallicTextureRed = true;
    m.useRoughnessFromMetallicTextureGreen = true;
    m.useMetallnessFromMetallicTextureBlue = true;
    m.useRoughnessFromMetallicTextureAlpha = false;
    const apply = (t: Texture | null): void => {
      if (t) m.metallicTexture = t;
    };
    apply(materials.texture(look.maskMap, "graphData", apply, "surface"));
  }
}

/** The bottom and top edge fades (0..1 each) in one float: 10 bits each, whole numbers a 32-bit float holds exactly. */
function packEdges(bottom: number, top: number): number {
  const q = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 1023);
  return q(bottom) * 1024 + q(top);
}
