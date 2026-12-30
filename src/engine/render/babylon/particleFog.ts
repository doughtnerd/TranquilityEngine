// Internal (ADR 0675): kernel particles' Volumetric Fog outputs feeding the scene's volumetric fog. A Volumetric Fog
// output draws nothing itself (no mesh, no draw from `particleDraw.ts`): each live particle is a sphere of density in the
// froxel grid, its centre the particle's position, its radius half its drawn size (`FOG_RADIUS`: the size is the
// diameter, as a billboard's is its width), its colour the drawn colour (linear, the tint applied), its density the
// output's `density` × that colour's alpha, falling off as `(1 − (r/R)²)^falloff`.
//
// One `ParticleFogMedia` per scene (the effect resources' own) is the scene's `VolumetricMediaSource`
// (`volumetricFog.ts`'s port): it registers itself through `addVolumetricMediaSource` when the first effect with a fog
// output is built and removes itself when the last goes, or when the resources are disposed. Each effect player's fog
// outputs are a `ParticleFogGroup`; a group feeds the fog only while its player shows (`shown`: not culled or paused by
// its effect type, ADR 0671, nor hidden by the editor's preview).
// - JavaScript-executor systems: `spheres` visits their live particles through `KernelRun.eachLive` (the output stage run
//   on the CPU), placed in the world by the system's matrix when it simulates in local space.
// - GPU-executor systems: a small copy pass each step (`GpuFogSpheres`) writes the first `VOLUMETRIC_GPU_SLOTS` slots'
//   spheres into the port's sphere texture, through the output's own output stage: on WebGPU a compute dispatch
//   (`BabylonRun.fogSpheres`), on WebGL2 a full-screen pass over the run's state textures (`glslFogSpheres`); larger systems warn once in development. The fog reads `VOLUMETRIC_GPU_SYSTEMS` systems a frame, so only
//   those nearest a camera are copied (ADR 0748): each camera's grid names them when it asks (`gpuSystems`), and the
//   next step copies them.
// While the scene has no volumetric fog (`volumetricFogSettings` null: no volumetric Fog, the tier's `volumetricFog`
// off), nothing is copied, and in a scene a frame graph draws the development build says once per effect that its
// Volumetric Fog output draws nothing. Babylon types stay in this folder (ADR 0010).
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { RenderTargetWrapper } from "@babylonjs/core/Engines/renderTargetWrapper.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import { EffectRenderer, EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { ThinTexture } from "@babylonjs/core/Materials/Textures/thinTexture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import "@babylonjs/core/Shaders/postprocess.vertex.js";
import { fnv1a } from "../../core/hash";
import type { WarnOnce } from "../../core/onceWarnings";
import { U, type KernelSystem } from "../../scene/particleKernelProgram";
import type { SystemRun } from "../particles/gpu/kernelEffect";
import { fogSettings } from "../particles/gpu/fogSpheres";
import { FOG_SPHERE_SAMPLERS, glslFogSpheres } from "../particles/gpu/kernelShader";
import { FOG_RADIUS, outputBox } from "../particles/particleBounds";
import type { SphereList } from "../volumetricGrid";
import { nearest } from "../../core/nearest";
import { VOLUMETRIC_GPU_SLOTS, VOLUMETRIC_GPU_SYSTEMS } from "../volumetricGrid";
import { hasSceneFrame } from "./sceneDepthRegistry";
import type { BabylonRun } from "./gpuParticles";
import { addVolumetricMediaSource, volumetricFogSettings, type VolumetricGpuSystem, type VolumetricMediaSource } from "./volumetricFog";

/** A radius no froxel is outside of: a GPU system without fixed bounds is never skipped. */
const UNBOUNDED = 1e9;

/** Steps in a row volumetric fog must be off before the development warning (the fog feature may sync after the particles on a first frame). */
const OFF_STEPS = 2;

/** Whether this is a development build (Vite's flag; absent outside Vite). */
const dev = (): boolean => !!import.meta.env?.DEV;

/** The scene's fog particles: its `VolumetricMediaSource` (see the module notes). */
export class ParticleFogMedia implements VolumetricMediaSource {
  private readonly groups = new Set<ParticleFogGroup>();
  private unregister: (() => void) | null = null;
  private renderer: EffectRenderer | null = null;

  constructor(
    readonly scene: Scene,
    readonly warnOnce: WarnOnce,
  ) {}

  /**
   * The fog outputs of an effect player's systems, as a group fed while `shown()`; null when none has one. `name` names
   * the effect in warnings.
   */
  attach(name: string, systems: readonly SystemRun[], shown: () => boolean): ParticleFogGroup | null {
    const outputs: FogOutput[] = [];
    for (const s of systems) {
      s.kernel.outputs.forEach((o, k) => {
        if (o.type !== "volumetricFog") return;
        if (s.run.kind === "js") outputs.push(new CpuFogSpheres(s, k));
        else outputs.push(new GpuFogSpheres(this, name, s, k));
      });
    }
    if (!outputs.length) return null;
    const group = new ParticleFogGroup(this, name, outputs, shown);
    this.groups.add(group);
    this.unregister ??= addVolumetricMediaSource(this.scene, this);
    return group;
  }

  /** @internal A group's player is gone. */
  detach(group: ParticleFogGroup): void {
    this.groups.delete(group);
    if (this.groups.size) return;
    this.unregister?.();
    this.unregister = null;
  }

  /** @internal The full-screen pass the GPU copies draw with (one per scene). */
  effectRenderer(): EffectRenderer {
    return (this.renderer ??= new EffectRenderer(this.scene.getEngine()));
  }

  spheres(out: SphereList, _camera: TargetCamera): void {
    for (const g of this.groups) if (g.shown()) for (const o of g.outputs) o.spheres?.(out);
  }

  gpuSystems(out: VolumetricGpuSystem[], camera: TargetCamera): void {
    const shown: GpuFogSpheres[] = [];
    for (const g of this.groups) if (g.shown()) for (const o of g.outputs) if (o instanceof GpuFogSpheres) shown.push(o);
    const eye = camera.globalPosition;
    const distance = (o: GpuFogSpheres) => o.distanceTo(eye.x, eye.y, eye.z);
    for (const o of nearest(shown, VOLUMETRIC_GPU_SYSTEMS, distance)) o.want();
    // One wanted for the first time has nothing to show until its next step: the last choice stays in meanwhile.
    const ready = shown.filter((o) => o.fresh);
    for (const o of nearest(ready, VOLUMETRIC_GPU_SYSTEMS, distance)) out.push(o.gpu()!);
  }

  dispose(): void {
    for (const g of [...this.groups]) g.dispose();
    this.unregister?.();
    this.unregister = null;
    this.renderer?.dispose();
    this.renderer = null;
  }
}

/** One effect player's fog outputs. */
export class ParticleFogGroup {
  private offSteps = 0;

  constructor(
    private readonly media: ParticleFogMedia,
    private readonly name: string,
    /** @internal */ readonly outputs: readonly FogOutput[],
    /** Whether the player shows (its fog outputs feed the fog). */
    readonly shown: () => boolean,
  ) {}

  /** After the player's step: copy the GPU systems' spheres while volumetric fog runs; say once (development) when it doesn't. */
  update(): void {
    const scene = this.media.scene;
    if (!volumetricFogSettings(scene)) {
      // Only where a frame graph draws (a World's scene): the editor's previews and thumbnails have none, and say so in their UI.
      if (dev() && hasSceneFrame(scene) && ++this.offSteps >= OFF_STEPS) {
        this.media.warnOnce(`fogOff|${this.name}`, `${this.name}: its Volumetric Fog output draws nothing: volumetric fog is off (no Fog with volumetric on, or the quality tier's volumetricFog is off).`);
      }
      return;
    }
    this.offSteps = 0;
    if (!this.shown()) return;
    for (const o of this.outputs) o.update?.();
  }

  dispose(): void {
    for (const o of this.outputs) o.dispose?.();
    this.media.detach(this);
  }
}

/** One Volumetric Fog output of a system: CPU spheres, or a GPU system's sphere texture. */
interface FogOutput {
  spheres?(out: SphereList): void;
  update?(): void;
  dispose?(): void;
}

/** A JavaScript-executor system's fog output: its live particles as spheres. */
class CpuFogSpheres implements FogOutput {
  constructor(
    private readonly system: SystemRun,
    private readonly output: number,
  ) {}

  spheres(out: SphereList): void {
    const s = this.system;
    if (!s.run.eachLive) return;
    const { density, falloff } = fogSettings(s.kernel.outputs[this.output].settings);
    const m = s.kernel.space === "local" ? s.uniforms.subarray(U.matrix * 4, U.matrix * 4 + 16) : null;
    s.run.eachLive(this.output, (x, y, z, size, r, g, b, a) => {
      if (m) out.push(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14], size * FOG_RADIUS, r, g, b, density * a, falloff);
      else out.push(x, y, z, size * FOG_RADIUS, r, g, b, density * a, falloff);
    });
  }
}

/**
 * A GPU-executor system's fog output: each step a camera's fog wants it, the first `VOLUMETRIC_GPU_SLOTS` slots' spheres
 * go into a `slots × 3` RGBA float texture (the port's sphere texture). What that takes is made on the first copy (never
 * where volumetric fog doesn't run).
 */
class GpuFogSpheres implements FogOutput {
  private readonly run: BabylonRun;
  private readonly slots: number;
  private target: RenderTargetWrapper | null = null;
  private wrapper: EffectWrapper | null = null;
  private system: VolumetricGpuSystem | null = null;
  /** The frames a camera's fog last wanted it in, and it was last copied in (-1: never). */
  private wantedAt = -1;
  private copiedAt = -1;
  private readonly center: [number, number, number] = [0, 0, 0];
  private radius = UNBOUNDED;

  constructor(
    private readonly media: ParticleFogMedia,
    private readonly name: string,
    private readonly source: SystemRun,
    private readonly output: number,
  ) {
    const k = source.kernel;
    this.run = source.run as BabylonRun;
    this.slots = Math.min(VOLUMETRIC_GPU_SLOTS, k.capacity);
    if (k.capacity > VOLUMETRIC_GPU_SLOTS && dev()) {
      media.warnOnce(`fogSlots|${name}|${k.id}`, `${name}: "${k.name}" holds ${k.capacity} particles on the GPU; its Volumetric Fog output feeds the fog from the first ${VOLUMETRIC_GPU_SLOTS} only.`);
    }
  }

  /** The fog reads `texture` from now on. */
  private show(texture: ThinTexture): void {
    this.system ??= { texture, width: this.slots, slots: this.slots, center: this.center, radius: UNBOUNDED };
  }

  /** WebGL2's target, its texture and the copy's shader, made once. */
  private make(): void {
    if (this.wrapper) return;
    const k = this.source.kernel;
    const engine = this.media.scene.getEngine();
    const type = engine.getCaps().textureFloatRender ? Constants.TEXTURETYPE_FLOAT : Constants.TEXTURETYPE_HALF_FLOAT;
    const target = (this.target = engine.createRenderTargetTexture({ width: this.slots, height: 3 }, {
      type, format: Constants.TEXTUREFORMAT_RGBA, samplingMode: Constants.TEXTURE_NEAREST_SAMPLINGMODE,
      generateMipMaps: false, generateDepthBuffer: false, generateStencilBuffer: false, label: `myco-fog-spheres:${this.name}:${k.id}:${this.output}`,
    }));
    if (target.texture) {
      const texture = new ThinTexture(target.texture);
      texture.wrapU = texture.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
      this.show(texture);
    }
    const shader = registerFogSphereShader(k, this.output);
    this.wrapper = new EffectWrapper({
      engine, name: shader, fragmentShader: shader, useShaderStore: true,
      uniformNames: ["scale", "kfog"], samplerNames: [...FOG_SPHERE_SAMPLERS],
    });
  }

  /** A camera's fog reads it: copied by the steps of this frame and the next. */
  want(): void {
    this.wantedAt = this.media.scene.getFrameId();
  }

  /** Whether its texture holds this step's spheres, or the last one's. */
  get fresh(): boolean {
    return this.system !== null && this.copiedAt >= 0 && this.media.scene.getFrameId() - this.copiedAt <= 1;
  }

  /** How far its box (else its node) is from a point. */
  distanceTo(x: number, y: number, z: number): number {
    this.place();
    const [cx, cy, cz] = this.center;
    return Math.max(0, Math.sqrt((x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2) - (this.source.kernel.bounds ? this.radius : 0));
  }

  update(): void {
    const frame = this.media.scene.getFrameId();
    if (this.wantedAt < 0 || frame - this.wantedAt > 1) return;
    if (this.run.fogSpheres) {
      const texture = this.run.fogSpheres(this.output, this.slots);
      if (!texture) return;
      this.show(texture);
      this.copiedAt = frame;
      return;
    }
    this.make();
    const wrapper = this.wrapper;
    const target = this.target;
    if (!wrapper || !target || !this.system || !wrapper.effect.isReady()) return;
    const tex = this.run.textures(false, false);
    if (!tex) return;
    const engine = this.media.scene.getEngine();
    const renderer = this.media.effectRenderer();
    const { density, falloff } = fogSettings(this.source.kernel.outputs[this.output].settings);
    renderer.saveStates();
    try {
      engine.bindFramebuffer(target, 0, undefined, undefined, true);
      renderer.setViewport();
      engine.setAlphaMode(Constants.ALPHA_DISABLE); // data, not colour, and a float32 target may not blend
      renderer.applyEffectWrapper(wrapper);
      const effect = wrapper.effect;
      effect.setFloat2("scale", 1, 1);
      effect.setFloat4("kfog", density, falloff, this.slots, tex.width);
      tex.state.forEach((t, i) => effect.setTexture(`kps${i}`, t));
      effect.setTexture("kpu", tex.uniforms);
      effect.setTexture("kpl", tex.lut);
      renderer.draw();
      engine.unBindFramebuffer(target, true);
    } finally {
      renderer.restoreStates();
      engine.restoreDefaultFramebuffer();
    }
    this.copiedAt = frame;
  }

  gpu(): VolumetricGpuSystem | null {
    const sys = this.system;
    if (!sys || !this.fresh) return null;
    this.place();
    sys.radius = this.radius;
    return sys;
  }

  /** Its bounding sphere now, into `center` and `radius`. */
  private place(): void {
    // Fixed bounds (ADR 0670 §3) bound the system; without them, nothing does.
    const s = this.source;
    const box = s.kernel.bounds ? outputBox(s.kernel, this.output, s.uniforms.subarray(U.matrix * 4, U.matrix * 4 + 16), undefined) : null;
    if (box) {
      for (let a = 0; a < 3; a++) this.center[a] = (box.min[a] + box.max[a]) / 2;
      this.radius = Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) / 2;
    } else {
      this.center[0] = s.uniforms[U.matrix * 4 + 12] ?? 0;
      this.center[1] = s.uniforms[U.matrix * 4 + 13] ?? 0;
      this.center[2] = s.uniforms[U.matrix * 4 + 14] ?? 0;
      this.radius = UNBOUNDED;
    }
  }

  dispose(): void {
    this.wrapper?.dispose();
    this.wrapper = null;
    this.system = null;
    this.target?.dispose();
    this.target = null;
  }
}

/** Registers the WebGL2 fog sphere copy of `kernel`'s output `k` in Babylon's shader store (once per distinct shader) and returns its name. */
function registerFogSphereShader(kernel: KernelSystem, k: number): string {
  const glsl = glslFogSpheres(kernel, k, FOG_RADIUS);
  const name = `mycoFogSpheres${(fnv1a(glsl) >>> 0).toString(36)}`;
  ShaderStore.ShadersStore[`${name}FragmentShader`] ??= glsl;
  return name;
}
