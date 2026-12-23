/**
 * Volumetric clouds on Babylon (ADR 0689): the GPU half of `render/clouds/`. It draws the KSL kernels of
 * `cloudShader.ts` with `EffectRenderer`, one full-target triangle pair each, before the frame graph runs (the sky
 * calls it from its `beforeFrame`, where it bakes):
 *
 * - once, the tiling noises into their slice atlases (RGBA8, filtered), generated on the GPU, not shipped;
 * - each frame, for the main view's camera: the march into a target of a quarter of the view's pixels (RGBA16F:
 *   premultiplied light, transmittance), then the temporal resolve of it and the reprojected history into the next of
 *   two history targets, which the sky samples by direction (`rows`) and composites over the sky (`skyShader.ts`).
 *   The view's pixels are the ones the frame draws (ADR 0821 gap 38): the targets are made for the largest size the view
 *   draws at, a frame marches into the bottom-left part of them that its size asks for (`cloudRegion`) and every read
 *   takes that part, so dynamic resolution moves the march's cost and never remakes a target or restarts the history;
 * - every `CLOUD_SHADOW_INTERVAL` frames, the top-down cloud shadow map around the camera (`CLOUD_SHADOW_SIZE`²),
 *   whose centre texels are read back (asynchronously) into `sunShadow`, the sunlight let through at the camera,
 *   which the sky multiplies into the sun it contributes to the lighting rig (ADR 0252).
 *
 * Nothing per frame allocates but Babylon's own calls. The scene depth isn't needed: the sky box only covers pixels
 * no geometry drew, so geometry is always in front of the clouds (geometry inside the shell is out of scope).
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { RenderTargetWrapper } from "@babylonjs/core/Engines/renderTargetWrapper.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { EffectRenderer, EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Viewport } from "@babylonjs/core/Maths/math.viewport.js";
import type { Scene } from "@babylonjs/core/scene.js";
import "@babylonjs/core/Shaders/postprocess.vertex.js";
import "@babylonjs/core/ShadersWGSL/postprocess.vertex.js";
import {
  CLOUD_HISTORY_BLEND, CLOUD_NOISE, CLOUD_SHADOW_EXTENT, CLOUD_SHADOW_INTERVAL, CLOUD_SHADOW_TRACE, CLOUD_SHADOW_SIZE, CLOUD_UNIFORMS, CloudShadowFilter, CloudView,
  cloudAtlasSize, cloudJitter, cloudRegion, cloudTargetSize, matrixRows, packCloudUniforms, wholeCloudRegion, type CloudFrameInput,
} from "../../clouds/cloudFrame";
import { CLOUD_KERNELS, type CloudKernel } from "../../clouds/cloudShader";
import { drawnViewport } from "../drawnSize";
import { sceneOrigin } from "../sceneRenderSpace";

/** Registers each kernel's fragment shader in Babylon's shader store (once). */
function registerKernels(): void {
  for (const kernel of Object.keys(CLOUD_KERNELS) as CloudKernel[]) {
    const { source, entry } = CLOUD_KERNELS[kernel];
    const name = `mycoCloud_${kernel}FragmentShader`;
    if (ShaderStore.ShadersStoreWGSL[name]) continue;
    ShaderStore.ShadersStoreWGSL[name] = `varying vUV: vec2f;\n${source.text("wgsl")}\n@fragment\nfn main(input: FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = ${entry}(fragmentInputs.vUV);\n}\n`;
    ShaderStore.ShadersStore[name] = `precision highp float;\nvarying vec2 vUV;\n${source.text("glsl")}\nvoid main(void) {\n  gl_FragColor = ${entry}(vUV);\n}\n`;
  }
}

/** Texels read back from the shadow map's centre (a square this many a side). */
const READ = 4;

/** What the clouds draw from this frame (the sky's settings and clock, the tier's quality). */
export type CloudInput = Omit<CloudFrameInput, "camera" | "bake">;

/** @internal One scene's volumetric clouds: noise, march, history and shadow targets, and their kernels. */
export class BabylonClouds {
  /**
   * The rotation-only view-projection the last march was drawn with, as four row vec4s (the sky's `cloudVP0..3`), then
   * the part of the targets it covers (the sky's `cloudView`: shares, then the farthest a read may reach).
   */
  readonly rows = new Float32Array(20);
  private readonly engine: AbstractEngine;
  private readonly renderer: EffectRenderer;
  private readonly wrappers = new Map<CloudKernel, EffectWrapper>();
  private readonly view = new CloudView();
  private readonly shadowFilter = new CloudShadowFilter();
  private readonly packed = new Float32Array(CLOUD_UNIFORMS.length * 4);
  private readonly bakePacked = new Float32Array(CLOUD_UNIFORMS.length * 4);
  private readonly matrices = new Float32Array(32);
  /**
   * The read-back's buffer, a whole WebGPU copy row (256 bytes) per row read: Babylon copies the padded rows into a
   * buffer it is given and only then packs them, so one of the packed size (READ² × 4) kept the first row and padding,
   * and the shadow read back a quarter of what the map held (ADR 0723).
   */
  private readonly readBuffer = new Uint8Array(Math.max(256, READ * 4) * READ);
  private readonly cameraPosition = [0, 0, 0];
  /** The world x, z the shadow map was last drawn around. */
  private readonly shadowCenter = [0, 0];
  private readonly mapView = { texture: null as unknown as BaseTexture, x: 0, z: 0, extent: CLOUD_SHADOW_EXTENT };
  /** This frame's input with the camera's position (reused). */
  private readonly input: CloudFrameInput = { settings: null!, time: 0, seconds: 0, rotation: 0, camera: this.cameraPosition, quality: "off" };
  private readonly noiseBinding: Record<string, RenderTargetWrapper> = {};
  private readonly historyBinding: Record<string, RenderTargetWrapper> = {};
  private readonly none: Record<string, RenderTargetWrapper> = {};
  /** The resolve may use the history this frame. */
  private keep = false;
  private base: RenderTargetWrapper | null = null;
  private detail: RenderTargetWrapper | null = null;
  private current: RenderTargetWrapper | null = null;
  private readonly history: (RenderTargetWrapper | null)[] = [null, null];
  private readonly historyTextures: (BaseTexture | null)[] = [null, null];
  private shadow: RenderTargetWrapper | null = null;
  private shadowTexture: BaseTexture | null = null;
  private noiseTextures: { base: BaseTexture; detail: BaseTexture } | null = null;
  /** The march targets' allocated size (texels): a quarter of the view's largest size. */
  private width = 0;
  private height = 0;
  /** This frame's part of them, and last frame's shares (where the history was written). */
  private readonly region = wholeCloudRegion();
  private readonly previousShare = [1, 1];
  private readonly part = new Viewport(0, 0, 1, 1);
  private readonly largest = { width: 1, height: 1 };
  private readonly now = { width: 1, height: 1 };
  private frame = 0;
  private latest = 0;
  private marched = false;
  private reading = false;
  private sampled = false;
  private lastTime = 0;
  private disposed = false;

  constructor(private readonly scene: Scene) {
    const engine = (this.engine = scene.getEngine());
    registerKernels();
    this.renderer = new EffectRenderer(engine);
    const language = engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL;
    for (const kernel of Object.keys(CLOUD_KERNELS) as CloudKernel[]) {
      const k = CLOUD_KERNELS[kernel];
      this.wrappers.set(kernel, new EffectWrapper({
        engine, name: `mycoCloud_${kernel}`, fragmentShader: `mycoCloud_${kernel}`, useShaderStore: true,
        uniformNames: ["scale", ...k.uniforms], samplerNames: [...k.samplers], shaderLanguage: language,
      }));
    }
  }

  /** Whether a march has been resolved: the sky may composite `texture` by `rows`. */
  get drawn(): boolean {
    return this.marched;
  }

  /** The resolved clouds (premultiplied light, transmittance), or null before the first march. */
  get texture(): BaseTexture | null {
    return this.marched ? this.historyTextures[this.latest] : null;
  }

  /** The noise atlases (for the sky bake's inline march), or null until generated. */
  get noise(): { base: BaseTexture; detail: BaseTexture } | null {
    return this.noiseTextures;
  }

  /** The sunlight the clouds let through at the camera (0–1), or undefined before the shadow map's first read-back. */
  get sunShadow(): number | undefined {
    return this.sampled ? this.shadowFilter.value : undefined;
  }

  /**
   * ADR 0723: the shadow map for surfaces to read, once it has been drawn and read back: its texture, the render-space x and
   * z of its centre (the camera when it was drawn) and its size in metres. Undefined before then.
   */
  get shadowMap(): { readonly texture: BaseTexture; readonly x: number; readonly z: number; readonly extent: number } | undefined {
    if (!this.sampled || !this.shadowTexture) return undefined;
    this.mapView.texture = this.shadowTexture;
    // The centre is kept in world space; surfaces read the map in render space (ADR 0786 §3.2).
    const o = sceneOrigin(this.scene);
    this.mapView.x = this.shadowCenter[0]! - o.x;
    this.mapView.z = this.shadowCenter[1]! - o.z;
    return this.mapView;
  }

  /**
   * The camera's world position (ADR 0786 §3.2: the Babylon camera is in render space): the clouds are laid out in the
   * world, so they don't move when the render origin does.
   */
  private placeCamera(camera: TargetCamera): void {
    const p = camera.globalPosition, o = sceneOrigin(this.scene);
    this.cameraPosition[0] = p.x + o.x;
    this.cameraPosition[1] = p.y + o.y;
    this.cameraPosition[2] = p.z + o.z;
  }

  /** The sky bake's cloud uniforms (`CLOUD_UNIFORMS`, the bake's reduced march) for `input` at the last camera position. */
  bakeUniforms(input: CloudInput): Float32Array {
    return packCloudUniforms({ ...input, camera: this.cameraPosition, bake: true }, this.bakePacked);
  }

  private take(input: CloudInput): void {
    const f = this.input;
    f.settings = input.settings;
    f.time = input.time;
    f.seconds = input.seconds;
    f.rotation = input.rotation;
    f.quality = input.quality;
    f.skyAmbient = input.skyAmbient;
  }

  /** Whether the kernels are compiled: every one, or (`"shadow"`) the noise and shadow kernels alone. */
  private ready(only?: "shadow"): boolean {
    for (const [kernel, w] of this.wrappers) {
      if (only && kernel !== "shadow" && kernel !== "noiseBase" && kernel !== "noiseDetail") continue;
      if (!w.effect.isReady()) return false;
    }
    return true;
  }

  /**
   * Draw this frame's clouds for `camera` (before the frame graph): noise first if it hasn't been made, then the march,
   * the resolve and, every few frames, the shadow map. False (nothing drawn) while the kernels compile.
   */
  render(camera: TargetCamera, input: CloudInput): boolean {
    if (this.disposed || !this.ready()) return false;
    const engine = this.engine;
    const now = performance.now() / 1000;
    const dt = this.lastTime ? Math.min(1, now - this.lastTime) : 0;
    this.lastTime = now;
    this.renderer.saveStates();
    try {
      if (!this.noiseTextures) this.makeNoise();
      // ADR 0821 gap 38: the targets for the largest size the view draws at; this frame marches the part its size asks for.
      const viewport = drawnViewport(camera);
      if (viewport) {
        this.largest.width = viewport.allocatedWidth;
        this.largest.height = viewport.allocatedHeight;
        this.now.width = viewport.width;
        this.now.height = viewport.height;
      } else {
        const vp = camera.viewport; // a camera no frame draws: the canvas's part of it
        this.largest.width = this.now.width = Math.max(1, Math.round(engine.getRenderWidth() * vp.width));
        this.largest.height = this.now.height = Math.max(1, Math.round(engine.getRenderHeight() * vp.height));
      }
      const [w, h] = cloudTargetSize(this.largest.width, this.largest.height);
      if (w !== this.width || h !== this.height) this.resize(w, h);
      const region = cloudRegion(this.largest, this.now, this.region);
      this.part.width = region.shareX;
      this.part.height = region.shareY;

      this.placeCamera(camera);
      this.keep = this.view.update(camera.getViewMatrix().m, camera.getProjectionMatrix().m) && this.marched;
      matrixRows(this.view.inverse, this.matrices, 0);
      matrixRows(this.view.previous, this.matrices, 16);
      this.take(input);
      packCloudUniforms(this.input, this.packed);

      this.draw("march", this.current!, this.noiseBinding);
      const prev = this.latest;
      const next = 1 - prev;
      this.historyBinding.cloudCurrent = this.current!;
      this.historyBinding.cloudHistory = this.history[prev]!;
      this.draw("resolve", this.history[next]!, this.historyBinding);
      this.latest = next;
      this.marched = true;
      matrixRows(this.view.viewProjection, this.rows, 0);
      this.rows[16] = region.shareX;
      this.rows[17] = region.shareY;
      this.rows[18] = region.maxU;
      this.rows[19] = region.maxV;
      this.previousShare[0] = region.shareX; // the next resolve reads this frame's history where it was written
      this.previousShare[1] = region.shareY;

      if (this.frame % CLOUD_SHADOW_INTERVAL === 0) {
        this.shadowCenter[0] = this.cameraPosition[0]!;
        this.shadowCenter[1] = this.cameraPosition[2]!;
        this.draw("shadow", this.shadow!, this.noiseBinding);
        this.readShadow();
      }
      this.frame++;
    } finally {
      this.renderer.restoreStates();
      engine.restoreDefaultFramebuffer(true);
    }
    if (this.sampled) this.shadowFilter.step(dt);
    return true;
  }

  /**
   * Only the cloud shadow at the camera (the tier's `volumetricClouds: "off"`, where the sky draws the layers flat): the
   * shadow map every few frames and its read-back into `sunShadow`, so the sun the lighting gets is the one the marched
   * clouds would let through, and a tier without the march isn't lit by a sun several times brighter. `input.quality`
   * names the layers' quality to pack (any but `off`); nothing is marched, and the march's history is dropped. As Unreal
   * keeps a sky's cloud shadow on its sun at every scalability level. False while the kernels compile.
   */
  renderShadow(camera: TargetCamera, input: CloudInput): boolean {
    if (this.disposed || !this.ready("shadow")) return false;
    const now = performance.now() / 1000;
    const dt = this.lastTime ? Math.min(1, now - this.lastTime) : 0;
    this.lastTime = now;
    if (this.marched) {
      this.marched = false;
      this.view.reset();
    }
    if (this.frame % CLOUD_SHADOW_INTERVAL === 0 || !this.noiseTextures) {
      this.renderer.saveStates();
      try {
        if (!this.noiseTextures) this.makeNoise();
        this.placeCamera(camera);
        this.take(input);
        packCloudUniforms(this.input, this.packed);
        this.shadowCenter[0] = this.cameraPosition[0]!;
        this.shadowCenter[1] = this.cameraPosition[2]!;
        this.draw("shadow", this.shadow!, this.noiseBinding);
        this.readShadow();
      } finally {
        this.renderer.restoreStates();
        this.engine.restoreDefaultFramebuffer(true);
      }
    }
    this.frame++;
    if (this.sampled) this.shadowFilter.step(dt);
    return true;
  }

  /** Forget the history and the shadow (the clouds stopped drawing; the next march starts afresh). */
  reset(): void {
    this.view.reset();
    this.marched = false;
    this.sampled = false;
    this.shadowFilter.reset();
  }

  /** A kernel's own uniforms beside the packed ones (from this frame's fields). */
  private setUniforms(kernel: CloudKernel, effect: EffectWrapper["effect"]): void {
    const m = this.matrices;
    if (kernel === "noiseBase" || kernel === "noiseDetail") return;
    if (kernel === "shadow") {
      effect.setFloat4("cvShadow", CLOUD_SHADOW_EXTENT, CLOUD_SHADOW_TRACE, 0, 0);
      return;
    }
    effect.setFloat4("cvInv0", m[0]!, m[1]!, m[2]!, m[3]!);
    effect.setFloat4("cvInv1", m[4]!, m[5]!, m[6]!, m[7]!);
    effect.setFloat4("cvInv2", m[8]!, m[9]!, m[10]!, m[11]!);
    effect.setFloat4("cvInv3", m[12]!, m[13]!, m[14]!, m[15]!);
    if (kernel === "march") {
      effect.setFloat4("cvTarget", this.region.width, this.region.height, cloudJitter(this.frame), 0);
      return;
    }
    effect.setFloat4("cvPrev0", m[16]!, m[17]!, m[18]!, m[19]!);
    effect.setFloat4("cvPrev1", m[20]!, m[21]!, m[22]!, m[23]!);
    effect.setFloat4("cvPrev2", m[24]!, m[25]!, m[26]!, m[27]!);
    effect.setFloat4("cvPrev3", m[28]!, m[29]!, m[30]!, m[31]!);
    effect.setFloat4("cvResolve", CLOUD_HISTORY_BLEND, this.keep ? 1 : 0, 1 / this.width, 1 / this.height);
    effect.setFloat4("cvRegion", this.region.shareX, this.region.shareY, this.previousShare[0]!, this.previousShare[1]!);
  }

  private target(width: number, height: number, type: number, label: string, mode = Constants.TEXTURE_BILINEAR_SAMPLINGMODE): RenderTargetWrapper {
    return this.engine.createRenderTargetTexture({ width, height }, {
      type, format: Constants.TEXTUREFORMAT_RGBA, samplingMode: mode,
      generateMipMaps: false, generateDepthBuffer: false, generateStencilBuffer: false, label,
    });
  }

  /** The noise atlases, generated once (they tile, wrapped by the kernels themselves: clamped sampling). */
  private makeNoise(): void {
    const [bw, bh] = cloudAtlasSize(CLOUD_NOISE.base);
    const [dw, dh] = cloudAtlasSize(CLOUD_NOISE.detail);
    this.base = this.target(bw, bh, Constants.TEXTURETYPE_UNSIGNED_BYTE, "myco-cloud-noise-base");
    this.detail = this.target(dw, dh, Constants.TEXTURETYPE_UNSIGNED_BYTE, "myco-cloud-noise-detail");
    this.draw("noiseBase", this.base, this.none);
    this.draw("noiseDetail", this.detail, this.none);
    this.noiseBinding.cloudBase = this.base;
    this.noiseBinding.cloudDetail = this.detail;
    this.noiseTextures = { base: new BaseTexture(this.scene, this.base.texture), detail: new BaseTexture(this.scene, this.detail.texture) };
    const shadowType = Constants.TEXTURETYPE_UNSIGNED_BYTE; // read back as bytes
    this.shadow = this.target(CLOUD_SHADOW_SIZE, CLOUD_SHADOW_SIZE, shadowType, "myco-cloud-shadow");
    this.shadowTexture = new BaseTexture(this.scene, this.shadow.texture);
  }

  /** (Re)make the march and history targets for a view size; the history starts again. */
  private resize(width: number, height: number): void {
    this.disposeTargets();
    const caps = this.engine.getCaps();
    const type = caps.textureHalfFloatRender ? Constants.TEXTURETYPE_HALF_FLOAT : Constants.TEXTURETYPE_UNSIGNED_BYTE;
    this.current = this.target(width, height, type, "myco-cloud-march");
    for (let i = 0; i < 2; i++) {
      this.history[i] = this.target(width, height, type, `myco-cloud-history${i}`);
      this.historyTextures[i] = new BaseTexture(this.scene, this.history[i]!.texture);
    }
    this.width = width;
    this.height = height;
    this.marched = false;
    this.previousShare[0] = this.previousShare[1] = 1;
    this.view.reset();
  }

  private draw(kernel: CloudKernel, target: RenderTargetWrapper, textures: Record<string, RenderTargetWrapper>): void {
    const wrapper = this.wrappers.get(kernel)!;
    const engine = this.engine;
    engine.bindFramebuffer(target, 0, undefined, undefined, true);
    if (kernel === "march" || kernel === "resolve") this.renderer.setViewport(this.part); // the frame's part of the targets
    else this.renderer.setViewport();
    this.renderer.applyEffectWrapper(wrapper);
    const effect = wrapper.effect;
    effect.setFloat2("scale", 1, 1);
    if (kernel === "march" || kernel === "shadow") {
      const u = this.packed;
      for (let i = 0; i < CLOUD_UNIFORMS.length; i++) effect.setFloat4(CLOUD_UNIFORMS[i]!, u[i * 4]!, u[i * 4 + 1]!, u[i * 4 + 2]!, u[i * 4 + 3]!);
    }
    this.setUniforms(kernel, effect);
    for (const name in textures) effect._bindTexture(name, textures[name]!.texture);
    this.renderer.draw();
    engine.unBindFramebuffer(target, true);
  }

  /** Read the shadow map's centre texels back (one read at a time) into the filter. */
  private readShadow(): void {
    if (this.reading || !this.shadowTexture) return;
    const at = (CLOUD_SHADOW_SIZE - READ) / 2;
    const read = this.shadowTexture.readPixels(0, 0, this.readBuffer, true, false, at, at, READ, READ);
    if (!read) return;
    this.reading = true;
    read
      .then((data) => {
        if (this.disposed) return;
        const bytes = data instanceof Uint8Array ? data : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        let sum = 0;
        for (let i = 0; i < READ * READ; i++) sum += bytes[i * 4]!;
        const first = !this.sampled;
        this.shadowFilter.sample(sum / (READ * READ * 255));
        this.sampled = true;
        if (first) this.shadowFilter.step(10); // the first sample counts at once
      })
      .catch(() => {})
      .finally(() => (this.reading = false));
  }

  private disposeTargets(): void {
    for (let i = 0; i < 2; i++) {
      if (this.historyTextures[i]) this.scene.removeTexture(this.historyTextures[i]!);
      this.history[i]?.dispose();
      this.history[i] = null;
      this.historyTextures[i] = null;
    }
    this.current?.dispose();
    this.current = null;
  }

  dispose(): void {
    this.disposed = true;
    this.disposeTargets();
    for (const w of this.wrappers.values()) w.dispose();
    this.renderer.dispose();
    if (this.noiseTextures) {
      this.scene.removeTexture(this.noiseTextures.base);
      this.scene.removeTexture(this.noiseTextures.detail);
    }
    if (this.shadowTexture) this.scene.removeTexture(this.shadowTexture);
    this.base?.dispose();
    this.detail?.dispose();
    this.shadow?.dispose();
  }
}
