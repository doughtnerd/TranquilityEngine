/**
 * The terrain's splat material (ADR 0689 §2) on the Babylon backend: a PBR material with a material plugin on the
 * shared base (ADR 0225), so terrain takes the scene's lights, shadows, fog, probes and the frame graph's effects as any
 * PBR mesh does.
 *
 * - **Vertex** (`CUSTOM_VERTEX_UPDATE_POSITION`, before Babylon's instancing and motion-vector maths, so both see the
 *   lifted vertex): each patch is a thin instance whose matrix scales the unit grid to the patch (x, z), puts it at
 *   its corner and carries the skirt depth in its y scale. The vertex's terrain-local (x, z) gives its heightmap
 *   sample; the height comes from the heightmap texture (16 bits in two 8-bit channels, read unfiltered at the texel
 *   centre), so sculpting re-uploads a texture, never meshes. The normal comes from the heights one vertex step away
 *   on each side; it is handed to Babylon pre-scaled by the instance's scale, so Babylon's thin-instance normal
 *   transform gives the true normal. Skirt vertices (y = −1) drop by the skirt depth. One varying: the heightmap uv
 *   and the local (x, z).
 * - **Fragment** (just after the normal is final, `pbrInjection.ts`'s `albedoBlock`): up to eight layers weighed by
 *   the two splat maps, each weight scaled by the layer's height mask (albedo alpha) so taller detail shows through
 *   where layers meet; each layer's albedo (and normal map) sampled top-down from the local (x, z), or triplanar from
 *   the world position on slopes steeper than `triplanarAngle`. Layers whose weight is negligible are skipped, which
 *   is why the samples take explicit gradients (taken once, outside the branches). An explicit gradient ignores a
 *   sampler's bias, so the upscaler's mip bias (`mipBias.ts`, `mycoMipBias`, ADR 0780 §1.5) scales the gradients by
 *   2^bias instead, which moves the level of detail by the bias. The blended albedo replaces the
 *   surface albedo at `CUSTOM_FRAGMENT_UPDATE_ALPHA` (as water does).
 *
 * Layer textures live in two texture arrays (albedo with the mask in alpha, and normals), so eight layers cost four
 * fragment samplers with the splat maps. WGSL on WebGPU, GLSL on the WebGL2 fallback.
 *
 * A vertex-only variant (`vertexOnly`) is the shadow-depth material of `ShadowDepthWrapper`, so shadow maps draw the
 * lifted terrain.
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { MycoMaterialPlugin } from "../mycoMaterialPlugin";
import { pbrInjections } from "../pbrInjection";

/** The most layers the shader blends. */
export const TERRAIN_SHADER_LAYERS = 8;

/** @internal What the terrain material binds: shared by the surface material and its shadow-depth twin. */
export interface TerrainShaderState {
  /** sizeX, sizeZ (metres), height (metres), heightmap resolution. */
  readonly size: [number, number, number, number];
  /** Layer count, cos(triplanar angle), albedo array present (0/1), normal array present (0/1). */
  readonly info: [number, number, number, number];
  /** Per layer: linear tint rgb and tiling (metres a repeat). */
  readonly layers: [number, number, number, number][];
  heights: BaseTexture | null;
  splat0: BaseTexture | null;
  splat1: BaseTexture | null;
  albedo: BaseTexture | null;
  normal: BaseTexture | null;
}

const LAYER_UNIFORMS = Array.from({ length: TERRAIN_SHADER_LAYERS }, (_, i) => `mycoLayer${i}`);

// --- GLSL ---------------------------------------------------------------------------------------------------------

const GLSL_VERTEX_DEFS = `
uniform sampler2D mycoHeight;
varying vec4 vMycoTerrain;
float mycoTerrainH(vec2 g) {
  float last = mycoTerrainA.w - 1.0;
  vec2 uv = (clamp(g, vec2(0.0), vec2(last)) + 0.5) / mycoTerrainA.w;
  vec4 t = textureLod(mycoHeight, uv, 0.0);
  return (t.r * 65280.0 + t.g * 255.0) / 65535.0 * mycoTerrainA.z;
}`;

const GLSL_VERTEX = `
{
  vec2 mycoCell = mycoTerrainA.xy / (mycoTerrainA.w - 1.0);
  vec2 mycoLocal = vec2(world3.x + positionUpdated.x * world0.x, world3.z + positionUpdated.z * world2.z);
  vec2 mycoG = floor(mycoLocal / mycoCell + 0.5);
  float mycoStep = max(floor(world0.x / mycoCell.x / 32.0 + 0.5), 1.0);
  float mycoH = mycoTerrainH(mycoG);
  float mycoSkirt = positionUpdated.y < -0.5 ? 1.0 : 0.0;
  float mycoSy = max(world1.y, 1e-4);
  positionUpdated = vec3(positionUpdated.x, (mycoH - mycoSkirt * mycoSy) / mycoSy, positionUpdated.z);
#ifdef NORMAL
  float mycoHx0 = mycoTerrainH(mycoG - vec2(mycoStep, 0.0));
  float mycoHx1 = mycoTerrainH(mycoG + vec2(mycoStep, 0.0));
  float mycoHz0 = mycoTerrainH(mycoG - vec2(0.0, mycoStep));
  float mycoHz1 = mycoTerrainH(mycoG + vec2(0.0, mycoStep));
  vec3 mycoN = normalize(vec3((mycoHx0 - mycoHx1) / (2.0 * mycoStep * mycoCell.x), 1.0, (mycoHz0 - mycoHz1) / (2.0 * mycoStep * mycoCell.y)));
  normalUpdated = vec3(mycoN.x * world0.x, mycoN.y * mycoSy, mycoN.z * world2.z);
#endif
  vMycoTerrain = vec4(mycoG / (mycoTerrainA.w - 1.0), mycoLocal);
}`;

const GLSL_FRAGMENT_DEFS = `
uniform sampler2D mycoSplat0;
uniform sampler2D mycoSplat1;
uniform highp sampler2DArray mycoAlbedo;
uniform highp sampler2DArray mycoNormal;
varying vec4 vMycoTerrain;`;

const GLSL_FRAGMENT = `
vec3 mycoTerrainAlbedo = vec3(0.0);
{
  vec4 mycoS0 = texture(mycoSplat0, vMycoTerrain.xy);
  vec4 mycoS1 = texture(mycoSplat1, vMycoTerrain.xy);
  float mycoW[8] = float[8](mycoS0.r, mycoS0.g, mycoS0.b, mycoS0.a, mycoS1.r, mycoS1.g, mycoS1.b, mycoS1.a);
  vec4 mycoL[8] = vec4[8](mycoLayer0, mycoLayer1, mycoLayer2, mycoLayer3, mycoLayer4, mycoLayer5, mycoLayer6, mycoLayer7);
  vec2 mycoP = vMycoTerrain.zw;
  vec2 mycoPdx = dFdx(mycoP), mycoPdy = dFdy(mycoP);
  vec3 mycoWp = vPositionW;
  vec3 mycoWdx = dFdx(mycoWp), mycoWdy = dFdy(mycoWp);
#ifdef MYCO_MIP_BIAS
  float mycoGrad = exp2(mycoMipBias);
  mycoPdx *= mycoGrad; mycoPdy *= mycoGrad; mycoWdx *= mycoGrad; mycoWdy *= mycoGrad;
#endif
  vec3 mycoN0 = normalize(normalW);
  float mycoTri = smoothstep(mycoTerrainB.y + 0.05, mycoTerrainB.y - 0.05, abs(mycoN0.y));
  vec3 mycoBw = pow(abs(mycoN0), vec3(4.0));
  mycoBw = mycoBw / max(mycoBw.x + mycoBw.y + mycoBw.z, 1e-4);
  vec3 mycoSum = vec3(0.0);
  vec2 mycoNt = vec2(0.0);
  float mycoTotal = 0.0;
  int mycoCount = int(mycoTerrainB.x + 0.5);
  for (int i = 0; i < 8; i++) {
    if (i >= mycoCount) { break; }
    float w = mycoW[i];
    if (w < 0.004) { continue; }
    float k = 1.0 / max(mycoL[i].w, 1e-3);
    float layer = float(i);
    vec4 top = textureGrad(mycoAlbedo, vec3(mycoP * k, layer), mycoPdx * k, mycoPdy * k);
    vec4 col = top;
    if (mycoTri > 0.0) {
      vec4 ax = textureGrad(mycoAlbedo, vec3(mycoWp.zy * k, layer), mycoWdx.zy * k, mycoWdy.zy * k);
      vec4 ay = textureGrad(mycoAlbedo, vec3(mycoWp.xz * k, layer), mycoWdx.xz * k, mycoWdy.xz * k);
      vec4 az = textureGrad(mycoAlbedo, vec3(mycoWp.xy * k, layer), mycoWdx.xy * k, mycoWdy.xy * k);
      col = mix(top, ax * mycoBw.x + ay * mycoBw.y + az * mycoBw.z, mycoTri);
    }
    vec3 albedo = mycoTerrainB.z > 0.5 ? pow(col.rgb, vec3(2.2)) * mycoL[i].rgb : mycoL[i].rgb;
    float mask = mycoTerrainB.z > 0.5 ? col.a : 0.5;
    float wh = w * (mask + 0.05);
    mycoSum += albedo * wh;
    if (mycoTerrainB.w > 0.5) {
      vec2 nt = textureGrad(mycoNormal, vec3(mycoP * k, layer), mycoPdx * k, mycoPdy * k).xy * 2.0 - 1.0;
      mycoNt += nt * wh * (1.0 - mycoTri);
    }
    mycoTotal += wh;
  }
  mycoTerrainAlbedo = mycoTotal > 0.0 ? mycoSum / mycoTotal : mycoLayer0.rgb;
  if (mycoTotal > 0.0 && mycoTerrainB.w > 0.5) {
    vec2 nt = mycoNt / mycoTotal;
    normalW = normalize(mycoN0 + vec3(nt.x, 0.0, nt.y));
  }
}`;

// --- WGSL ---------------------------------------------------------------------------------------------------------

const WGSL_VERTEX_DEFS = `
var mycoHeightSampler: sampler;
var mycoHeight: texture_2d<f32>;
varying vMycoTerrain: vec4f;
fn mycoTerrainH(g: vec2f) -> f32 {
  let last = uniforms.mycoTerrainA.w - 1.0;
  let uv = (clamp(g, vec2f(0.0), vec2f(last)) + 0.5) / uniforms.mycoTerrainA.w;
  let t = textureSampleLevel(mycoHeight, mycoHeightSampler, uv, 0.0);
  return (t.r * 65280.0 + t.g * 255.0) / 65535.0 * uniforms.mycoTerrainA.z;
}`;

const WGSL_VERTEX = `
{
  let mycoCell = uniforms.mycoTerrainA.xy / (uniforms.mycoTerrainA.w - 1.0);
  let mycoW0 = vertexInputs.world0;
  let mycoW1 = vertexInputs.world1;
  let mycoW2 = vertexInputs.world2;
  let mycoW3 = vertexInputs.world3;
  let mycoLocal = vec2f(mycoW3.x + positionUpdated.x * mycoW0.x, mycoW3.z + positionUpdated.z * mycoW2.z);
  let mycoG = floor(mycoLocal / mycoCell + 0.5);
  let mycoStep = max(floor(mycoW0.x / mycoCell.x / 32.0 + 0.5), 1.0);
  let mycoH = mycoTerrainH(mycoG);
  let mycoSkirt = select(0.0, 1.0, positionUpdated.y < -0.5);
  let mycoSy = max(mycoW1.y, 1e-4);
  positionUpdated = vec3f(positionUpdated.x, (mycoH - mycoSkirt * mycoSy) / mycoSy, positionUpdated.z);
#ifdef NORMAL
  let mycoHx0 = mycoTerrainH(mycoG - vec2f(mycoStep, 0.0));
  let mycoHx1 = mycoTerrainH(mycoG + vec2f(mycoStep, 0.0));
  let mycoHz0 = mycoTerrainH(mycoG - vec2f(0.0, mycoStep));
  let mycoHz1 = mycoTerrainH(mycoG + vec2f(0.0, mycoStep));
  let mycoN = normalize(vec3f((mycoHx0 - mycoHx1) / (2.0 * mycoStep * mycoCell.x), 1.0, (mycoHz0 - mycoHz1) / (2.0 * mycoStep * mycoCell.y)));
  normalUpdated = vec3f(mycoN.x * mycoW0.x, mycoN.y * mycoSy, mycoN.z * mycoW2.z);
#endif
  vertexOutputs.vMycoTerrain = vec4f(mycoG / (uniforms.mycoTerrainA.w - 1.0), mycoLocal);
}`;

const WGSL_FRAGMENT_DEFS = `
var mycoSplat0Sampler: sampler;
var mycoSplat0: texture_2d<f32>;
var mycoSplat1Sampler: sampler;
var mycoSplat1: texture_2d<f32>;
var mycoAlbedoSampler: sampler;
var mycoAlbedo: texture_2d_array<f32>;
var mycoNormalSampler: sampler;
var mycoNormal: texture_2d_array<f32>;
varying vMycoTerrain: vec4f;`;

const WGSL_FRAGMENT = `
var mycoTerrainAlbedo: vec3f = vec3f(0.0);
{
  let mycoUv = fragmentInputs.vMycoTerrain.xy;
  let mycoS0 = textureSample(mycoSplat0, mycoSplat0Sampler, mycoUv);
  let mycoS1 = textureSample(mycoSplat1, mycoSplat1Sampler, mycoUv);
  var mycoW = array<f32, 8>(mycoS0.r, mycoS0.g, mycoS0.b, mycoS0.a, mycoS1.r, mycoS1.g, mycoS1.b, mycoS1.a);
  var mycoL = array<vec4f, 8>(uniforms.mycoLayer0, uniforms.mycoLayer1, uniforms.mycoLayer2, uniforms.mycoLayer3, uniforms.mycoLayer4, uniforms.mycoLayer5, uniforms.mycoLayer6, uniforms.mycoLayer7);
  let mycoP = fragmentInputs.vMycoTerrain.zw;
#ifdef MYCO_MIP_BIAS
  let mycoGrad = exp2(uniforms.mycoMipBias);
#else
  let mycoGrad = 1.0;
#endif
  let mycoPdx = dpdx(mycoP) * mycoGrad;
  let mycoPdy = dpdy(mycoP) * mycoGrad;
  let mycoWp = fragmentInputs.vPositionW;
  let mycoWdx = dpdx(mycoWp) * mycoGrad;
  let mycoWdy = dpdy(mycoWp) * mycoGrad;
  let mycoN0 = normalize(normalW);
  let mycoTri = smoothstep(uniforms.mycoTerrainB.y + 0.05, uniforms.mycoTerrainB.y - 0.05, abs(mycoN0.y));
  var mycoBw = pow(abs(mycoN0), vec3f(4.0));
  mycoBw = mycoBw / max(mycoBw.x + mycoBw.y + mycoBw.z, 1e-4);
  var mycoSum = vec3f(0.0);
  var mycoNt = vec2f(0.0);
  var mycoTotal = 0.0;
  let mycoCount = i32(uniforms.mycoTerrainB.x + 0.5);
  for (var i = 0; i < 8; i++) {
    if (i >= mycoCount) { break; }
    let w = mycoW[i];
    if (w < 0.004) { continue; }
    let k = 1.0 / max(mycoL[i].w, 1e-3);
    let top = textureSampleGrad(mycoAlbedo, mycoAlbedoSampler, mycoP * k, i, mycoPdx * k, mycoPdy * k);
    var col = top;
    if (mycoTri > 0.0) {
      let ax = textureSampleGrad(mycoAlbedo, mycoAlbedoSampler, mycoWp.zy * k, i, mycoWdx.zy * k, mycoWdy.zy * k);
      let ay = textureSampleGrad(mycoAlbedo, mycoAlbedoSampler, mycoWp.xz * k, i, mycoWdx.xz * k, mycoWdy.xz * k);
      let az = textureSampleGrad(mycoAlbedo, mycoAlbedoSampler, mycoWp.xy * k, i, mycoWdx.xy * k, mycoWdy.xy * k);
      col = mix(top, ax * mycoBw.x + ay * mycoBw.y + az * mycoBw.z, mycoTri);
    }
    let hasAlbedo = uniforms.mycoTerrainB.z > 0.5;
    let albedo = select(mycoL[i].rgb, pow(col.rgb, vec3f(2.2)) * mycoL[i].rgb, hasAlbedo);
    let mask = select(0.5, col.a, hasAlbedo);
    let wh = w * (mask + 0.05);
    mycoSum = mycoSum + albedo * wh;
    if (uniforms.mycoTerrainB.w > 0.5) {
      let nt = textureSampleGrad(mycoNormal, mycoNormalSampler, mycoP * k, i, mycoPdx * k, mycoPdy * k).xy * 2.0 - 1.0;
      mycoNt = mycoNt + nt * wh * (1.0 - mycoTri);
    }
    mycoTotal = mycoTotal + wh;
  }
  mycoTerrainAlbedo = select(uniforms.mycoLayer0.rgb, mycoSum / max(mycoTotal, 1e-6), mycoTotal > 0.0);
  if (mycoTotal > 0.0 && uniforms.mycoTerrainB.w > 0.5) {
    let nt = mycoNt / mycoTotal;
    normalW = normalize(mycoN0 + vec3f(nt.x, 0.0, nt.y));
  }
}`;

/** The terrain plugin's code at Babylon's PBR injection points. */
function terrainCustomCode(shaderType: string, language: ShaderLanguage, vertexOnly: boolean): { [point: string]: string } | null {
  const glsl = language === ShaderLanguage.GLSL;
  if (shaderType === "vertex") {
    return {
      CUSTOM_VERTEX_DEFINITIONS: glsl ? GLSL_VERTEX_DEFS : WGSL_VERTEX_DEFS,
      CUSTOM_VERTEX_UPDATE_POSITION: glsl ? GLSL_VERTEX : WGSL_VERTEX,
    };
  }
  if (vertexOnly) return glsl ? { CUSTOM_FRAGMENT_DEFINITIONS: "varying vec4 vMycoTerrain;" } : { CUSTOM_FRAGMENT_DEFINITIONS: "varying vMycoTerrain: vec4f;" };
  return {
    CUSTOM_FRAGMENT_DEFINITIONS: glsl ? GLSL_FRAGMENT_DEFS : WGSL_FRAGMENT_DEFS,
    ...pbrInjections(glsl ? "glsl" : "wgsl", "fragment", { albedoBlock: glsl ? GLSL_FRAGMENT : WGSL_FRAGMENT }),
    CUSTOM_FRAGMENT_UPDATE_ALPHA: "surfaceAlbedo = mycoTerrainAlbedo;",
  };
}

/** @internal The material plugin carrying the terrain shader (on the surface material, or vertex-only on its shadow-depth twin). */
export class TerrainMaterialPlugin extends MycoMaterialPlugin {
  constructor(
    material: PBRMaterial,
    private readonly state: TerrainShaderState,
    private readonly vertexOnly = false,
  ) {
    super(material, vertexOnly ? "MycoTerrainDepth" : "MycoTerrain", 200, vertexOnly ? { MYCO_TERRAIN_DEPTH: true } : { MYCO_TERRAIN: true });
    this.register();
  }

  override getClassName(): string {
    return "TerrainMaterialPlugin";
  }

  /** ADR 0735: the terrain's own size, layers and maps. */
  override keptValues(put: (value: unknown) => void): void {
    const s = this.state;
    for (const v of s.size) put(v);
    for (const v of s.info) put(v);
    for (const l of s.layers) for (const v of l) put(v);
    for (const t of [s.heights, s.splat0, s.splat1, s.albedo, s.normal]) {
      put(t);
      put(t?._texture);
    }
  }

  override getUniforms(): { ubo: { name: string; size: number; type: string }[] } {
    return { ubo: ["mycoTerrainA", "mycoTerrainB", ...LAYER_UNIFORMS].map((name) => ({ name, size: 4, type: "vec4" })) };
  }

  override getSamplers(samplers: string[]): void {
    samplers.push("mycoHeight");
    if (!this.vertexOnly) samplers.push("mycoSplat0", "mycoSplat1", "mycoAlbedo", "mycoNormal");
  }

  override isReadyForSubMesh(): boolean {
    const s = this.state;
    return !!s.heights && (this.vertexOnly || (!!s.splat0 && !!s.splat1 && !!s.albedo && !!s.normal));
  }

  override bindForSubMesh(ubo: UniformBuffer, _scene: Scene, _engine: AbstractEngine, _subMesh: SubMesh): void {
    const s = this.state;
    ubo.updateFloat4("mycoTerrainA", s.size[0], s.size[1], s.size[2], s.size[3]);
    ubo.updateFloat4("mycoTerrainB", s.info[0], s.info[1], s.info[2], s.info[3]);
    for (let i = 0; i < TERRAIN_SHADER_LAYERS; i++) {
      const l = s.layers[i] ?? s.layers[0] ?? [0.5, 0.5, 0.5, 10];
      ubo.updateFloat4(LAYER_UNIFORMS[i]!, l[0], l[1], l[2], l[3]);
    }
    if (s.heights) ubo.setTexture("mycoHeight", s.heights);
    if (this.vertexOnly) return;
    if (s.splat0) ubo.setTexture("mycoSplat0", s.splat0);
    if (s.splat1) ubo.setTexture("mycoSplat1", s.splat1);
    if (s.albedo) ubo.setTexture("mycoAlbedo", s.albedo);
    if (s.normal) ubo.setTexture("mycoNormal", s.normal);
  }

  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    return shaderLanguage === ShaderLanguage.WGSL || shaderLanguage === ShaderLanguage.GLSL ? terrainCustomCode(shaderType, shaderLanguage, this.vertexOnly) : null;
  }
}
