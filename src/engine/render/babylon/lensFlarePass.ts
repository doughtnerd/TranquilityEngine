/**
 * Data-driven lens flares on the Babylon backend (ADR 0785 §4.2, HDRP's Lens Flare (SRP)): the per-camera layout
 * (`LensFlareView`) and the draw (`FrameGraphLensFlareTask`).
 *
 * **Layout, each frame** (`LensFlareView.update`, on the CPU, allocation-free): each scene flare (`FlareSource`, from the
 * `postFeatures.ts` feature) is projected through the camera; a directional light's sits at infinity along the light.
 * Lights behind the camera, off screen without `allowOffScreen`, or faded out (`lensFlareFade`, the spot's cone with
 * `attenuationByLightShape`) draw nothing. The rest get their occlusion test (`lensFlareOcclusion.ts`'s data) and their
 * elements' copies (`layoutFlareElement`), four RGBA texels a copy in a float data texture:
 * 1. NDC x, y (rectilinear; Panini's forward map is applied in `prepare`, after the Panini pass's update), size (half the
 *    quad's height in NDC: the element's share of the screen's height), rotation (radians);
 * 2. colour (linear: tint × element and flare intensity × fades × the light's colour where `modulateByLightColor`), and the
 *    flare's occlusion slot;
 * 3. shape code (`LENS_FLARE_SHAPE_CODE`), aspect, edge falloff, the light's illuminance at the camera (−1: no light);
 * 4. polygon sides and roundness.
 * Procedural copies come first, then the `image` copies grouped by texture, so each texture is one more instanced draw.
 *
 * **Draw** (`FrameGraphLensFlareTask`): instanced quads (one instance a copy, Babylon's full-screen quad as the corners),
 * additive into the HDR image after Panini and before bloom, so flares bloom. The vertex shader reads the copy's texels,
 * its flare's occlusion texel (0 collapses the quad: no readback) and the exposure, and scales the colour by
 * `min(1, illuminance × exposure)` (the light's pre-exposed brightness, ADR 0707: a dim light doesn't flare and none is
 * brighter than authored), then divides by the exposure, since the image it adds to is not yet exposed. The fragment
 * shader draws the shape's signed-distance coverage (`render/lensFlare.ts`'s KSL) or the image. Without Panini the draw
 * copies its input into its own target first; after Panini it adds into Panini's target, which nothing else reads.
 *
 * Not public API (ADR 0010).
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphRenderContext } from "@babylonjs/core/FrameGraph/frameGraphRenderContext.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { EffectRenderer, EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { LensFlare } from "../components";
import { LENS_FLARE_COPY_FLOATS, LENS_FLARE_KSL, LENS_FLARE_MAX_COUNT, LENS_FLARE_MAX_PER_CAMERA, LENS_FLARE_SHAPE_CODE, LENS_FLARE_SHAPES_SOURCE, layoutFlareElement, lensFlareFade, type LensFlareFades } from "../lensFlare";
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import type { LensFlareAsset } from "../../scene/lensFlare";
import type { AdaptedEv } from "./autoExposure";
import { occlusionBlend, type FrameGraphLensFlareOcclusionTask } from "./lensFlareOcclusion";

/** The copies a camera draws at most (the data texture's capacity). */
export const LENS_FLARE_MAX_COPIES = 1024;
/** Texels a copy takes in the data texture. */
const TEXELS = 4;
/** The data texture's width in texels (`flareInfo.x`); its height is what `LENS_FLARE_MAX_COPIES` needs. */
const DATA_WIDTH = 256;
const DATA_HEIGHT = (LENS_FLARE_MAX_COPIES * TEXELS) / DATA_WIDTH;
/** Distinct `image` textures a camera draws in a frame (each one instanced draw); more are skipped. */
const MAX_IMAGES = 8;

/**
 * One scene flare this frame, as the feature (`postFeatures.ts`) gathers it: the component, its asset, where its light
 * is and what it is. Kept and refilled; read by every camera's `LensFlareView`.
 */
export interface FlareSource {
  flare: LensFlare;
  asset: LensFlareAsset;
  /** The `image` elements' textures (null while loading, or for other types), by element. */
  images: (BaseTexture | null)[];
  /** The occlusion slot, 0–63, stable while the flare lives. */
  slot: number;
  /** The slot is new this frame (its occlusion starts afresh). */
  fresh: boolean;
  /** World position of the node. */
  x: number;
  y: number;
  z: number;
  /** Direction the light shines (the node's +Z), unit length. */
  dx: number;
  dy: number;
  dz: number;
  /** The light: none (a flare on a plain node), directional (at infinity, against `d`), local (point, area), or spot. */
  light: "none" | "directional" | "local" | "spot" | "area";
  /** The light's colour (linear) and its intensity in the shader's units (lux, candela). */
  r: number;
  g: number;
  b: number;
  intensity: number;
  /** Spot only: cosines of the cone's outer and inner angles. */
  cosOuter: number;
  cosInner: number;
}

/** The vertex and fragment shaders' KSL (ADR 0250). */
export const LENS_FLARE_VERTEX_SOURCE: ShaderSource = shaderSource(/* KSL */ `
TEXTURE2D(flareCopies);
TEXTURE2D(flareOcclusion);
TEXTURE2D(flareExposure);
// flareInfo: the copies texture's width and height in texels, the screen's aspect (width / height), the first copy of this draw
UNIFORM(KV4, flareInfo);
// flareExposureInfo: the exposure the finish pass applies (with automatic exposure, its compensation), automatic exposure on (0/1)
UNIFORM(KV4, flareExposureInfo);

FN(KV4, mycoFlareFetch, KF copy, KF k) {
  VAR(KF, index) = copy * ${TEXELS}.0 + k;
  VAR(KF, w) = UNI(flareInfo).x;
  VAR(KF, row) = floor(index / w);
  VAR(KF, col) = index - row * w;
  return KTEX(flareCopies, KV2((col + 0.5) / w, (row + 0.5) / UNI(flareInfo).y));
}

FN(KF, ${LENS_FLARE_KSL.occlusion}, KU index) {
  return KTEX(flareOcclusion, KV2((KF(index) + 0.5) / ${LENS_FLARE_MAX_PER_CAMERA}.0, 0.5)).x;
}

FN(KF, mycoFlareExposure) {
  VAR(KF, ev) = KTEX(flareExposure, KV2(0.5, 0.5)).x;
  return max(UNI(flareExposureInfo).x * select(1.0, 1.0 / (1.2 * exp2(ev)), UNI(flareExposureInfo).y > 0.5), 0.000000001);
}

// The copy's colour, unexposed: its texel's colour by its flare's occlusion and min(1, illuminance x exposure), over the exposure.
FN(KV3, mycoFlareColor, KF copy) {
  VAR(KV4, tint) = mycoFlareFetch(copy, 1.0);
  VAR(KF, lum) = mycoFlareFetch(copy, 2.0).w;
  VAR(KF, exposure) = mycoFlareExposure();
  VAR(KF, light) = select(min(lum * exposure, 1.0), 1.0, lum < 0.0);
  VAR(KF, seen) = ${LENS_FLARE_KSL.occlusion}(KU(max(tint.w, 0.0) + 0.5));
  return tint.xyz * (seen * light / exposure);
}

// The shape's code, edge falloff, polygon sides and roundness (render/lensFlare.ts's mycoFlareShape).
FN(KV4, mycoFlareShapeOf, KF copy) {
  VAR(KV4, a) = mycoFlareFetch(copy, 2.0);
  VAR(KV4, b) = mycoFlareFetch(copy, 3.0);
  return KV4(a.x, a.z, b.x, b.y);
}

// The quad's corner (-1..1) in clip space; a copy whose colour is 0 (hidden) collapses off screen.
FN(KV4, mycoFlareVertex, KV2 corner, KF copy, KV3 color) {
  if (max(color.x, max(color.y, color.z)) <= 0.0) { return KV4(2.0, 2.0, 2.0, 1.0); }
  VAR(KV4, place) = mycoFlareFetch(copy, 0.0);
  VAR(KF, aspect) = mycoFlareFetch(copy, 2.0).y;
  VAR(KV2, local) = corner * KV2(aspect, 1.0) * place.z;
  VAR(KF, c) = cos(place.w);
  VAR(KF, s) = sin(place.w);
  VAR(KV2, turned) = KV2(local.x * c - local.y * s, local.x * s + local.y * c);
  return KV4(place.x + turned.x / max(UNI(flareInfo).z, 0.0001), place.y + turned.y, 0.0, 1.0);
}
`);

/** The fragment shader's KSL: the shapes and the image (the image's RGB by its alpha). */
export const LENS_FLARE_FRAGMENT_SOURCE: ShaderSource = shaderSource(
  LENS_FLARE_SHAPES_SOURCE,
  /* KSL */ `
TEXTURE2D(flareImage);

FN(KV4, mycoFlareFragment, KV2 local, KV3 color, KV4 shape) {
  if (floor(shape.x + 0.5) == 0.0) {
    VAR(KV4, image) = KTEX(flareImage, local * 0.5 + KV2(0.5, 0.5));
    return KV4(color * image.xyz * image.w, 1.0);
  }
  return KV4(color * mycoFlareShape(local, shape), 1.0);
}
`,
);

/** The draw's name in the shader store, its uniforms and textures. */
export const LENS_FLARE_SHADER = Object.freeze({
  name: "mycoLensFlare",
  uniforms: Object.freeze(["flareInfo", "flareExposureInfo"]),
  samplers: Object.freeze(["flareCopies", "flareOcclusion", "flareExposure", "flareImage"]),
});

function register(): void {
  const n = LENS_FLARE_SHADER.name;
  if (ShaderStore.ShadersStore[`${n}VertexShader`]) return;
  ShaderStore.ShadersStore[`${n}VertexShader`] = `precision highp float;
attribute vec2 position;
varying vec2 vLocal;
varying vec3 vColor;
varying vec4 vShape;
${LENS_FLARE_VERTEX_SOURCE.text("glsl")}
void main(void) {
  float copy = flareInfo.w + float(gl_InstanceID);
  vec3 color = mycoFlareColor(copy);
  vLocal = position;
  vColor = color;
  vShape = mycoFlareShapeOf(copy);
  gl_Position = mycoFlareVertex(position, copy, color);
}
`;
  ShaderStore.ShadersStore[`${n}PixelShader`] = `precision highp float;
varying vec2 vLocal;
varying vec3 vColor;
varying vec4 vShape;
${LENS_FLARE_FRAGMENT_SOURCE.text("glsl")}
void main(void) {
  gl_FragColor = mycoFlareFragment(vLocal, vColor, vShape);
}
`;
  ShaderStore.ShadersStoreWGSL[`${n}VertexShader`] = `attribute position: vec2f;
varying vLocal: vec2f;
varying vColor: vec3f;
varying vShape: vec4f;
${LENS_FLARE_VERTEX_SOURCE.text("wgsl")}
@vertex
fn main(input: VertexInputs) -> FragmentInputs {
  let copy = uniforms.flareInfo.w + f32(vertexInputs.instanceIndex);
  let color = mycoFlareColor(copy);
  vertexOutputs.vLocal = vertexInputs.position;
  vertexOutputs.vColor = color;
  vertexOutputs.vShape = mycoFlareShapeOf(copy);
  vertexOutputs.position = mycoFlareVertex(vertexInputs.position, copy, color);
}
`;
  ShaderStore.ShadersStoreWGSL[`${n}PixelShader`] = `varying vLocal: vec2f;
varying vColor: vec3f;
varying vShape: vec4f;
${LENS_FLARE_FRAGMENT_SOURCE.text("wgsl")}
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  fragmentOutputs.color = mycoFlareFragment(fragmentInputs.vLocal, fragmentInputs.vColor, fragmentInputs.vShape);
}
`;
}
register();

/** Scratch for one element's copies (`layoutFlareElement`). */
const LAYOUT = new Float32Array(LENS_FLARE_MAX_COUNT * LENS_FLARE_COPY_FLOATS);
/** Scratch for a flare's fades, read by `lensFlareFade`. */
const FADES: { distanceFade: [number, number]; screenEdgeFade: number } = { distanceFade: [0, 0], screenEdgeFade: 0 };
const TRANSFORM = new Float64Array(16);

/** One instanced draw: copies `first` to `first + count`, with `texture` for `image` copies (null: procedural). */
interface Batch {
  first: number;
  count: number;
  texture: BaseTexture | null;
}

/**
 * One camera's flares this frame: the occlusion task's data and the draw's copies, filled by `update` and finished by
 * `prepare`. Allocation-free per frame.
 */
export class LensFlareView {
  /** Four texels a copy (see the head of this file). */
  readonly copies = new Float32Array(DATA_WIDTH * DATA_HEIGHT * 4);
  /** Copies laid out this frame. */
  count = 0;
  /** This frame's draws (the first `batchCount`). */
  readonly batches: Batch[] = Array.from({ length: MAX_IMAGES + 1 }, () => ({ first: 0, count: 0, texture: null }));
  batchCount = 0;
  private readonly images: (BaseTexture | null)[] = new Array<BaseTexture | null>(MAX_IMAGES).fill(null);

  constructor(readonly occlusion: FrameGraphLensFlareOcclusionTask | null) {}

  /**
   * Lay out the first `count` of `sources` for `camera`: fill the occlusion task's data (and its blend after `dt`
   * seconds, or none on a `cut`) and the copies (rectilinear).
   */
  update(camera: TargetCamera, sources: readonly FlareSource[], count: number, dt: number, cut = false): void {
    const occ = this.occlusion;
    const data = occ?.data ?? null;
    if (data) data.fill(0);
    // ADR 0821: on a camera cut the share seen is this frame's alone; last frame's was another shot's.
    if (occ) occ.blend = cut ? 1 : occlusionBlend(dt);
    this.count = 0;
    this.batchCount = 0;
    let images = 0;
    // The view and projection first: each is brought up to date if the camera moved; the product reads both as cached.
    const v = camera.getViewMatrix().m;
    const p = camera.getProjectionMatrix().m;
    const m = camera.getTransformationMatrix().m;
    for (let k = 0; k < 16; k++) TRANSFORM[k] = m[k]!;
    const eye = camera.globalPosition;
    const far = camera.maxZ > 0 ? camera.maxZ : 1e6;
    const procedural = this.batches[0]!;
    procedural.first = 0;
    procedural.texture = null;
    for (let i = 0; i < count; i++) {
      const s = sources[i]!;
      if (!placed(s, eye)) continue;
      const f = s.flare;
      const directional = s.light === "directional";
      // The occlusion test: the disc's centre and radius in whole-view UV, at the light's depth moved toward the camera.
      const slot = s.slot;
      if (data && slot >= 0 && slot < LENS_FLARE_MAX_PER_CAMERA) {
        const viewZ = directional ? far : v[2]! * s.x + v[6]! * s.y + v[10]! * s.z + v[14]!;
        const depth = directional ? far * 0.999 : Math.min(viewZ - Math.max(0, f.occlusionOffset), far * 0.999);
        // A directional light's radius is an angle (radians); a local light's is metres at its depth.
        const radius = Math.max(0, f.occlusionRadius) / (directional ? 1 : Math.max(viewZ, 1e-3));
        const o = slot * 4;
        const row = LENS_FLARE_MAX_PER_CAMERA * 4;
        data[o] = PLACE.x * 0.5 + 0.5;
        data[o + 1] = PLACE.y * 0.5 + 0.5;
        data[o + 2] = depth;
        data[o + 3] = f.occlusion ? 2 : 1;
        data[row + o] = radius * p[0]! * 0.5;
        data[row + o + 1] = radius * p[5]! * 0.5;
        data[row + o + 2] = Math.min(64, Math.max(1, Math.round(f.occlusionSamples)));
        data[row + o + 3] = f.allowOffScreen ? 1 : 0;
        data[2 * row + o] = s.fresh ? 1 : 0;
      }
      const elements = s.asset.elements;
      // Procedural elements now; images are gathered by texture below.
      for (let e = 0; e < elements.length; e++) {
        const el = elements[e]!;
        if (el.type === "image") {
          const t = s.images[e] ?? null;
          if (t && images < MAX_IMAGES && this.images.indexOf(t) < 0) this.images[images++] = t;
          continue;
        }
        this.layout(s, e);
      }
    }
    procedural.count = this.count;
    this.batchCount = procedural.count > 0 ? 1 : 0;
    for (let t = 0; t < images; t++) {
      const texture = this.images[t]!;
      const first = this.count;
      for (let i = 0; i < count; i++) {
        const s = sources[i]!;
        if (!placed(s, eye)) continue;
        for (let e = 0; e < s.asset.elements.length; e++) {
          if (s.asset.elements[e]!.type === "image" && s.images[e] === texture) this.layout(s, e);
        }
      }
      if (this.count > first) {
        const b = this.batches[this.batchCount++]!;
        b.first = first;
        b.count = this.count - first;
        b.texture = texture;
      }
      this.images[t] = null;
    }
    this.occlusion?.upload();
  }

  /** Write element `e` of `s`'s copies (as many as fit), where `placed` put it (`PLACE`). */
  private layout(s: FlareSource, e: number): void {
    const f = s.flare;
    const el = s.asset.elements[e]!;
    const slot = s.slot;
    const lum = PLACE.lum;
    const n = layoutFlareElement(el, PLACE.x, PLACE.y, Math.max(0, f.scale) * scaleAt(f, PLACE.distance), LAYOUT, 0);
    const k = Math.max(0, f.intensity) * Math.max(0, el.intensity) * PLACE.fade;
    const modulate = el.modulateByLightColor && s.light !== "none";
    const r = toLinear(el.tint.r) * k * (modulate ? s.r : 1);
    const g = toLinear(el.tint.g) * k * (modulate ? s.g : 1);
    const b = toLinear(el.tint.b) * k * (modulate ? s.b : 1);
    const code = LENS_FLARE_SHAPE_CODE[el.type];
    const out = this.copies;
    for (let c = 0; c < n && this.count < LENS_FLARE_MAX_COPIES; c++) {
      const o = this.count * TEXELS * 4;
      const l = c * LENS_FLARE_COPY_FLOATS;
      out[o] = LAYOUT[l]!;
      out[o + 1] = LAYOUT[l + 1]!;
      out[o + 2] = LAYOUT[l + 2]!;
      out[o + 3] = LAYOUT[l + 3]!;
      out[o + 4] = r;
      out[o + 5] = g;
      out[o + 6] = b;
      out[o + 7] = slot;
      out[o + 8] = code;
      out[o + 9] = el.aspect;
      out[o + 10] = el.edgeFalloff;
      out[o + 11] = lum;
      out[o + 12] = el.sides;
      out[o + 13] = el.roundness;
      out[o + 14] = 0;
      out[o + 15] = 0;
      this.count++;
    }
  }

  /** After the Panini pass's update: its forward map over every copy's position (`forward`, null without Panini). */
  prepare(forward: ((x: number, y: number, out: number[]) => void) | null): void {
    if (!forward) return;
    const out = this.copies;
    for (let c = 0; c < this.count; c++) {
      const o = c * TEXELS * 4;
      forward(out[o]!, out[o + 1]!, MAPPED);
      out[o] = MAPPED[0]!;
      out[o + 1] = MAPPED[1]!;
    }
  }
}

/** Where the last flare `placed` lands: NDC, distance from the camera, fades, the light's illuminance at the camera (−1: none). */
const PLACE = { x: 0, y: 0, distance: 0, fade: 0, lum: -1 };
const MAPPED = [0, 0];

/**
 * Where `s` lands for the camera whose view-projection is in `TRANSFORM` and whose eye is `eye`, into `PLACE`; false: it
 * draws nothing (behind the camera, off screen without `allowOffScreen`, or faded out).
 */
function placed(s: FlareSource, eye: { readonly x: number; readonly y: number; readonly z: number }): boolean {
  const f = s.flare;
  const directional = s.light === "directional";
  // Clip position: a directional light's flare at infinity toward the light (against its direction, w = 0).
  const px = directional ? -s.dx : s.x, py = directional ? -s.dy : s.y, pz = directional ? -s.dz : s.z, pw = directional ? 0 : 1;
  const cw = TRANSFORM[3]! * px + TRANSFORM[7]! * py + TRANSFORM[11]! * pz + TRANSFORM[15]! * pw;
  if (!(cw > 1e-6)) return false;
  const ndcX = (TRANSFORM[0]! * px + TRANSFORM[4]! * py + TRANSFORM[8]! * pz + TRANSFORM[12]! * pw) / cw;
  const ndcY = (TRANSFORM[1]! * px + TRANSFORM[5]! * py + TRANSFORM[9]! * pz + TRANSFORM[13]! * pw) / cw;
  if ((ndcX < -1 || ndcX > 1 || ndcY < -1 || ndcY > 1) && !f.allowOffScreen) return false;
  const ex = s.x - eye.x, ey = s.y - eye.y, ez = s.z - eye.z;
  const distance = directional ? 0 : Math.sqrt(ex * ex + ey * ey + ez * ez);
  FADES.distanceFade[0] = f.distanceFade.x;
  FADES.distanceFade[1] = f.distanceFade.y;
  FADES.screenEdgeFade = Math.max(0, f.screenEdgeFade);
  let fade = lensFlareFade(FADES as LensFlareFades, distance, ndcX, ndcY);
  if (f.attenuationByLightShape) fade *= shapeAttenuation(s, ex, ey, ez, distance);
  if (!(fade > 0)) return false;
  PLACE.x = ndcX;
  PLACE.y = ndcY;
  PLACE.distance = distance;
  PLACE.fade = fade;
  PLACE.lum = s.light === "none" ? -1 : illuminance(s, distance);
  return true;
}

/** sRGB (0–1) to linear by the backend's 2.2 gamma (Babylon's `ToLinearSpace`). */
const toLinear = (c: number): number => Math.pow(Math.max(0, c), 2.2);

/** The flare's size multiplier at `distance` (`scaleByDistance` over `distanceFade`; 1 without a fade range). */
function scaleAt(f: LensFlare, distance: number): number {
  const start = f.distanceFade.x, end = f.distanceFade.y;
  if (!(start < end)) return 1;
  const t = distance <= start ? 0 : distance >= end ? 1 : (distance - start) / (end - start);
  return Math.max(0, f.scaleByDistance.x + (f.scaleByDistance.y - f.scaleByDistance.x) * t);
}

/**
 * `attenuationByLightShape` (HDRP's): a spot light seen from outside its cone gives none (smooth across its soft edge);
 * an area light seen from behind gives none. `e` is camera-to-light.
 */
function shapeAttenuation(s: FlareSource, ex: number, ey: number, ez: number, distance: number): number {
  if ((s.light !== "spot" && s.light !== "area") || !(distance > 1e-6)) return 1;
  // The cosine between the light's direction and light-to-camera (−e).
  const cos = -(s.dx * ex + s.dy * ey + s.dz * ez) / distance;
  if (s.light === "area") return cos > 0 ? 1 : 0;
  if (cos <= s.cosOuter) return 0;
  if (cos >= s.cosInner) return 1;
  const t = (cos - s.cosOuter) / Math.max(1e-6, s.cosInner - s.cosOuter);
  return t * t * (3 - 2 * t);
}

/** The light's illuminance at the camera, in the shader's units: lux for the sun, candela / d² for a local light. */
function illuminance(s: FlareSource, distance: number): number {
  const c = Math.max(s.r, s.g, s.b) * Math.max(0, s.intensity);
  if (s.light === "directional") return c;
  return c / Math.max(distance * distance, 1e-4);
}

export interface LensFlareTaskOptions {
  /** The image the flares add to (after Panini, at the camera's output size). */
  source: FrameGraphTextureHandle;
  size: { width: number; height: number };
  /** Add into `source` itself (Panini's own target, which nothing else reads) instead of a copy. */
  inPlace: boolean;
  /** The occlusion pass's row texture. */
  occlusion: FrameGraphTextureHandle;
  /** Automatic exposure's adapted EV, or null. */
  exposureEv: AdaptedEv | null;
  /** Any texture, bound where a texture is unread (no automatic exposure, no image). */
  placeholder: () => BaseTexture;
}

/** One camera's flare draw: the copies its `LensFlareView` laid out, instanced, added into the HDR image. */
export class FrameGraphLensFlareTask extends FrameGraphTask {
  readonly outputTexture: FrameGraphTextureHandle;
  /** The camera's layout this frame (set by the post chain), or null: nothing to draw. */
  view: LensFlareView | null = null;

  private readonly effect: EffectWrapper;
  private readonly renderer: EffectRenderer;
  private readonly data: RawTexture;
  private readonly aspect: number;
  private exposure = 1;
  private autoExposure = false;

  constructor(
    name: string,
    frameGraph: FrameGraph,
    scene: Scene,
    private readonly o: LensFlareTaskOptions,
  ) {
    super(name, frameGraph);
    const engine = frameGraph.engine;
    this.aspect = o.size.width / Math.max(1, o.size.height);
    this.effect = new EffectWrapper({
      engine,
      name: LENS_FLARE_SHADER.name,
      vertexShader: LENS_FLARE_SHADER.name,
      fragmentShader: LENS_FLARE_SHADER.name,
      useShaderStore: true,
      attributeNames: ["position"],
      shaderLanguage: engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
      uniforms: [...LENS_FLARE_SHADER.uniforms],
      samplers: [...LENS_FLARE_SHADER.samplers],
    });
    this.renderer = new EffectRenderer(engine);
    this.data = new RawTexture(new Float32Array(DATA_WIDTH * DATA_HEIGHT * 4), DATA_WIDTH, DATA_HEIGHT, Constants.TEXTUREFORMAT_RGBA, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
    this.data.name = `${name}Copies`;
    const half = engine.getCaps().textureHalfFloatRender ? Constants.TEXTURETYPE_HALF_FLOAT : Constants.TEXTURETYPE_FLOAT;
    this.outputTexture = o.inPlace
      ? o.source
      : frameGraph.textureManager.createRenderTargetTexture(name, {
          size: o.size,
          sizeIsPercentage: false,
          options: { createMipMaps: false, samples: 1, types: [half], formats: [Constants.TEXTUREFORMAT_RGBA], useSRGBBuffers: [false], labels: [name] },
        });
  }

  override getClassName(): string {
    return "MycoLensFlareTask";
  }

  override isReady(): boolean {
    return this.effect.isReady();
  }

  /** This frame's exposure, as the finish pass applies it (`auto`: the compensation on top of the adapted EV). Allocates nothing. */
  setExposure(exposure: number, auto: boolean): void {
    this.exposure = exposure > 0 && Number.isFinite(exposure) ? exposure : 1;
    this.autoExposure = auto;
  }

  /** Uploads this frame's copies (after `LensFlareView.prepare`). */
  upload(): void {
    const v = this.view;
    if (v && v.count > 0) this.data.update(v.copies);
  }

  record(): void {
    const { source, occlusion, exposureEv: ev, inPlace } = this.o;
    const output = this.outputTexture;
    const pass = this._frameGraph.addRenderPass(this.name);
    pass.setRenderTarget(output);
    pass.addDependencies(inPlace ? [occlusion] : [source, occlusion]);
    if (ev?.handle !== undefined) pass.addDependencies(ev.handle);
    pass.setExecuteFunc((context) => {
      if (!inPlace) context.copyTexture(source);
      this.draw(context, ev);
    });
    const disabled = this._frameGraph.addRenderPass(`${this.name}_disabled`, true);
    disabled.setRenderTarget(output);
    disabled.addDependencies(inPlace ? [occlusion] : [source, occlusion]);
    disabled.setExecuteFunc((context) => {
      if (!inPlace) context.copyTexture(source);
    });
  }

  private draw(context: FrameGraphRenderContext, ev: AdaptedEv | null): void {
    const v = this.view;
    const wrapper = this.effect.drawWrapper;
    const effect = wrapper.effect;
    if (!v || v.batchCount === 0 || !effect?.isReady()) return;
    const engine: AbstractEngine = this._frameGraph.engine;
    context._applyRenderTarget();
    const renderer = this.renderer;
    renderer.saveStates();
    renderer.setViewport();
    engine.enableEffect(wrapper);
    engine.setState(false);
    engine.setDepthBuffer(false);
    engine.setDepthWrite(false);
    engine.setAlphaMode(Constants.ALPHA_ONEONE);
    renderer.bindBuffers(effect);
    effect.setTexture("flareCopies", this.data);
    context.bindTextureHandle(effect, "flareOcclusion", this.o.occlusion);
    if (ev?.texture) effect.setTexture("flareExposure", ev.texture);
    else if (ev?.handle !== undefined) context.bindTextureHandle(effect, "flareExposure", ev.handle);
    else effect.setTexture("flareExposure", this.o.placeholder());
    effect.setFloat4("flareExposureInfo", this.exposure, this.autoExposure && !!ev ? 1 : 0, 0, 0);
    for (let b = 0; b < v.batchCount; b++) {
      const batch = v.batches[b]!;
      effect.setTexture("flareImage", batch.texture ?? this.o.placeholder());
      effect.setFloat4("flareInfo", DATA_WIDTH, DATA_HEIGHT, this.aspect, batch.first);
      engine.drawElementsType(Constants.MATERIAL_TriangleFillMode, 0, 6, batch.count);
    }
    engine.setAlphaMode(Constants.ALPHA_DISABLE);
    renderer.restoreStates();
  }

  override dispose(): void {
    this.effect.dispose();
    this.renderer.dispose();
    this.data.dispose();
    super.dispose();
  }
}
