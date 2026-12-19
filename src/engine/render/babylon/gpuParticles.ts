// Internal (ADR 0094): kernel particle systems on the Babylon backend. Makes runs on Babylon's own
// device or context (WebGPU compute, WebGL2 textures, or the JavaScript executor with an upload) and
// draws each output as one instanced mesh whose vertex shader reads the particle state: no copy back
// to the CPU. Babylon types stay in this folder (ADR 0010).
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import { StorageBuffer } from "@babylonjs/core/Buffers/storageBuffer.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial.js";
import { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Vector3, Vector4 } from "@babylonjs/core/Maths/math.vector.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import type { DepthRenderer } from "@babylonjs/core/Rendering/depthRenderer.js";
import "@babylonjs/core/Rendering/depthRendererSceneComponent.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { ModelMesh } from "../../scene/models";
import { KERNEL_FLOATS, LUT_SAMPLES, U, type KernelExecutor, type KernelSystem } from "../../scene/particleKernelProgram";
import { JsRun, type KernelDepth, type KernelHost, type KernelRun, type LiveBounds, type LiveVisitor } from "../particles/gpu/kernelEffect";
import type { ParticleRaycast } from "../particles/gpu/kernelSteps";
import { DRAW_MODE, glslDraw, wgslDraw } from "../particles/gpu/kernelShader";
import { STATE_WIDTH, WebGl2Run, supportsTextureKernels } from "../particles/gpu/webgl2Run";
import { WebGl2Sorter, WebGpuSorter, depthRow, sortLayout, sortPairsJs } from "../particles/gpu/sort";
import { outputSorts } from "../../scene/particleGraph";
import { fogLight } from "./fogLight";
import { heightFogShader, useHeightFog } from "./heightFog";
import { overdrawShader, useOverdraw } from "./overdrawView";
import type { KernelTextures } from "./kernelMaterial";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import { FrameCommands, type GpuCommands, type GpuEncoder } from "../gpuKernels/commands";
import { WebGpuRun } from "../particles/gpu/webgpuRun";
import { WebGpuFogSpheres } from "../particles/gpu/fogSpheres";
import { hasSceneFrame, lowResDepth, requestSceneDepth, sceneDepth } from "./sceneDepthRegistry";
import { drawAtHalfResolution, emptyLowResDepth, halfResAlphaMode } from "./lowResTransparency";
import type { Draw } from "./particleDraw";
import type { LiveDraw } from "./liveDraws";
import { FULL_QUAD } from "../particles/cutout";
import { PARTICLE_REACTIVE, surfaceOf } from "../surfaceRules";
import { stampSurface } from "./queues";

/** What a draw binds each frame: the run's latest state, uniforms and look-up table. */
interface DrawSource {
  bind(mat: ShaderMaterial): void;
  /** Sort the latest state back to front by `row` (ADR 0126; `depthRow`), once per frame. */
  sort(row: readonly number[]): void;
  /** Bind the sorted pairs (`kidx`) for a sorted draw. */
  bindSort(mat: ShaderMaterial): void;
  /** Bind the trail history (`khist`) for a trail draw (ADR 0126). */
  bindTrail(mat: ShaderMaterial): void;
  /** The uniforms of the last step (the node's matrix and space, for `depthRow`). */
  readonly lastUniforms: Float32Array<ArrayBufferLike>;
  /** The state, uniforms, look-up table, sorted pairs and trail history as textures, for material-asset draws (ADR 0126). */
  textures(sorted: boolean, trail: boolean): KernelTextures | null;
  /** WebGPU: a Volumetric Fog output's spheres now, as the fog reads them (ADR 0675), on the frame's own commands. */
  fogSpheres?(output: number, slots: number): BaseTexture | null;
}

/** The GPUTexture behind a Babylon texture on WebGPU. */
function gpuTexture(t: BaseTexture): unknown | null {
  return (t.getInternalTexture()?._hardwareTexture?.underlyingResource as unknown) ?? null;
}

/** Uniforms and the look-up table as float textures, from their CPU copies (material-asset draws). */
class CpuTextures {
  private uniforms: RawTexture | null = null;
  private lut: RawTexture | null = null;
  private lutData: Float32Array | null = null;
  private lutDirty = false;
  constructor(
    private readonly scene: Scene,
    private readonly kernel: KernelSystem,
  ) {}
  /** The run was given a new look-up table. */
  setLut(lut: Float32Array): void {
    this.lutData = lut;
    this.lutDirty = true;
  }
  textures(u: Float32Array): { uniforms: RawTexture; lut: RawTexture } {
    const n = Math.max(1, this.kernel.uniformVec4);
    const data = new Float32Array(n * 4);
    data.set(u.subarray(0, n * 4));
    if (!this.uniforms) this.uniforms = RawTexture.CreateRGBATexture(data, n, 1, this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
    else this.uniforms.update(data);
    const rows = Math.max(1, this.kernel.luts.length);
    if (!this.lut) {
      this.lut = RawTexture.CreateRGBATexture(this.lutData ?? new Float32Array(rows * LUT_SAMPLES * 4), LUT_SAMPLES, rows, this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
      this.lutDirty = false;
    } else if (this.lutDirty && this.lutData) {
      this.lut.update(this.lutData);
      this.lutDirty = false;
    }
    return { uniforms: this.uniforms, lut: this.lut };
  }
  dispose(): void {
    this.uniforms?.dispose();
    this.lut?.dispose();
  }
}

/**
 * Sort a run once a frame for the active camera (several sorted outputs of a system share it).
 *
 * A sorted draw's shader reads the pairs (`kidx`) on every draw, so it must have them from its first
 * draw on: WebGPU fails the whole bind group when a storage buffer the shader declares isn't bound.
 * `scene.activeCamera` is set by the frame graph while it renders, and is null before the first frame
 * and after a scene change disposes the camera, so this falls back to the scene's cameras, and with
 * none at all sorts by a flat row (every key equal: slot order) so the pairs exist.
 */
export function sortRunOnce(scene: Scene, src: BabylonRun): void {
  const frame = scene.getFrameId();
  if (sortedAt.get(src) === frame) return;
  const cam = scene.activeCamera ?? scene.activeCameras?.[0] ?? scene.cameras[0] ?? null;
  // Without a camera, a run already sorted keeps its last order; one never sorted is sorted flat.
  if (!cam && sortedAt.has(src)) return;
  sortedAt.set(src, frame);
  src.sort(cam ? depthRow(viewZRow(cam), src.lastUniforms, scene.useRightHandedSystem) : [0, 0, 0, 0]);
}

export type BabylonRun = KernelRun & DrawSource;

const deviceOf = (engine: AbstractEngine): GpuDevice | null => (engine.isWebGPU ? ((engine as unknown as { _device?: GpuDevice })._device ?? null) : null);
const glOf = (engine: AbstractEngine): WebGL2RenderingContext | null => {
  const gl = (engine as unknown as { _gl?: WebGL2RenderingContext })._gl;
  return !engine.isWebGPU && gl && typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext ? gl : null;
};

const commandsOf = new WeakMap<AbstractEngine, FrameCommands>();

/**
 * Particle work recorded into Babylon's own frame (ADR 0731): its upload encoder, submitted before the
 * draws of the same flush, so every draw sees the step, sort and copies recorded before it. Babylon
 * destroys the buffers and textures it releases after the frame's last submit, as `submitted` does here.
 */
function frameCommands(engine: AbstractEngine, device: GpuDevice): FrameCommands {
  let c = commandsOf.get(engine);
  if (!c) {
    c = new FrameCommands(device, {
      encoder: () => (engine as unknown as { _uploadEncoder: GpuEncoder })._uploadEncoder,
      afterFrame: (done) => void engine.onEndFrameObservable.addOnce(done),
    });
    commandsOf.set(engine, c);
  }
  return c;
}

/** Kernel executors the engine can run, best first (ADR 0094's fallback order). */
export function kernelExecutors(engine: AbstractEngine): KernelExecutor[] {
  if (deviceOf(engine)) return ["webgpu", "js"];
  const gl = glOf(engine);
  if (gl && supportsTextureKernels(gl)) return ["webgl2", "js"];
  return ["js"];
}

/**
 * The scene's depth for soft particles and depth collision (ADR 0096). In a World it is the frame
 * graph's shared scene depth (ADR 0109: the geometry pass's linear view depth, requested once and
 * fetched each frame); scenes no frame graph draws (the Particle Graph preview, benchmarks) fall back
 * to Babylon's depth renderer storing camera-space Z. Both hold linear view depth, which the shaders
 * compare with as |z| (0 is "nothing drawn").
 */
export class SceneDepth {
  private release: (() => void) | null = null;
  private renderer: DepthRenderer | null = null;
  private camera: Camera | null = null;
  private readonly wrapped = new WeakMap<InternalTexture, BaseTexture>();
  constructor(private readonly scene: Scene) {}

  /** The depth texture's internal texture for `camera` (default: the active one), asking for it on first use. */
  internal(camera: Camera | null = this.scene.activeCamera): InternalTexture | null {
    if (!camera) return null;
    if (hasSceneFrame(this.scene)) {
      this.release ??= requestSceneDepth(this.scene, this);
      return camera instanceof TargetCamera ? (sceneDepth(this.scene, camera)?.internal ?? null) : null;
    }
    if (!this.renderer || this.camera !== camera) {
      if (this.renderer) this.scene.disableDepthRenderer(this.camera ?? undefined);
      // storeCameraSpaceZ: the texture holds camera-space z, as the shared scene depth does.
      this.renderer = this.scene.enableDepthRenderer(camera, false, true, Constants.TEXTURE_NEAREST_SAMPLINGMODE, true);
      this.renderer.clearColor = new Color4(0, 0, 0, 0);
      this.camera = camera;
    }
    return this.renderer.getDepthMap().getInternalTexture();
  }

  /** The depth as a texture a material can bind (cached per internal texture). */
  map(camera: Camera | null = this.scene.activeCamera): BaseTexture | null {
    const internal = this.internal(camera);
    if (!internal) return null;
    let t = this.wrapped.get(internal);
    if (!t) {
      t = new BaseTexture(this.scene.getEngine(), internal);
      this.wrapped.set(internal, t);
    }
    return t;
  }

  /** Camera data for the kernels' depth collision. */
  info(): KernelDepth | null {
    const cam = this.scene.activeCamera;
    const internal = this.internal(cam);
    if (!internal || !cam) return null;
    const view = cam.getViewMatrix().m;
    return {
      viewProj: cam.getTransformationMatrix().m,
      viewZ: [view[2], view[6], view[10], view[14]],
      width: internal.width,
      height: internal.height,
      near: cam.minZ,
      far: cam.maxZ,
    };
  }

  dispose(): void {
    this.release?.();
    this.release = null;
    if (this.renderer) this.scene.disableDepthRenderer(this.camera ?? undefined);
    this.renderer = null;
  }
}

/** Makes kernel runs on a Babylon engine. */
export class BabylonKernelHost implements KernelHost {
  readonly executors: readonly KernelExecutor[];
  private readonly engine: AbstractEngine;

  constructor(
    private readonly scene: Scene,
    private readonly sceneDepth: SceneDepth,
    /** Force an executor list (tests, benchmarks). */
    executors?: readonly KernelExecutor[],
    /** The World's ray cast, for collider collision on the JavaScript executor. */
    private readonly raycast?: ParticleRaycast,
  ) {
    this.engine = scene.getEngine();
    this.executors = executors ?? kernelExecutors(this.engine);
  }

  depth(): KernelDepth | null {
    return this.sceneDepth.info();
  }

  createRun(kernel: KernelSystem, kind: KernelExecutor): BabylonRun {
    const device = deviceOf(this.engine);
    const gl = glOf(this.engine);
    if (kind === "webgpu" && device) return new WebGpuBabylonRun(this.scene, device, kernel, this.sceneDepth);
    if (kind === "webgl2" && gl) return new WebGl2BabylonRun(this.scene, gl, kernel, this.sceneDepth);
    return new JsBabylonRun(this.scene, kernel, this.raycast);
  }
}

// --- runs ---------------------------------------------------------------------------------------------------

class WebGpuBabylonRun implements BabylonRun {
  readonly kind = "webgpu" as const;
  readonly run: WebGpuRun;
  private readonly wrappers = new Map<GpuBuffer, StorageBuffer>();
  lastUniforms: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private sorter: WebGpuSorter | null = null;
  private readonly commands: GpuCommands;
  private readonly engine: AbstractEngine;
  private readonly cpu: CpuTextures;
  /** Material-asset draws: the state copied into one texture (four texels a particle), and the sorted pairs. */
  private stateTexture: RawTexture | null = null;
  private pairsTexture: RawTexture | null = null;
  private historyTexture: RawTexture | null = null;
  /** Each Volumetric Fog output's spheres, made when the fog first reads it. */
  private readonly fog = new Map<number, { spheres: WebGpuFogSpheres; texture: RawTexture }>();

  constructor(
    private readonly scene: Scene,
    private readonly device: GpuDevice,
    kernel: KernelSystem,
    depth: SceneDepth,
  ) {
    this.engine = scene.getEngine();
    this.commands = frameCommands(this.engine, device);
    this.cpu = new CpuTextures(scene, kernel);
    const engine = this.engine;
    this.run = new WebGpuRun(
      device,
      kernel,
      (size, label) => {
        const sb = new StorageBuffer(engine as never, size, Constants.BUFFER_CREATIONFLAG_READWRITE, label);
        const gpu = (sb.getBuffer().underlyingResource ?? null) as GpuBuffer;
        this.wrappers.set(gpu, sb);
        return gpu;
      },
      {
        view: () => {
          const t = kernel.depth ? depth.internal() : null;
          return (t?._hardwareTexture as { view?: unknown } | null | undefined)?.view ?? null;
        },
      },
      { deadList: true, commands: this.commands },
    );
  }
  get alive(): number | null {
    return this.run.alive;
  }
  step(u: Float32Array, lut: Float32Array | null, parent: KernelRun | null): void {
    this.run.step(u, lut, parent instanceof WebGpuBabylonRun ? parent.run : null);
    this.lastUniforms = u;
    if (lut) this.cpu.setLut(lut);
  }
  textures(sorted: boolean, trail: boolean): KernelTextures | null {
    const cap = this.run.kernel.capacity;
    const w = Math.min(STATE_WIDTH, cap);
    const rows = Math.ceil(cap / w);
    const points = this.run.kernel.trail ?? 0;
    this.stateTexture ??= RawTexture.CreateRGBATexture(new Float32Array(w * 4 * rows * 4), w * 4, rows, this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
    const target = gpuTexture(this.stateTexture);
    if (!target) return null;
    let pairs: RawTexture | null = null;
    let pairsWidth = 1;
    if (sorted && this.sorter) {
      const l = this.sorter.layout;
      pairs = this.pairsTexture ??= new RawTexture(new Float32Array(l.n * 2), l.width, l.height, Constants.TEXTUREFORMAT_RG, this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
      pairsWidth = l.width;
    }
    const hist = trail && points ? this.run.history : null;
    if (hist) this.historyTexture ??= RawTexture.CreateRGBATexture(new Float32Array(w * rows * points * 4), w, rows * points, this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
    const historyTarget = hist && this.historyTexture ? gpuTexture(this.historyTexture) : null;
    this.commands.record((enc) => {
      // Full rows in one copy (rows of 1024 particles × 64 bytes, a multiple of 256), the last part-row in another.
      const full = Math.floor(cap / w);
      if (full > 0) enc.copyBufferToTexture({ buffer: this.run.current(), offset: 0, bytesPerRow: w * 64, rowsPerImage: full }, { texture: target }, [w * 4, full, 1]);
      const rest = cap - full * w;
      if (rest > 0) enc.copyBufferToTexture({ buffer: this.run.current(), offset: full * w * 64, bytesPerRow: Math.ceil((rest * 64) / 256) * 256, rowsPerImage: 1 }, { texture: target, origin: [0, full, 0] }, [rest * 4, 1, 1]);
      const pt = pairs && gpuTexture(pairs);
      if (pt && this.sorter) {
        const l = this.sorter.layout;
        enc.copyBufferToTexture({ buffer: this.sorter.pairs, offset: 0, bytesPerRow: l.width * 8, rowsPerImage: l.height }, { texture: pt }, [l.width, l.height, 1]);
      }
      if (historyTarget) {
        // Block b (b × capacity points in the buffer) into rows b × rows.. of the state layout, a row at a time.
        for (let b = 0; b < points; b++) {
          for (let r = 0; r < rows; r++) {
            const n = Math.min(w, cap - r * w);
            enc.copyBufferToTexture({ buffer: hist, offset: (b * cap + r * w) * 16, bytesPerRow: Math.ceil((n * 16) / 256) * 256, rowsPerImage: 1 }, { texture: historyTarget, origin: [0, b * rows + r, 0] }, [n, 1, 1]);
          }
        }
      }
    });
    const history = historyTarget ? this.historyTexture : null;
    const c = this.cpu.textures(this.lastUniforms);
    return { interleaved: true, state: [this.stateTexture], width: w, uniforms: c.uniforms, lut: c.lut, pairs, pairsWidth, history, frame: this.lastUniforms[U.spawn * 4 + 3] ?? 0 };
  }
  fogSpheres(output: number, slots: number): BaseTexture | null {
    let fog = this.fog.get(output);
    if (!fog) {
      const texture = RawTexture.CreateRGBATexture(new Float32Array(slots * 3 * 4), slots, 3, this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
      this.fog.set(output, (fog = { spheres: new WebGpuFogSpheres(this.device, this.run, output, slots), texture }));
    }
    const { spheres, texture } = fog;
    const target = gpuTexture(texture);
    if (!target) return null;
    this.commands.record((enc) => spheres.encode(enc, target));
    return texture;
  }
  bind(mat: ShaderMaterial): void {
    mat.setStorageBuffer("ks", this.wrappers.get(this.run.current())!);
    mat.setStorageBuffer("ku", this.wrappers.get(this.run.uniforms)!);
    mat.setStorageBuffer("kl", this.wrappers.get(this.run.lut)!);
  }
  sort(row: readonly number[]): void {
    this.sorter ??= new WebGpuSorter(this.device, this.run.kernel.capacity, (size, label) => {
      const sb = new StorageBuffer(this.engine as never, size, Constants.BUFFER_CREATIONFLAG_READWRITE, label);
      const gpu = (sb.getBuffer().underlyingResource ?? null) as GpuBuffer;
      this.wrappers.set(gpu, sb);
      return gpu;
    }, this.commands);
    this.sorter.sort(this.run.current(), row);
  }
  bindSort(mat: ShaderMaterial): void {
    const pairs = this.sorter && this.wrappers.get(this.sorter.pairs);
    if (pairs) mat.setStorageBuffer("kidx", pairs);
  }
  bindTrail(mat: ShaderMaterial): void {
    const h = this.run.history && this.wrappers.get(this.run.history);
    if (h) mat.setStorageBuffer("khist", h);
  }
  clear(): void {
    this.run.clear();
  }
  dispose(): void {
    this.sorter?.dispose();
    this.cpu.dispose();
    this.stateTexture?.dispose();
    this.pairsTexture?.dispose();
    this.historyTexture?.dispose();
    for (const sb of this.wrappers.values()) sb.dispose();
    this.wrappers.clear();
    // What the run made itself (its dead list, counters and their read-backs). After the frame: its draws may be
    // recorded already, and it also destroys the buffers they read, as Babylon does then for the wrappers.
    const fog = [...this.fog.values()];
    this.fog.clear();
    for (const f of fog) f.texture.dispose();
    this.engine.onEndFrameObservable.addOnce(() => {
      this.run.dispose();
      for (const f of fog) f.spheres.dispose();
    });
  }
}

class WebGl2BabylonRun implements BabylonRun {
  readonly kind = "webgl2" as const;
  readonly run: WebGl2Run;
  private readonly wrapped = new Map<WebGLTexture, BaseTexture>();
  private uniforms: number[] = [];
  lastUniforms: Float32Array<ArrayBufferLike> = new Float32Array(0);
  private sorter: WebGl2Sorter | null = null;
  private readonly engine: AbstractEngine;
  private readonly cpu: CpuTextures;

  constructor(
    scene: Scene,
    private readonly gl: WebGL2RenderingContext,
    kernel: KernelSystem,
    depth: SceneDepth,
  ) {
    this.engine = scene.getEngine();
    this.cpu = new CpuTextures(scene, kernel);
    const engine = this.engine;
    this.run = new WebGl2Run(gl, kernel, () => {
      const t = kernel.depth ? depth.internal() : null;
      return ((t?._hardwareTexture?.underlyingResource ?? null) as WebGLTexture | null) ?? null;
    });
    if (this.run.errors.length) console.error(`[myco] particle kernel "${kernel.name}" didn't compile for WebGL2:\n${this.run.errors.join("\n")}`);
    engine.wipeCaches(true);
  }
  step(u: Float32Array, lut: Float32Array | null, parent: KernelRun | null): void {
    this.run.step(u, lut, parent instanceof WebGl2BabylonRun ? parent.run : null);
    this.uniforms = Array.from(u.subarray(0, this.run.kernel.uniformVec4 * 4));
    this.lastUniforms = u;
    if (lut) this.cpu.setLut(lut);
    this.engine.wipeCaches(true); // we changed GL state behind Babylon's back
  }
  sort(row: readonly number[]): void {
    if (!this.sorter) {
      this.sorter = new WebGl2Sorter(this.gl, this.run.kernel.capacity);
      if (this.sorter.errors.length) console.error(`[myco] particle sort didn't compile for WebGL2:\n${this.sorter.errors.join("\n")}`);
    }
    const cur = this.run.current();
    this.sorter.sort(cur[0], cur[1], this.run.width, row);
    this.engine.wipeCaches(true);
  }
  bindSort(mat: ShaderMaterial): void {
    const s = this.sorter;
    if (!s) return;
    mat.setTexture("kidx", this.wrap(s.current, s.layout.width, s.layout.height));
    mat.setFloat("kidxW", s.layout.width);
  }
  textures(sorted: boolean, trail: boolean): KernelTextures | null {
    const r = this.run;
    const c = this.cpu.textures(this.lastUniforms);
    const s = sorted ? this.sorter : null;
    const h = trail ? r.history : null;
    return {
      interleaved: false,
      state: r.current().map((t) => this.wrap(t, r.width, r.height)),
      width: r.width,
      uniforms: c.uniforms,
      lut: c.lut,
      pairs: s ? this.wrap(s.current, s.layout.width, s.layout.height) : null,
      pairsWidth: s ? s.layout.width : 1,
      history: h ? this.wrap(h.texture, r.width, r.height * (r.kernel.trail ?? 1)) : null,
      frame: this.lastUniforms[U.spawn * 4 + 3] ?? 0,
    };
  }
  bindTrail(mat: ShaderMaterial): void {
    const h = this.run.history;
    if (h) mat.setTexture("khist", this.wrap(h.texture, this.run.width, this.run.height * (this.run.kernel.trail ?? 1)));
  }
  private wrap(t: WebGLTexture, w: number, h: number): BaseTexture {
    let b = this.wrapped.get(t);
    if (!b) {
      const internal = (this.engine as unknown as { wrapWebGLTexture(t: WebGLTexture, mip: boolean, s: number, w: number, h: number): never }).wrapWebGLTexture(t, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, w, h);
      b = new BaseTexture(this.engine, internal);
      this.wrapped.set(t, b);
    }
    return b;
  }
  bind(mat: ShaderMaterial): void {
    const r = this.run;
    r.current().forEach((t, i) => mat.setTexture(`ks${i}`, this.wrap(t, r.width, r.height)));
    mat.setTexture("kl", this.wrap(r.lutTexture, LUT_SAMPLES, Math.max(1, r.kernel.luts.length)));
    mat.setFloat("kw", r.width);
    if (this.uniforms.length) mat.setArray4("ku", this.uniforms);
  }
  clear(): void {
    this.run.clear();
    this.engine.wipeCaches(true);
  }
  dispose(): void {
    for (const b of this.wrapped.values()) b.dispose();
    this.wrapped.clear();
    this.sorter?.dispose();
    this.cpu.dispose();
    this.run.dispose();
  }
}

/** The JavaScript executor, with its state uploaded each frame for the draws. */
class JsBabylonRun implements BabylonRun {
  readonly kind = "js" as const;
  readonly run: JsRun;
  private readonly webgpu: boolean;
  private buffers: { ks: StorageBuffer; ku: StorageBuffer; kl: StorageBuffer } | null = null;
  private planeTextures: RawTexture[] = [];
  private lutTexture: RawTexture | null = null;
  private planes: Float32Array[] = [];
  private uniforms: number[] = [];
  private readonly width: number;
  private readonly height: number;
  private lutDirty = true;
  private sortPairs: Float32Array | null = null;
  private sortBuffer: StorageBuffer | null = null;
  private sortTexture: RawTexture | null = null;
  private sortTexels: Float32Array | null = null;
  private histBuffer: StorageBuffer | null = null;
  private histTexture: RawTexture | null = null;
  private histTexels: Float32Array | null = null;
  private histFrame = -1;
  private histTexFrame = -1;
  get lastUniforms(): Float32Array {
    return this.run.js.uniforms;
  }

  constructor(
    private readonly scene: Scene,
    readonly kernel: KernelSystem,
    raycast?: ParticleRaycast,
  ) {
    this.run = new JsRun(kernel, { raycast });
    const engine = scene.getEngine();
    this.webgpu = engine.isWebGPU;
    this.width = Math.min(STATE_WIDTH, kernel.capacity);
    this.height = Math.ceil(kernel.capacity / this.width);
    if (this.webgpu) {
      const e = engine as never;
      this.buffers = {
        ks: new StorageBuffer(e, kernel.capacity * KERNEL_FLOATS * 4, Constants.BUFFER_CREATIONFLAG_READWRITE, "particles js state"),
        ku: new StorageBuffer(e, kernel.uniformVec4 * 16, Constants.BUFFER_CREATIONFLAG_READWRITE, "particles js uniforms"),
        kl: new StorageBuffer(e, Math.max(1, kernel.luts.length) * LUT_SAMPLES * 16, Constants.BUFFER_CREATIONFLAG_READWRITE, "particles js lut"),
      };
    } else this.makePlanes();
  }
  /** The state as four float textures (always on WebGL2; on WebGPU once a material-asset draw asks). */
  private makePlanes(): void {
    if (this.planeTextures.length) return;
    const n = this.width * this.height * 4;
    this.planes = [0, 1, 2, 3].map(() => new Float32Array(n));
    this.planeTextures = this.planes.map((p) => RawTexture.CreateRGBATexture(p, this.width, this.height, this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT));
    this.lutTexture = RawTexture.CreateRGBATexture(this.run.js.lut, LUT_SAMPLES, Math.max(1, this.kernel.luts.length), this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
    this.writePlanes(true);
  }
  private writePlanes(lutDirty: boolean): void {
    const s = this.run.js.state;
    const cap = this.kernel.capacity;
    for (let a = 0; a < 4; a++) {
      const p = this.planes[a];
      for (let i = 0; i < cap; i++) {
        const o = i * KERNEL_FLOATS + a * 4;
        p[i * 4] = s[o];
        p[i * 4 + 1] = s[o + 1];
        p[i * 4 + 2] = s[o + 2];
        p[i * 4 + 3] = s[o + 3];
      }
      this.planeTextures[a].update(p);
    }
    if (lutDirty) this.lutTexture?.update(this.run.js.lut);
  }
  private uniformTexture: RawTexture | null = null;
  textures(sorted: boolean, trail: boolean): KernelTextures | null {
    this.makePlanes();
    this.upload();
    const u = this.run.js.uniforms;
    if (!this.uniformTexture) this.uniformTexture = RawTexture.CreateRGBATexture(new Float32Array(u), Math.max(1, u.length / 4), 1, this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
    else this.uniformTexture.update(new Float32Array(u));
    let pairs: RawTexture | null = null;
    if (sorted && this.sortPairs) {
      // The WebGPU path keeps its pairs in a storage buffer only: make the texture here.
      if (!this.sortTexture) this.sortInTexture();
      pairs = this.sortTexture;
    }
    return {
      interleaved: false,
      state: this.planeTextures,
      width: this.width,
      uniforms: this.uniformTexture,
      lut: this.lutTexture!,
      pairs,
      pairsWidth: sortLayout(this.kernel.capacity).width,
      history: trail ? this.historyBlocks() : null,
      frame: u[U.spawn * 4 + 3] ?? 0,
    };
  }
  get alive(): number {
    return this.run.alive;
  }
  get drawCount(): number {
    return this.run.drawCount;
  }
  liveBounds(output: number): LiveBounds | null {
    return this.run.liveBounds(output);
  }
  eachLive(output: number, visit: LiveVisitor): void {
    this.run.eachLive(output, visit);
  }
  cpuState(): Float32Array {
    return this.run.cpuState();
  }
  step(u: Float32Array, lut: Float32Array | null, parent: KernelRun | null): void {
    this.run.step(u, lut, parent instanceof JsBabylonRun ? parent.run : null);
    if (lut) this.lutDirty = true;
    // Uploaded when a draw binds it (`upload`), once however many steps ran: a prewarm steps a whole
    // loop in one frame, and uploading after each step made a fog cloud's spawn frame hundreds of uploads.
    this.stale = true;
  }
  /** Steps since the last upload: the state the draws read is behind the simulation's. */
  private stale = false;
  /** The last upload held no live particle: while none lives, there is nothing new to upload or sort (an idle emitter). */
  private uploadedEmpty = false;
  private sortedEmpty = false;
  /** The latest state into what the draws read (the storage buffers, or the plane textures), if it stepped since. */
  private upload(): void {
    if (!this.stale) return;
    this.stale = false;
    const empty = this.run.alive === 0;
    if (empty && this.uploadedEmpty) {
      this.uniforms = Array.from(this.run.js.uniforms);
      return; // the draws already read a state with nothing alive (the LUT goes up with the next live one)
    }
    this.uploadedEmpty = empty;
    if (this.buffers) {
      this.buffers.ks.update(this.run.js.state);
      this.buffers.ku.update(this.run.js.uniforms);
      if (this.lutDirty) this.buffers.kl.update(this.run.js.lut);
    }
    if (this.planeTextures.length) {
      this.writePlanes(this.lutDirty);
      this.uniforms = Array.from(this.run.js.uniforms);
    }
    this.lutDirty = false;
  }
  bind(mat: ShaderMaterial): void {
    this.upload();
    if (this.buffers) {
      mat.setStorageBuffer("ks", this.buffers.ks);
      mat.setStorageBuffer("ku", this.buffers.ku);
      mat.setStorageBuffer("kl", this.buffers.kl);
      return;
    }
    this.planeTextures.forEach((t, i) => mat.setTexture(`ks${i}`, t));
    if (this.lutTexture) mat.setTexture("kl", this.lutTexture);
    mat.setFloat("kw", this.width);
    if (this.uniforms.length) mat.setArray4("ku", this.uniforms);
  }
  sort(row: readonly number[]): void {
    const layout = sortLayout(this.kernel.capacity);
    // Nothing alive: any order draws nothing, so the pairs sorted while it was last empty still do.
    const empty = this.run.alive === 0;
    if (empty && this.sortedEmpty && this.sortPairs) return;
    this.sortedEmpty = empty;
    this.sortPairs ??= new Float32Array(layout.n * 2);
    sortPairsJs(this.run.js.state, this.kernel.capacity, row, this.sortPairs, layout);
    if (this.webgpu) {
      this.sortBuffer ??= new StorageBuffer(this.scene.getEngine() as never, layout.n * 8, Constants.BUFFER_CREATIONFLAG_READWRITE, "particles js sort");
      this.sortBuffer.update(this.sortPairs);
      if (!this.sortTexture) return;
    }
    this.sortInTexture();
  }
  /** The sorted pairs into a float texture (r key, g slot). */
  private sortInTexture(): void {
    const layout = sortLayout(this.kernel.capacity);
    if (!this.sortPairs) return;
    const texels = (this.sortTexels ??= new Float32Array(layout.n * 4));
    for (let i = 0; i < layout.n; i++) {
      texels[i * 4] = this.sortPairs[i * 2];
      texels[i * 4 + 1] = this.sortPairs[i * 2 + 1];
    }
    if (!this.sortTexture) this.sortTexture = RawTexture.CreateRGBATexture(texels, layout.width, layout.height, this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
    else this.sortTexture.update(texels);
  }
  bindTrail(mat: ShaderMaterial): void {
    const h = this.run.js.history;
    if (!h) return;
    const frame = this.run.js.uniforms[U.spawn * 4 + 3];
    if (this.webgpu) {
      this.histBuffer ??= new StorageBuffer(this.scene.getEngine() as never, h.byteLength, Constants.BUFFER_CREATIONFLAG_READWRITE, "particles js trail");
      if (this.histFrame !== frame) this.histBuffer.update(h);
      this.histFrame = frame;
      mat.setStorageBuffer("khist", this.histBuffer);
      return;
    }
    const t = this.historyBlocks();
    if (t) mat.setTexture("khist", t);
  }
  /** The history as blocks of the state texture's layout (as the GLSL trail draw and material trails read it), updated once a frame. */
  private historyBlocks(): RawTexture | null {
    const h = this.run.js.history;
    if (!h) return null;
    const frame = this.run.js.uniforms[U.spawn * 4 + 3];
    const cap = this.kernel.capacity;
    const points = this.kernel.trail ?? 1;
    const w = this.width;
    const rows = this.height;
    const texels = (this.histTexels ??= new Float32Array(w * rows * points * 4));
    if (this.histTexFrame !== frame || !this.histTexture) {
      for (let b = 0; b < points; b++) for (let i = 0; i < cap; i++) texels.set(h.subarray((b * cap + i) * 4, (b * cap + i) * 4 + 4), ((b * rows + Math.floor(i / w)) * w + (i % w)) * 4);
      if (!this.histTexture) this.histTexture = RawTexture.CreateRGBATexture(texels, w, rows * points, this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
      else this.histTexture.update(texels);
    }
    this.histTexFrame = frame;
    return this.histTexture;
  }
  bindSort(mat: ShaderMaterial): void {
    if (this.sortBuffer) mat.setStorageBuffer("kidx", this.sortBuffer);
    else if (this.sortTexture) {
      mat.setTexture("kidx", this.sortTexture);
      mat.setFloat("kidxW", sortLayout(this.kernel.capacity).width);
    }
  }
  clear(): void {
    this.run.clear();
    this.stale = true;
  }
  dispose(): void {
    this.histBuffer?.dispose();
    this.histTexture?.dispose();
    this.sortBuffer?.dispose();
    this.sortTexture?.dispose();
    if (this.buffers) for (const b of Object.values(this.buffers)) b.dispose();
    for (const t of this.planeTextures) t.dispose();
    this.uniformTexture?.dispose();
    this.lutTexture?.dispose();
    void this.scene;
  }
}

// --- drawing ------------------------------------------------------------------------------------------------

export interface KernelDrawOptions {
  /** The model mesh of a mesh output (else a cube). */
  mesh?: ModelMesh;
  /**
   * Cutout quads (ADR 0670 §1): the polygon a quad output draws each particle as (`[u0, v0, …]` in per-tile UV),
   * asked each frame until known: undefined while it's being fitted (the full quad draws), null for the full quad.
   */
  cutout?: () => readonly number[] | null | undefined;
  /** Live-only draws and bounds culling (ADR 0670 §2, §3); absent: every slot, never culled. */
  live?: LiveDraw;
  /**
   * Draw at half resolution (ADR 0673; the draw factory decides): in each camera's half-res pass, depth-tested by hand
   * against its half-size depth, blending premultiplied.
   */
  halfRes?: boolean;
}

/** A quad output's geometry: the convex polygon `poly` (`[u0, v0, …]`, a triangle fan), positions `uv − 0.5`. */
function quadGeometry(poly: readonly number[]): VertexData {
  const vd = new VertexData();
  const n = poly.length / 2;
  const positions: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i < n; i++) positions.push(poly[i * 2] - 0.5, poly[i * 2 + 1] - 0.5, 0);
  for (let i = 1; i + 1 < n; i++) indices.push(0, i, i + 1);
  vd.positions = positions;
  vd.uvs = [...poly];
  vd.indices = indices;
  return vd;
}

/** How far a model reaches from its origin (per unit of size, turned about Y): what pads a mesh output's bounds. */
function modelReach(positions: ArrayLike<number>): number {
  let r = 0;
  for (let i = 0; i + 2 < positions.length; i += 3) r = Math.max(r, Math.hypot(positions[i], positions[i + 1], positions[i + 2]));
  return r;
}

/** Soft particles on a kernel draw (ADR 0096, 0126): fade over `softness` metres in front of the scene's depth. */
export interface KernelSoft {
  softness: number;
  depth: SceneDepth;
}

/** The frame each run was last sorted in (several sorted outputs of one system share the sort). */
const sortedAt = new WeakMap<object, number>();

/** The camera view matrix's z row: a point's view depth is `dot(row.xyz, p) + row.w`. */
function viewZRow(cam: Camera): [number, number, number, number] {
  const m = cam.getViewMatrix().m;
  return [m[2], m[6], m[10], m[14]];
}

/** One output of a kernel system: an instanced quad (or model) per particle slot. */
export class KernelDraw implements Draw {
  readonly kind = "kernel";
  readonly mesh: Mesh;
  readonly meshes: readonly Mesh[];
  readonly material: ShaderMaterial;
  /** Drawn back to front (ADR 0126: `sort`, auto for alpha blending). */
  readonly sorted: boolean;
  /** A trail output (ADR 0126): a ribbon through each particle's history. */
  readonly trail: boolean;
  /** The cutout still being fitted (ADR 0670 §1), asked each frame until known. */
  private cutout: (() => readonly number[] | null | undefined) | null;
  private readonly live: LiveDraw | null;
  /** Camera fade near, far and the screen-size cap (ADR 0670 §4, §5), 0 when off. */
  private readonly limits: [number, number, number];
  private readonly limitsVec = new Vector4(0, 0, 0, 1);
  /** Drawn in each camera's half-res pass (ADR 0673). */
  readonly halfRes: boolean;
  /** ADR 0706: the output's colour multiplier, and whether the light reaching it multiplies it too. */
  private readonly intensity: number;
  private readonly lit: boolean;
  private readonly light = new Float32Array(3);
  private readonly lightVec = new Vector4(1, 1, 1, 1);

  constructor(
    private readonly scene: Scene,
    readonly name: string,
    readonly kernel: KernelSystem,
    readonly output: number,
    private readonly source: KernelRun,
    texture: BaseTexture,
    /** Soft particles, decided by the draw factory (`particleDraw.ts`); null draws hard. */
    private readonly soft: KernelSoft | null,
    opts: KernelDrawOptions,
  ) {
    const out = kernel.outputs[output];
    const webgpu = scene.getEngine().isWebGPU;
    this.sorted = outputSorts(out.settings);
    this.trail = out.type === "trail" && !!kernel.trail && !!out.trail;
    this.mesh = new Mesh(name, scene);
    this.meshes = [this.mesh];
    const vd = new VertexData();
    if (this.trail) {
      // A strip of `points` pairs: position (side ±0.5, point index), V across.
      const points = kernel.trail!;
      const positions: number[] = [];
      const uvs: number[] = [];
      const indices: number[] = [];
      for (let k = 0; k < points; k++) {
        positions.push(-0.5, k, 0, 0.5, k, 0);
        uvs.push(0, 0, 0, 1);
        if (k + 1 < points) {
          const a = k * 2;
          indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
        }
      }
      vd.positions = positions;
      vd.uvs = uvs;
      vd.indices = indices;
    } else if (out.type === "mesh") {
      const m = opts.mesh?.data;
      if (m) {
        vd.positions = Array.from(m.positions);
        vd.indices = Array.from(m.indices);
        vd.uvs = m.uvs ? Array.from(m.uvs) : new Array((m.positions.length / 3) * 2).fill(0);
      } else {
        // A unit cube.
        const p = [-1, -1, -1, 1, -1, -1, 1, 1, -1, -1, 1, -1, -1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1].map((x) => x * 0.5);
        vd.positions = p;
        vd.indices = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 6, 2, 3, 7, 6, 1, 2, 6, 1, 6, 5, 0, 4, 7, 0, 7, 3];
        vd.uvs = new Array(16).fill(0.5);
      }
    }
    this.cutout = !this.trail && out.type !== "mesh" ? (opts.cutout ?? null) : null;
    const poly = this.cutout?.();
    if (poly !== undefined) this.cutout = null; // known now (the dot's octagon), or no cutout
    if (!this.trail && out.type !== "mesh") quadGeometry(poly ?? FULL_QUAD).applyToMesh(this.mesh, true);
    else vd.applyToMesh(this.mesh);
    this.live = opts.live ?? null;
    const fade = out.settings.cameraFade;
    this.limits = [fade?.[0] ?? 0, fade?.[1] ?? 0, out.settings.maxScreenSize ?? 0];
    const fog = heightFogShader();
    const overdraw = overdrawShader("transparent"); // ADR 0674: every kernel draw counts in the overdraw view
    this.halfRes = !!opts.halfRes;
    const depthRead = !!this.soft || this.halfRes;
    const shaderOpts = { soft: !!this.soft, sorted: this.sorted, fog: fog.source.text(webgpu ? "wgsl" : "glsl"), overdraw: overdraw.source.text(webgpu ? "wgsl" : "glsl"), halfRes: this.halfRes };
    const shaders = webgpu ? wgslDraw(kernel, output, shaderOpts) : glslDraw(kernel, output, shaderOpts);
    const uniforms = ["viewProjection", "view", "kcam", "kdraw", "kdraw2", "kdraw3", "kdraw4", "klight", ...(this.trail ? ["ktrail"] : []), ...fog.uniforms, ...overdraw.uniforms, ...(depthRead ? ["ksoft"] : []), ...(webgpu ? [] : ["ku", "kw", ...(this.sorted ? ["kidxW"] : [])])];
    this.material = new ShaderMaterial(
      `${name} material`,
      scene,
      { vertexSource: shaders.vertex, fragmentSource: shaders.fragment },
      {
        attributes: ["position", "uv"],
        uniforms,
        samplers: webgpu ? ["ktex", ...(depthRead ? ["kdepthTex"] : [])] : ["ktex", "ks0", "ks1", "ks2", "ks3", "kl", ...(this.sorted ? ["kidx"] : []), ...(this.trail ? ["khist"] : []), ...(depthRead ? ["kdepthTex"] : [])],
        ...(webgpu ? { storageBuffers: ["ks", "ku", "kl", ...(this.sorted ? ["kidx"] : []), ...(this.trail ? ["khist"] : [])], shaderLanguage: ShaderLanguage.WGSL } : {}),
        defines: [...overdraw.defines],
        needAlphaBlending: true,
      },
    );
    const m = this.material;
    m.backFaceCulling = false;
    m.disableDepthWrite = out.type !== "mesh";
    m.alphaMode = this.halfRes
      ? halfResAlphaMode(out.settings.blending === "additive") // into the premultiplied half-res target (ADR 0673)
      : out.settings.blending === "additive"
        ? Constants.ALPHA_ADD
        : out.settings.blending === "premultiplied"
          ? Constants.ALPHA_PREMULTIPLIED
          : Constants.ALPHA_COMBINE;
    // ADR 0779 §3, §5: particles are a transparent surface blended as their settings say; their render order is their
    // priority. Mesh particles write depth but stay blended (no depth prepass: they don't draw into the geometry pass).
    // ADR 0780 §1.4: they write no velocity, so the upscaler's reactive mask is raised to `PARTICLE_REACTIVE` under them.
    stampSurface(m, surfaceOf("transparent", out.settings.blending, false, out.settings.renderOrder, false, PARTICLE_REACTIVE));
    m.setTexture("ktex", texture);
    m.setVector4("kdraw", new Vector4(DRAW_MODE[out.type] ?? 0, out.settings.speedScale, out.settings.lengthScale, out.tiles[0]));
    m.setVector4("kdraw2", new Vector4(out.blendTiles ? 1 : 0, this.soft?.softness ?? 0, out.settings.blending === "premultiplied" ? 1 : 0, out.settings.blending === "additive" ? 1 : 0));
    useHeightFog(m, scene);
    useOverdraw(m, scene, "transparent");
    m.setVector4("kdraw3", new Vector4(out.tiles[1], 0, 0, 0));
    m.setVector4("kdraw4", new Vector4(this.limits[0], this.limits[1], this.limits[2], 1));
    this.intensity = out.settings.intensity ?? 1;
    this.lit = out.settings.lighting === "lit";
    m.setVector4("klight", new Vector4(this.intensity, this.intensity, this.intensity, 1));
    m.onBindObservable.add(() => {
      const cam = scene.activeCamera;
      const effect = m.getEffect();
      if (!cam || !effect) return;
      effect.setVector3("kcam", cam.globalPosition);
      // The camera drawing now: its projection's y scale sizes the screen-size cap.
      effect.setFloat4("kdraw4", this.limits[0], this.limits[1], this.limits[2], cam.getProjectionMatrix().m[5]);
      if (this.halfRes) {
        // The camera drawing now: its half-size depth (ADR 0673), which the soft fade reads too.
        const map = this.halfDepth(cam);
        effect.setTexture("kdepthTex", map);
        const s = map.getSize();
        effect.setFloat4("ksoft", s.width, s.height, 0, 0);
      } else if (this.soft) {
        // The camera drawing now: each camera has its own depth (ADR 0109).
        const map = this.softDepth(cam);
        effect.setTexture("kdepthTex", map);
        const s = map.getSize();
        effect.setFloat4("ksoft", s.width, s.height, 0, 0);
      }
    });
    this.mesh.material = m;
    this.mesh.alwaysSelectAsActiveMesh = true;
    this.mesh.isPickable = false;
    this.mesh.forcedInstanceCount = kernel.capacity;
    this.mesh.doNotSyncBoundingInfo = true;
    if (this.halfRes) drawAtHalfResolution(this.mesh, true);
  }

  /** The half-size depth of the camera drawing (ADR 0673), or an empty one (every particle passes) before it exists. */
  private halfDepth(cam: Camera | null): BaseTexture {
    return (cam instanceof TargetCamera ? lowResDepth(this.scene, cam) : null) ?? emptyLowResDepth(this.scene);
  }

  /**
   * The scene depth of the camera drawing for the soft fade, or an empty one (nothing drawn: no fade) while it has none
   * (no camera, the frame graph rebuilding, a view it doesn't draw). A depth is always bound: WebGPU can't draw a
   * material with a texture missing from its bind group.
   */
  private softDepth(cam: Camera | null): BaseTexture {
    return this.soft?.depth.map(cam) ?? emptyLowResDepth(this.scene);
  }

  /** How far a mesh output's model reaches per unit of size (its bounds' padding, ADR 0670 §3). */
  static meshReach(mesh: ModelMesh | undefined): number {
    return mesh?.data ? modelReach(mesh.data.positions) : Math.sqrt(3) / 2;
  }

  isReady(): boolean {
    return this.mesh.isReady(true);
  }

  /**
   * Bind this frame's state (ping-pong buffers change every frame), drawing only what lives (ADR 0670 §2, §3).
   * `warm`: every slot, shown (the warm-up draws it once with nothing alive, to make its pipelines).
   */
  update(warm = false): void {
    if (this.cutout) {
      // The fitted polygon replaces the quad in place (ADR 0670 §1): the simulation and material stay.
      const poly = this.cutout();
      if (poly !== undefined) {
        this.cutout = null;
        if (poly) quadGeometry(poly).applyToMesh(this.mesh, true);
      }
    }
    if (this.live && !this.live.apply(this.mesh, warm)) return; // nothing to draw: nothing to bind
    const src = this.source as BabylonRun;
    src.bind(this.material);
    const cam = this.scene.activeCamera;
    if (cam) this.material.setVector4("kdraw4", this.limitsVec.set(this.limits[0], this.limits[1], this.limits[2], cam.getProjectionMatrix().m[5]));
    if (this.sorted) {
      sortRunOnce(this.scene, src); // once a frame per system, for the active camera (split-screen views share its order)
      src.bindSort(this.material); // always: the shader reads the pairs on every draw
    }
    if (this.trail) {
      src.bindTrail(this.material);
      const out = this.kernel.outputs[this.output];
      this.material.setVector4("ktrail", new Vector4(src.lastUniforms[1 * 4 + 3] ?? 0, this.kernel.trail!, 0, out.trail!.widthRow));
    }
    if (cam) this.material.setVector3("kcam", cam.globalPosition ?? Vector3.Zero());
    if (this.lit) {
      fogLight(this.scene, this.light); // ADR 0706: as a lit Fog is lit (ADR 0701)
      const k = this.intensity;
      this.material.setVector4("klight", this.lightVec.set(this.light[0]! * k, this.light[1]! * k, this.light[2]! * k, 1));
    }
    if (this.halfRes) this.material.setTexture("kdepthTex", this.halfDepth(cam)); // bound per camera while drawing, too
    else if (this.soft) {
      // Bound per camera while drawing (onBind); set here too so the material has a texture to compile with.
      this.material.setTexture("kdepthTex", this.softDepth(cam));
    }
  }

  dispose(): void {
    this.mesh.dispose(false, false);
    this.material.dispose(false, false);
  }
}
