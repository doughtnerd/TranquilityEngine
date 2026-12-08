/**
 * The GPU wake field on Babylon (ADR 0665): the `WakeFieldDevice` the renderer-neutral `WakeFieldRunner` drives. Its
 * state targets are float render targets of the field's size (RGBA32F where the engine can render to it, else RGBA16F,
 * read at texel centres); the packed field the water reads is RGBA16F, filtered, so it reads it once a pixel; its
 * kernels the KSL of `wakeFieldKernels.ts` compiled to the engine's language and drawn with `EffectRenderer`, one
 * full-target triangle pair each. `packed` is what the water material binds as `mycoWakeField`.
 *
 * Footprint images (ADR 0665) come from `image(reference)`, the renderer's texture library (null while loading); the
 * tile kernel draws each into the footprint atlas, a pair of 8-bit targets of `WAKE_GPU_ATLAS` a side, filtered.
 *
 * `run` does nothing until every kernel has compiled (the plan keeps what it hasn't run: shifts add up, a clear and a
 * new mask wait).
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import type { RenderTargetWrapper } from "@babylonjs/core/Engines/renderTargetWrapper.js";
import { EffectRenderer, EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import "@babylonjs/core/Shaders/postprocess.vertex.js";
import "@babylonjs/core/ShadersWGSL/postprocess.vertex.js";
import { WAKE_KERNELS, WakeFieldRunner, type WakeFieldDevice, type WakeKernel, type WakeTexture } from "../water/wakeFieldKernels";
import { WAKE_GPU_ATLAS, WAKE_GPU_BODIES_WIDTH, type WakeFieldPlan } from "../water/wakeFieldPlan";

const TARGETS = ["state0", "state1", "stamp0", "stamp1", "packed"] as const;
const ATLASES = ["atlas0", "atlas1"] as const;
type Target = (typeof TARGETS)[number] | (typeof ATLASES)[number];

/** Each kernel's uniforms and samplers (as its KSL declares them). */
const BINDINGS: Record<WakeKernel, { uniforms: string[]; samplers: string[] }> = {
  shift: { uniforms: ["wfGrid", "wfShift"], samplers: ["wfSource"] },
  stamp: { uniforms: ["wfGrid", "wfCounts"], samplers: ["wfBodies"] },
  wave: { uniforms: ["wfGrid", "wfStep", "wfFlags", "wfCounts"], samplers: ["wfState", "wfStampNow", "wfStampPrev", "wfSolid", "wfBodies", "wfFootprints"] },
  foam: { uniforms: ["wfGrid", "wfFade"], samplers: ["wfState"] },
  pack: { uniforms: ["wfGrid"], samplers: ["wfState"] },
  tile: { uniforms: ["wfTile"], samplers: ["wfImage", "wfAtlasPrev"] },
};

/** Registers each kernel's fragment shader in Babylon's shader store (once). */
function registerKernels(): void {
  for (const kernel of Object.keys(WAKE_KERNELS) as WakeKernel[]) {
    const { source, entry } = WAKE_KERNELS[kernel];
    const name = `mycoWake_${kernel}FragmentShader`;
    if (ShaderStore.ShadersStoreWGSL[name]) continue;
    ShaderStore.ShadersStoreWGSL[name] = `varying vUV: vec2f;\n${source.text("wgsl")}\n@fragment\nfn main(input: FragmentInputs) -> FragmentOutputs {\n  fragmentOutputs.color = ${entry}(fragmentInputs.vUV);\n}\n`;
    ShaderStore.ShadersStore[name] = `precision highp float;\nvarying vec2 vUV;\n${source.text("glsl")}\nvoid main(void) {\n  gl_FragColor = ${entry}(vUV);\n}\n`;
  }
}

/** Whether `engine` can render to a float format for the state, and to a filterable half-float one for the packed field. */
export function canRunWakeFieldOnGpu(engine: AbstractEngine): boolean {
  const caps = engine.getCaps();
  return !!caps.textureHalfFloatRender && !!caps.textureHalfFloatLinearFiltering;
}

/** @internal One GPU wake field: its targets, uploaded textures, kernels and runner, for one field size. */
export class BabylonWakeField implements WakeFieldDevice {
  /** What the water material binds: the packed field (height, ∂h/∂x, ∂h/∂z, foam). */
  readonly packed: BaseTexture;
  private readonly engine: AbstractEngine;
  private readonly targets = new Map<Target, RenderTargetWrapper>();
  private readonly bodies: RawTexture;
  private solid: RawTexture;
  private readonly solidBlank: RawTexture;
  private readonly renderer: EffectRenderer;
  private readonly wrappers = new Map<WakeKernel, EffectWrapper>();
  private readonly runner = new WakeFieldRunner(this);

  constructor(
    private readonly scene: Scene,
    readonly resolution: number,
    private readonly image: (reference: string) => Texture | null = () => null,
  ) {
    const engine = (this.engine = scene.getEngine());
    registerKernels();
    const type = engine.getCaps().textureFloatRender ? Constants.TEXTURETYPE_FLOAT : Constants.TEXTURETYPE_HALF_FLOAT;
    const target = (t: Target, size: number, textureType: number, samplingMode: number) =>
      this.targets.set(t, engine.createRenderTargetTexture(size, {
        type: textureType, format: Constants.TEXTUREFORMAT_RGBA, samplingMode,
        generateMipMaps: false, generateDepthBuffer: false, generateStencilBuffer: false, label: `myco-wake-${t}`,
      }));
    // The simulation's state at full precision where it can be rendered, read at texel centres.
    for (const t of TARGETS) if (t !== "packed") target(t, resolution, type, Constants.TEXTURE_NEAREST_SAMPLINGMODE);
    // What the water reads, filtered: half float (heights and slopes to about a thousandth), one bilinear read a pixel.
    target("packed", resolution, Constants.TEXTURETYPE_HALF_FLOAT, Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
    // The footprints: 0–1 masks, 8-bit as their images are, filtered.
    for (const t of ATLASES) target(t, WAKE_GPU_ATLAS, Constants.TEXTURETYPE_UNSIGNED_BYTE, Constants.TEXTURE_BILINEAR_SAMPLINGMODE);
    this.packed = new BaseTexture(scene, this.targets.get("packed")!.texture);
    this.bodies = RawTexture.CreateRGBATexture(new Float32Array(WAKE_GPU_BODIES_WIDTH * 2 * 4), WAKE_GPU_BODIES_WIDTH, 2, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
    this.solidBlank = this.solidTexture(new Uint8Array(4), 1);
    this.solid = this.solidBlank;
    this.renderer = new EffectRenderer(engine);
    const language = engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL;
    for (const kernel of Object.keys(WAKE_KERNELS) as WakeKernel[]) {
      const b = BINDINGS[kernel];
      this.wrappers.set(kernel, new EffectWrapper({
        engine, name: `mycoWake_${kernel}`, fragmentShader: `mycoWake_${kernel}`, useShaderStore: true,
        uniformNames: ["scale", ...b.uniforms], samplerNames: b.samplers, shaderLanguage: language,
      }));
    }
  }

  /** Whether every kernel has compiled. */
  ready(): boolean {
    for (const w of this.wrappers.values()) if (!w.effect.isReady()) return false;
    return true;
  }

  /** Runs `plan`'s frame on the GPU; false (and nothing run) until the kernels have compiled. */
  run(plan: WakeFieldPlan): boolean {
    if (!this.ready()) return false;
    this.renderer.saveStates();
    try {
      this.runner.run(plan);
    } finally {
      this.renderer.restoreStates();
      this.engine.restoreDefaultFramebuffer(true);
    }
    return true;
  }

  draw(kernel: WakeKernel, target: WakeTexture, uniforms: Readonly<Record<string, readonly number[]>>, textures: Readonly<Record<string, WakeTexture>>): void {
    const rt = this.targets.get(target as Target)!;
    const wrapper = this.wrappers.get(kernel)!;
    const engine = this.engine;
    engine.bindFramebuffer(rt, 0, undefined, undefined, true);
    this.renderer.setViewport();
    engine.setAlphaMode(Constants.ALPHA_DISABLE); // data, not colour: and a float32 target can't blend (WebGPU rejects the pipeline)
    this.renderer.applyEffectWrapper(wrapper);
    const effect = wrapper.effect;
    effect.setFloat2("scale", 1, 1);
    for (const [name, v] of Object.entries(uniforms)) effect.setFloat4(name, v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 0);
    for (const [name, t] of Object.entries(textures)) {
      if (t === "bodies") effect.setTexture(name, this.bodies);
      else if (t.startsWith("image:")) effect.setTexture(name, this.image(t.slice(6)));
      else if (t === "solid") effect.setTexture(name, this.solid);
      else effect._bindTexture(name, this.targets.get(t as Target)!.texture);
    }
    this.renderer.draw();
    engine.unBindFramebuffer(rt, true);
  }

  clear(target: WakeTexture): void {
    const rt = this.targets.get(target as Target)!;
    this.engine.bindFramebuffer(rt, 0, undefined, undefined, true);
    this.engine.clear({ r: 0, g: 0, b: 0, a: 0 }, true, false, false);
    this.engine.unBindFramebuffer(rt, true);
  }

  uploadBodies(texels: Float32Array): void {
    this.bodies.update(texels);
  }

  imageReady(image: string): boolean {
    return !!this.image(image)?.isReady();
  }

  uploadSolid(texels: Uint8Array | null, n: number): void {
    if (!texels) {
      if (this.solid !== this.solidBlank) this.solid.dispose();
      this.solid = this.solidBlank;
      return;
    }
    if (this.solid !== this.solidBlank && this.solid.getSize().width === n) this.solid.update(texels);
    else {
      if (this.solid !== this.solidBlank) this.solid.dispose();
      this.solid = this.solidTexture(texels, n);
    }
  }

  dispose(): void {
    for (const w of this.wrappers.values()) w.dispose();
    this.renderer.dispose();
    this.scene.removeTexture(this.packed); // a view of the packed target, which disposes its texture
    for (const rt of this.targets.values()) rt.dispose();
    this.bodies.dispose();
    if (this.solid !== this.solidBlank) this.solid.dispose();
    this.solidBlank.dispose();
  }

  /** One byte a cell, 255 for solid; read as 0–1 in the kernels' `.x`. */
  private solidTexture(texels: Uint8Array, n: number): RawTexture {
    return new RawTexture(texels, n, n, Constants.TEXTUREFORMAT_R, this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_UNSIGNED_BYTE);
  }
}
