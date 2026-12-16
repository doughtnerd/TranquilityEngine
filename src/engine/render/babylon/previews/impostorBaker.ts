/**
 * Baking a model's octahedral impostor (ADR 0770 §2), in the editor, on the thumbnail renderer's GPU context.
 *
 * The model's meshes (LOD0, in model space) with their slot materials go in a scene of their own. A capture plugin on
 * each material replaces the pixel's final colour, after Babylon's lighting and image processing, with what a pass
 * records: the base colour (sRGB) with full coverage, or the model-space normal and the depth along the frame's
 * direction. Each frame of the `frames` × `frames` grid is an orthographic view of the bounding sphere from its
 * direction (`impostorFrame`, the same maths the shader reads it with), rendered into a target and read back; the
 * frames are laid out in the two atlases (frame (i, j) at column i, row j from the bottom, so v is up as the shader
 * reads it), the colour atlas's empty texels dilated (and the normal atlas's by the same coverage), and both encoded
 * as PNG. Roughness and metallic are the description's defaults (0.8, 0): the atlases hold no maps for them yet.
 *
 * Not public API (ADR 0010).
 */
import { Camera } from "@babylonjs/core/Cameras/camera.js";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { encodePng } from "../../../core/png";
import type { ImpostorSettings } from "../../../scene/lod/types";
import type { BakedImpostor } from "../../previewTypes";
import { loadMeshes } from "../../../scene/models";
import { impostorFrame } from "../../impostorShading";
import { dilateTransparent } from "../../textures/dilate";
import { meshOf } from "../modelVertices";
import { MycoMaterialPlugin } from "../mycoMaterialPlugin";
import { sortByQueues } from "../queues";
import { createPreviewScene, previewMaterials, sceneReady } from "./common";


/** The camera sits this many radii from the centre, its depth range one radius either side of the sphere. */
const DISTANCE = 3;

/** The capture's code: the final colour replaced by the pass's record. `radius` is written in (no uniforms to rebind). */
function captureCode(language: ShaderLanguage, radius: number): { [point: string]: string } {
  const wgsl = language === ShaderLanguage.WGSL;
  const r = radius.toPrecision(9);
  const pos = wgsl ? "fragmentInputs.vPositionW" : "vPositionW";
  const view = wgsl ? "scene.view" : "view";
  const v3 = wgsl ? "vec3f" : "vec3";
  const v4 = wgsl ? "vec4f" : "vec4";
  return {
    CUSTOM_FRAGMENT_BEFORE_FRAGCOLOR: [
      "#ifdef MYCO_IMPOSTOR_CAPTURE",
      // A cutout or blended surface (leaves) covers only where its alpha does: the material may blend in the preview
      // scene, which would draw its cards whole.
      "if (alpha < 0.5) { discard; }",
      "#ifdef MYCO_IMPOSTOR_CAPTURE_NORMAL",
      // h = dot(p − centre, d): the camera is DISTANCE radii out along d, so h = DISTANCE·r − view depth.
      `finalColor = ${v4}(normalize(normalW) * 0.5 + 0.5, clamp((${DISTANCE.toFixed(1)} * ${r} - (${view} * ${v4}(${pos}, 1.0)).z) / (2.0 * ${r}) + 0.5, 0.0, 1.0));`,
      "#else",
      `finalColor = ${v4}(pow(clamp(surfaceAlbedo, ${v3}(0.0), ${v3}(1.0)), ${v3}(1.0 / 2.2)), 1.0);`,
      "#endif",
      "#endif",
    ].join("\n"),
  };
}

/** Replaces a material's final colour with the bake's record (see the file comment). */
class MycoImpostorCapturePlugin extends MycoMaterialPlugin {
  private normalPass = false;
  constructor(material: Material, private readonly radius: number) {
    super(material, "MycoImpostorCapture", 1000, { MYCO_IMPOSTOR_CAPTURE: true, MYCO_IMPOSTOR_CAPTURE_NORMAL: false });
    this.register();
  }
  override getClassName(): string {
    return "MycoImpostorCapturePlugin";
  }
  set normal(on: boolean) {
    if (on === this.normalPass) return;
    this.normalPass = on;
    this.markAllDefinesAsDirty();
  }
  override prepareDefines(defines: MaterialDefines): void {
    defines.MYCO_IMPOSTOR_CAPTURE = true;
    defines.MYCO_IMPOSTOR_CAPTURE_NORMAL = this.normalPass;
  }
  override getCustomCode(shaderType: string, shaderLanguage?: ShaderLanguage): { [point: string]: string } | null {
    return shaderType === "fragment" ? captureCode(shaderLanguage ?? ShaderLanguage.GLSL, this.radius) : null;
  }
}

/** The smallest sphere about the bounds' centre holding every vertex. */
function boundingSphere(positions: readonly ArrayLike<number>[]): { center: [number, number, number]; radius: number } {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const p of positions) for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], p[i + k])), (hi[k] = Math.max(hi[k], p[i + k]));
  if (!Number.isFinite(lo[0])) return { center: [0, 0, 0], radius: 1 };
  const c: [number, number, number] = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  let r2 = 0;
  for (const p of positions) for (let i = 0; i < p.length; i += 3) r2 = Math.max(r2, (p[i] - c[0]) ** 2 + (p[i + 1] - c[1]) ** 2 + (p[i + 2] - c[2]) ** 2);
  return { center: c, radius: Math.max(Math.sqrt(r2), 1e-4) };
}

/**
 * A rendered frame (`px` square, RGBA8) averaged down by `ss`. Colour: alpha is the covered share, colour the covered
 * samples' mean. Normal pass (alpha is depth, 0 where nothing drew): normal and depth are the covered samples' means.
 */
function downsample(src: Uint8Array, px: number, ss: number, normal: boolean): Uint8Array {
  if (ss === 1) return src;
  const out = new Uint8Array((px / ss) * (px / ss) * 4);
  const n = px / ss;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let r = 0, g = 0, b = 0, a = 0, w = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const k = ((y * ss + sy) * px + x * ss + sx) * 4;
          const cover = normal ? (src[k + 3] > 0 ? 1 : 0) : src[k + 3] / 255;
          r += src[k] * cover;
          g += src[k + 1] * cover;
          b += src[k + 2] * cover;
          a += normal ? src[k + 3] * cover : src[k + 3];
          w += cover;
        }
      }
      const o = (y * n + x) * 4;
      if (w > 0) {
        out[o] = Math.round(r / w);
        out[o + 1] = Math.round(g / w);
        out[o + 2] = Math.round(b / w);
      }
      out[o + 3] = normal ? (w > 0 ? Math.round(a / w) : 0) : Math.round(a / (ss * ss));
    }
  }
  return out;
}

/** Bakes `path`'s impostor with `settings` on `engine`. */
export async function bakeImpostor(engine: AbstractEngine, path: string, settings: ImpostorSettings): Promise<BakedImpostor> {
  const sources = (await loadMeshes(path)).filter((m) => !m.hidden && m.data.indices.length >= 3);
  if (!sources.length) throw new Error(`${path} has no meshes to bake.`);
  const { frames, resolution, layout } = settings;
  const framePx = Math.floor(resolution / frames);
  const size = framePx * frames;
  // Each frame renders at up to 4× its size (≤ 1024 px) and is averaged down, so thin cutouts (leaves) keep their
  // share of a texel as coverage instead of blobbing at a coarse mip of their own texture.
  const ss = Math.max(1, Math.min(4, Math.floor(1024 / framePx)));
  const renderPx = framePx * ss;
  const { center, radius } = boundingSphere(sources.map((s) => s.data.positions));
  const scene = createPreviewScene(engine);
  try {
    const library = previewMaterials(scene, { time: 0, resolution: [renderPx, renderPx] }, true);
    const drawn = library.slotMaterials({ mesh: path, material: "" }, sources);
    const meshes: Mesh[] = [];
    const plugins: MycoImpostorCapturePlugin[] = [];
    const captured = new Set<Material>();
    const capture = (m: Material | null) => {
      if (!m || captured.has(m)) return;
      captured.add(m);
      if (m instanceof MultiMaterial) for (const s of m.subMaterials) capture(s);
      else plugins.push(new MycoImpostorCapturePlugin(m, radius));
    };
    for (const src of sources) {
      const mesh = meshOf(scene, `impostor:${src.name}`, src);
      mesh.material = drawn(src, mesh);
      meshes.push(mesh);
    }
    await library.settled();
    for (const mesh of meshes) capture(mesh.material);

    const camera = new TargetCamera("impostor.camera", Vector3.Zero(), scene, false);
    camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
    camera.orthoLeft = camera.orthoBottom = -radius;
    camera.orthoRight = camera.orthoTop = radius;
    camera.minZ = (DISTANCE - 1.5) * radius;
    camera.maxZ = (DISTANCE + 1.5) * radius;
    scene.activeCamera = camera;
    const target = new RenderTargetTexture("impostor.frame", { width: renderPx, height: renderPx }, scene, { generateMipMaps: false, type: Constants.TEXTURETYPE_UNSIGNED_BYTE });
    target.clearColor = new Color4(0, 0, 0, 0);
    target.renderList = meshes;
    target.activeCamera = camera;
    sortByQueues(target); // ADR 0779 §5: as the camera's render pass sorts them
    scene.customRenderTargets.push(target);

    const pass = async (normal: boolean): Promise<Uint8Array> => {
      for (const p of plugins) p.normal = normal;
      await sceneReady(scene, 20000);
      const atlas = new Uint8Array(size * size * 4);
      const c = new Vector3(...center);
      for (let j = 0; j < frames; j++) {
        for (let i = 0; i < frames; i++) {
          const f = impostorFrame(i, j, frames, layout);
          camera.upVector = new Vector3(f.up[0], f.up[1], f.up[2]);
          camera.position = c.add(new Vector3(f.dir[0], f.dir[1], f.dir[2]).scale(DISTANCE * radius));
          camera.setTarget(c);
          scene.render();
          const view = (await target.readPixels()) as ArrayBufferView;
          const px = downsample(new Uint8Array(view.buffer, view.byteOffset, view.byteLength), renderPx, ss, normal);
          // Rows come back bottom first: row y of the frame is row j·framePx + y of the atlas (v up).
          for (let y = 0; y < framePx; y++) atlas.set(px.subarray(y * framePx * 4, (y + 1) * framePx * 4), ((j * framePx + y) * size + i * framePx) * 4);
        }
      }
      return atlas;
    };
    const color = await pass(false);
    const normal = await pass(true);

    // Dilate both by the colour's coverage, keeping each atlas's own alpha (coverage; depth).
    const nrm = new Uint8Array(normal);
    const depth = new Uint8Array(normal);
    for (let k = 3; k < nrm.length; k += 4) {
      nrm[k] = color[k];
      depth[k - 3] = depth[k - 2] = depth[k - 1] = normal[k];
      depth[k] = color[k];
    }
    dilateTransparent(size, size, color);
    dilateTransparent(size, size, nrm);
    dilateTransparent(size, size, depth);
    for (let k = 3; k < nrm.length; k += 4) nrm[k] = depth[k - 3];

    const png = (data: Uint8Array) => {
      // PNG rows run top down; the atlas's v is up.
      const flipped = new Uint8Array(data.length);
      const row = size * 4;
      for (let y = 0; y < size; y++) flipped.set(data.subarray(y * row, (y + 1) * row), (size - 1 - y) * row);
      return encodePng({ width: size, height: size, channels: 4, depth: 8, data: flipped });
    };
    return {
      description: { layout, frames, resolution, center, radius, roughness: 0.8, metallic: 0, key: "" },
      color: await png(color),
      normal: await png(nrm),
    };
  } finally {
    scene.dispose();
  }
}
