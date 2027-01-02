/**
 * The views' side of `createGlobalIllumination` (ADR 0784 §6–§7, §11; waves 4–5): the view kernels' pipelines, and per
 * camera its buffers, textures, uniform block and bind groups, made when its size changes and reused every other frame
 * (a steady frame writes the uniform block and records its passes; nothing is made). Renderer-neutral, no Babylon.
 * Internal: not public API.
 *
 * Per view (`viewLayout.ts`): the probe records and maps, the adaptive buffer, and `rgba16float` textures through the
 * caller's `viewTexture`: the gather's two, two sets of outputs with the state kept beside them (this frame's are next frame's history), the
 * reflection hits, rays and resolve, the bilateral's result (the view's specular while reflections are traced), the
 * outputs the materials read (one texture each across frames) and the debug image when one is asked. Two sets of view
 * bind groups, one a parity.
 *
 * The diffuse's output is this frame's history copied, or, while the view's history is new (the frames after a reset,
 * `newFrames`), the diffuse's bilateral's result (`bilateral.ts`, ADR 0821 gap 14): that pass is recorded on those
 * frames only, and never writes a history.
 */
import type { GpuEncoder } from "../gpuKernels/commands";
import { BUFFER, type GpuBuffer } from "../gpuKernels/webgpu";
import { GI_BILATERAL_FRAMES } from "./bilateral";
import type { GiDevice } from "./create";
import { GI_DEBUG_MODE, GI_WORLD_DEBUG_MODES } from "./debugKernel";
import type { GiRules } from "./giRules";
import { GI_HISTORY_FRAMES } from "./gatherHistory";
import type { GiOutputs, GiView, GiViewTexture } from "./index";
import { SCREEN_PROBE } from "./layout";
import { GI_DISPATCH_FOLD } from "./probeTrace";
import { GI_VIEW_ENTRY, GI_VIEW_ENTRY_BINDINGS, giViewKernelWgsl, type GiViewEntry } from "./viewKernels";
import { GI_VIEW, GI_VIEW_BINDINGS as V, GI_VIEW_FLAGS, GI_VIEW_GROUP, probeMapWords, screenProbeGrid } from "./viewLayout";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Pipeline = any;
type Pass = any;
/* eslint-enable @typescript-eslint/no-explicit-any */

/** The world's side of a view entry's bindings: groups 0 and 1 for each entry, made by the world when its own change. */
export interface GiWorldGroups {
  /** The resource bound at a group-0 binding (`GI_BINDINGS`). */
  resource(binding: number): unknown;
  /** The field trace library's group-1 entries. */
  readonly traceEntries: readonly { binding: number; resource: unknown }[];
  /** Bumped when any of them changed. */
  readonly version: number;
}

type ViewTextures = "gatherDiffuse" | "gatherSpecular" | "diffuse0" | "specular0" | "state0" | "diffuse1" | "specular1" | "state1" | "reflection" | "reflectionRay" | "resolved" | "filtered" | "diffuseOut" | "specularOut";
const VIEW_TEXTURES: readonly ViewTextures[] = ["gatherDiffuse", "gatherSpecular", "diffuse0", "specular0", "state0", "diffuse1", "specular1", "state1", "reflection", "reflectionRay", "resolved", "filtered", "diffuseOut", "specularOut"];
/** The textures only traced reflections make. */
const traced = (t: ViewTextures): boolean => t === "reflection" || t === "reflectionRay" || t === "resolved" || t === "filtered";

/** One camera's state. */
class ViewState {
  width = 0;
  height = 0;
  gridX = 0;
  gridY = 0;
  probes = 0;
  adaptiveCapacity = 0;
  frame = 0;
  parity = 0;
  hadFrame = false;
  /** Frames left, this one included, on which a pixel that kept its history since the last reset is still new to the
   * bilateral (`giFreshAmount` over 0): `GI_BILATERAL_FRAMES − 1` on the reset's frame, 0 once settled. */
  newFrames = 0;
  records: GpuBuffer | null = null;
  maps: GpuBuffer | null = null;
  adaptive: GpuBuffer | null = null;
  readonly uniform: GpuBuffer;
  readonly f32 = new Float32Array(GI_VIEW.WORDS);
  readonly u32 = new Uint32Array(this.f32.buffer);
  textures: Partial<Record<ViewTextures, GiViewTexture>> = {};
  debug: GiViewTexture | null = null;
  debugShown = false;
  /** Per parity, per entry: the view group. */
  readonly groups: Map<GiViewEntry, unknown>[] = [new Map(), new Map()];
  /** What the groups were made over (the inputs' views, the world groups' version). */
  readonly bound: unknown[] = [null, null, null, null, null, null];
  boundWorld = -1;
  readonly outputs: { diffuse: unknown; specular: unknown; version: number } = { diffuse: null, specular: null, version: 0 };
  /** The output copies' descriptors (`GiViewPass.stable`), refilled each frame. */
  readonly copy = { from: { texture: null as unknown }, into: { texture: null as unknown }, size: [0, 0] };

  constructor(device: GiDevice, id: number) {
    this.uniform = device.createBuffer({ label: `gi.view${id}`, size: GI_VIEW.WORDS * 4, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
  }

  destroy(): void {
    this.records?.destroy();
    this.maps?.destroy();
    this.adaptive?.destroy();
    this.uniform.destroy();
    for (const t of VIEW_TEXTURES) this.textures[t]?.destroy();
    this.debug?.destroy();
  }
}

export class GiViewPass {
  readonly compiled: Promise<string[]>;
  private readonly pipelines = new Map<GiViewEntry, Pipeline>();
  /** Per entry: its group 0 and 1, made over the world's resources at `worldVersion`. */
  private readonly worldGroups = new Map<GiViewEntry, unknown[]>();
  private worldVersion = -1;
  private readonly views = new Map<number, ViewState>();
  private readonly gathers: boolean;
  private readonly adaptive: boolean;
  private readonly reflections: "off" | "quarter" | "full";

  constructor(
    private readonly device: GiDevice,
    private readonly rules: GiRules,
    private readonly world: GiWorldGroups,
    private readonly viewTexture: ((width: number, height: number, label: string) => GiViewTexture) | undefined,
  ) {
    this.gathers = rules.gather !== null;
    this.adaptive = rules.gather?.mode === "adaptiveProbes";
    this.reflections = rules.reflections?.rays ?? "off";
    const module = device.createShaderModule({ label: "gi.view", code: giViewKernelWgsl() });
    for (const entry of GI_VIEW_ENTRY) {
      if (!this.uses(entry)) continue;
      this.pipelines.set(entry, device.createComputePipeline({ label: `gi.${entry}`, layout: "auto", compute: { module, entryPoint: entry } }));
    }
    this.compiled =
      typeof module.getCompilationInfo === "function"
        ? module.getCompilationInfo().then((info: { messages: { type: string; message: string; lineNum: number }[] }) => info.messages.filter((m) => m.type === "error").map((m) => `${m.lineNum}: ${m.message}`))
        : Promise.resolve([]);
  }

  /** The entries this tier runs. */
  private uses(entry: GiViewEntry): boolean {
    switch (entry) {
      case "giDebugWorld":
        return true;
      case "screenProbeAdaptive":
        return this.adaptive;
      case "reflectionTrace":
      case "reflectionResolve":
      case "reflectionBilateral":
        return this.gathers && this.reflections !== "off";
      default:
        return this.gathers;
    }
  }

  encode(encoder: GpuEncoder, v: GiView, frame: number): void {
    if (!this.viewTexture) return;
    const worldDebug = v.debug !== null && GI_WORLD_DEBUG_MODES.includes(v.debug);
    let s = this.views.get(v.id);
    if (!this.gathers && !worldDebug) {
      if (s) s.debugShown = false;
      return;
    }
    if (!s) this.views.set(v.id, (s = new ViewState(this.device, v.id)));
    const resized = this.ensure(s, v);
    s.debugShown = v.debug !== null;
    if (s.debugShown && !s.debug) s.debug = this.viewTexture(s.width, s.height, `gi.debug${v.id}`);
    s.parity ^= 1;
    s.frame++;
    const reset = v.reset || resized || !s.hadFrame;
    if (reset) s.newFrames = GI_BILATERAL_FRAMES - 1;
    // The diffuse's bilateral: only while the history is new, and not in reference mode (its filters are off).
    const bilateral = this.gathers && s.newFrames > 0 && !v.reference;
    if (s.newFrames > 0) s.newFrames--;
    this.writeUniform(s, v, reset, frame);
    if (this.world.version !== this.worldVersion) this.makeWorldGroups();
    if (this.inputsChanged(s, v) || s.boundWorld !== this.worldVersion) this.makeViewGroups(s, v);
    const pass = encoder.beginComputePass();
    const p = s.parity;
    // Workgroup counts in integer arithmetic (Math.ceil's doubles would be boxed through the calls).
    const px = (s.width + 7) >> 3, py = (s.height + 7) >> 3;
    if (this.gathers) {
      const fx = s.probes < GI_DISPATCH_FOLD ? s.probes : GI_DISPATCH_FOLD, fy = ((s.probes + GI_DISPATCH_FOLD - 1) / GI_DISPATCH_FOLD) | 0;
      this.run(pass, s, p, "screenProbePlace", (s.gridX + 7) >> 3, (s.gridY + 7) >> 3);
      if (this.adaptive) this.run(pass, s, p, "screenProbeAdaptive", (s.gridX * 2 + 7) >> 3, (s.gridY * 2 + 7) >> 3);
      this.run(pass, s, p, "screenProbeTrace", fx, fy);
      this.run(pass, s, p, "screenProbeFilterFirst", fx, fy);
      this.run(pass, s, p, "screenProbeFilterAgain", fx, fy);
      this.run(pass, s, p, "screenProbeFilter", fx, fy);
      this.run(pass, s, p, "gatherIntegrate", px, py);
      if (this.reflections !== "off") {
        // An invocation a ray: a pixel's, or a 2 x 2's.
        if (this.reflections === "full") this.run(pass, s, p, "reflectionTrace", px, py);
        else this.run(pass, s, p, "reflectionTrace", (s.width + 15) >> 4, (s.height + 15) >> 4);
        this.run(pass, s, p, "reflectionResolve", px, py);
      }
      this.run(pass, s, p, "gatherHistory", px, py);
      if (bilateral) this.run(pass, s, p, "diffuseBilateral", px, py);
      if (this.reflections !== "off") this.run(pass, s, p, "reflectionBilateral", px, py);
      s.hadFrame = true;
    }
    if (v.debug !== null) this.run(pass, s, p, worldDebug ? "giDebugWorld" : "giDebugView", px, py);
    pass.end();
    if (this.gathers) {
      // The outputs keep one texture each from frame to frame (the histories alternate): every lit material binds them,
      // and a texture that changed each frame made Babylon look up every draw's bind groups and record its bundle anew.
      const t = s.textures;
      const diffuse = (p ? t.diffuse1 : t.diffuse0)!;
      // The bilateral's result while reflections are traced; the history keeps the unfiltered accumulation.
      const specular = this.reflections !== "off" ? t.filtered! : (p ? t.specular1 : t.specular0)!;
      // While the history is new the diffuse's bilateral wrote the output texture: nothing to copy over it.
      s.outputs.diffuse = bilateral ? t.diffuseOut!.handle : this.stable(encoder, s, diffuse, t.diffuseOut);
      s.outputs.specular = this.reflections !== "off" ? specular.handle : this.stable(encoder, s, specular, t.specularOut);
      s.outputs.version++;
    }
  }

  /** `from` copied into `into` (its handle), or `from`'s own handle where the maker gave no GPU textures to copy. */
  private stable(encoder: GpuEncoder, s: ViewState, from: GiViewTexture, into: GiViewTexture | undefined): unknown {
    if (!into?.gpu || !from.gpu || !encoder.copyTextureToTexture) return from.handle;
    // The view's own descriptors, refilled: a real encoder's call is never inlined, so literals here were a frame's objects.
    const c = s.copy;
    c.from.texture = from.gpu;
    c.into.texture = into.gpu;
    c.size[0] = s.width;
    c.size[1] = s.height;
    encoder.copyTextureToTexture(c.from, c.into, c.size);
    return into.handle;
  }

  outputs(id: number): GiOutputs | null {
    const s = this.views.get(id);
    return s && s.hadFrame ? s.outputs : null;
  }

  debugImage(id: number): GiViewTexture | null {
    const s = this.views.get(id);
    return s && s.debugShown ? s.debug : null;
  }

  remove(id: number): void {
    this.views.get(id)?.destroy();
    this.views.delete(id);
  }

  dispose(): void {
    for (const s of this.views.values()) s.destroy();
    this.views.clear();
  }

  private run(pass: Pass, s: ViewState, parity: number, entry: GiViewEntry, x: number, y: number): void {
    const world = this.worldGroups.get(entry)!;
    pass.setPipeline(this.pipelines.get(entry));
    pass.setBindGroup(0, world[0]);
    pass.setBindGroup(1, world[1]);
    pass.setBindGroup(GI_VIEW_GROUP, s.groups[parity]!.get(entry));
    pass.dispatchWorkgroups(x, y);
  }

  /** The view's buffers and textures at its size; true when they were (re)made. */
  private ensure(s: ViewState, v: GiView): boolean {
    if (s.width === v.width && s.height === v.height && s.records) return false;
    this.remake(s, v);
    return true;
  }

  /**
   * The view's buffers and textures made anew at its size. Apart from `ensure`: its closure captures `d` and `v`, so V8
   * makes the function's context on entry, before any early return; a steady frame never enters it.
   */
  private remake(s: ViewState, v: GiView): void {
    const d = this.device;
    s.records?.destroy();
    s.maps?.destroy();
    s.adaptive?.destroy();
    for (const t of VIEW_TEXTURES) s.textures[t]?.destroy();
    s.debug?.destroy();
    s.debug = null;
    s.width = Math.max(1, v.width);
    s.height = Math.max(1, v.height);
    const grid = screenProbeGrid(s.width, s.height, this.adaptive);
    s.gridX = grid.x;
    s.gridY = grid.y;
    s.probes = grid.probes;
    s.adaptiveCapacity = grid.adaptive;
    const storage = (label: string, words: number) => d.createBuffer({ label: `gi.view${v.id}.${label}`, size: Math.max(16, words * 4), usage: BUFFER.STORAGE | BUFFER.COPY_DST });
    s.records = storage("records", 2 * grid.probes * SCREEN_PROBE.WORDS);
    s.maps = storage("maps", probeMapWords(grid.probes));
    s.adaptive = storage("adaptive", 1 + 4 * grid.grid);
    const make = this.viewTexture!;
    const textures: Partial<Record<ViewTextures, GiViewTexture>> = {};
    for (const t of VIEW_TEXTURES) {
      if (!this.gathers) break;
      if (traced(t) && this.reflections === "off") continue;
      if (t === "specularOut" && this.reflections !== "off") continue; // the bilateral's result is already one texture
      textures[t] = make(s.width, s.height, `gi.${t}${v.id}`);
    }
    s.textures = textures;
    s.hadFrame = false;
    s.boundWorld = -1;
  }

  /** Whether the caller's inputs are other views than the groups were made over. */
  private inputsChanged(s: ViewState, v: GiView): boolean {
    const b = s.bound;
    return b[0] !== v.depth || b[1] !== v.normals || b[2] !== v.velocity || b[3] !== v.reflectivity || b[4] !== v.sceneColorHistory || b[5] !== s.debug;
  }

  private writeUniform(s: ViewState, v: GiView, reset: boolean, frame: number): void {
    const f = s.f32, u = s.u32;
    for (let i = 0; i < 16; i++) {
      f[GI_VIEW.CLIP + i] = v.clip[i]!;
      f[GI_VIEW.PREVIOUS_CLIP + i] = v.previousClip[i]!;
      f[GI_VIEW.INVERSE_VIEW + i] = v.inverseView[i]!;
      f[GI_VIEW.VIEW + i] = v.view[i]!;
    }
    f[GI_VIEW.SIZE] = s.width;
    f[GI_VIEW.SIZE + 1] = s.height;
    f[GI_VIEW.JITTER] = v.jitterX;
    f[GI_VIEW.JITTER + 1] = v.jitterY;
    f[GI_VIEW.PROJECT_X] = v.projectX;
    f[GI_VIEW.PROJECT_Y] = v.projectY;
    f[GI_VIEW.NEAR] = v.near;
    f[GI_VIEW.FAR] = v.far;
    for (let a = 0; a < 3; a++) f[GI_VIEW.EYE + a] = v.eye[a]!;
    u[GI_VIEW.FRAME] = frame;
    u[GI_VIEW.GRID] = s.gridX;
    u[GI_VIEW.GRID + 1] = s.gridY;
    u[GI_VIEW.ADAPTIVE_CAPACITY] = s.adaptiveCapacity;
    let flags = 0;
    if (reset) flags |= GI_VIEW_FLAGS.RESET;
    if (this.adaptive) flags |= GI_VIEW_FLAGS.ADAPTIVE;
    if (this.reflections !== "off") flags |= GI_VIEW_FLAGS.REFLECTIONS;
    if (this.reflections === "full") flags |= GI_VIEW_FLAGS.REFLECTIONS_FULL;
    if (v.reference) flags |= GI_VIEW_FLAGS.REFERENCE;
    u[GI_VIEW.FLAGS] = flags;
    const g = this.rules.gather, r = this.rules.reflections;
    u[GI_VIEW.PROBE_RAYS] = g ? Math.round(64 * g.directionShare) : 0;
    // No screen trace (the field answers from the probe) without a colour history, and on a reset frame: the history
    // then holds another view's image (a camera cut, ADR 0821) or the view at another size, and last frame's world to
    // clip, which finds a hit in it, isn't that image's.
    u[GI_VIEW.SCREEN_STEPS] = g && v.sceneColorHistory && !reset ? g.screenSteps : 0;
    f[GI_VIEW.PROBE_TRACE_DISTANCE] = g ? g.probeTraceDistance : 0;
    // Without traced reflections nothing is traced at any roughness: the gather's texel lobe answers every pixel.
    f[GI_VIEW.MAX_ROUGHNESS] = r ? r.maxRoughnessToTrace : 0.4;
    f[GI_VIEW.REFLECTION_DISTANCE] = r ? r.traceDistance : 0;
    u[GI_VIEW.DEBUG_MODE] = v.debug !== null ? GI_DEBUG_MODE[v.debug] : 0;
    u[GI_VIEW.PARITY] = s.parity;
    f[GI_VIEW.EXPOSURE_RATIO] = v.sceneColorExposure > 0 ? 1 / v.sceneColorExposure : 1;
    f[GI_VIEW.HISTORY_FRAMES] = GI_HISTORY_FRAMES;
    f[GI_VIEW.COLOR_MIPS] = v.sceneColorMips;
    this.device.queue.writeBuffer(s.uniform, 0, u, 0, GI_VIEW.WORDS);
  }

  private makeWorldGroups(): void {
    this.worldVersion = this.world.version;
    for (const [entry, pipeline] of this.pipelines) {
      const spec = GI_VIEW_ENTRY_BINDINGS[entry];
      const group0 = this.device.createBindGroup({ label: `gi.${entry}.world`, layout: pipeline.getBindGroupLayout(0), entries: spec.group0.map((binding) => ({ binding, resource: this.world.resource(binding) })) });
      const group1 = this.device.createBindGroup({ label: `gi.${entry}.field`, layout: pipeline.getBindGroupLayout(1), entries: spec.traces ? this.world.traceEntries : [] });
      this.worldGroups.set(entry, [group0, group1]);
    }
  }

  private makeViewGroups(s: ViewState, v: GiView): void {
    s.bound[0] = v.depth;
    s.bound[1] = v.normals;
    s.bound[2] = v.velocity;
    s.bound[3] = v.reflectivity;
    s.bound[4] = v.sceneColorHistory;
    s.bound[5] = s.debug;
    s.boundWorld = this.worldVersion;
    const t = s.textures;
    const view = (x: GiViewTexture | undefined): unknown => x?.view ?? null;
    for (let parity = 0; parity < 2; parity++) {
      const groups = s.groups[parity]!;
      groups.clear();
      const diffuseOut = view(parity ? t.diffuse1 : t.diffuse0), specularOut = view(parity ? t.specular1 : t.specular0), stateOut = view(parity ? t.state1 : t.state0);
      const diffuseLast = view(parity ? t.diffuse0 : t.diffuse1), specularLast = view(parity ? t.specular0 : t.specular1), stateLast = view(parity ? t.state0 : t.state1);
      const resources = new Map<number, unknown>([
        [V.VIEW, { buffer: s.uniform }],
        [V.RECORDS, { buffer: s.records }],
        [V.PROBE_MAPS, { buffer: s.maps }],
        [V.ADAPTIVE, { buffer: s.adaptive }],
        [V.ADAPTIVE_READ, { buffer: s.adaptive }],
        [V.DEPTH, v.depth],
        [V.NORMALS, v.normals],
        [V.VELOCITY, v.velocity],
        [V.REFLECTIVITY, v.reflectivity],
        [V.SCENE_COLOR, v.sceneColorHistory ?? diffuseLast],
        [V.GATHER_DIFFUSE_OUT, view(t.gatherDiffuse)],
        [V.GATHER_SPECULAR_OUT, view(t.gatherSpecular)],
        [V.GATHER_DIFFUSE, view(t.gatherDiffuse)],
        [V.GATHER_SPECULAR, view(t.gatherSpecular)],
        [V.HISTORY_DIFFUSE, diffuseLast],
        [V.HISTORY_SPECULAR, specularLast],
        [V.DIFFUSE_OUT, diffuseOut],
        [V.SPECULAR_OUT, specularOut],
        [V.REFLECTION_OUT, view(t.reflection)],
        [V.REFLECTION, view(t.reflection)],
        [V.REFLECTION_RAY_OUT, view(t.reflectionRay)],
        [V.REFLECTION_RAY, view(t.reflectionRay)],
        [V.RESOLVED_OUT, view(t.resolved)],
        // Without traced reflections the history pass still declares the resolve (its branch never reads it).
        [V.RESOLVED, view(t.resolved ?? t.gatherSpecular)],
        [V.DEBUG_OUT, view(s.debug ?? undefined)],
        [V.SPECULAR_CURRENT, specularOut],
        [V.FILTERED_OUT, view(t.filtered)],
        [V.DIFFUSE_CURRENT, diffuseOut],
        [V.DIFFUSE_FILTERED_OUT, view(t.diffuseOut)],
        [V.HISTORY_STATE, stateLast],
        [V.STATE_OUT, stateOut],
        [V.STATE_CURRENT, stateOut],
      ]);
      for (const [entry, pipeline] of this.pipelines) {
        if ((entry === "giDebugWorld" || entry === "giDebugView") && !s.debug) continue;
        if (entry !== "giDebugWorld" && !this.gathers) continue;
        const spec = GI_VIEW_ENTRY_BINDINGS[entry];
        // The debug view reads this frame's outputs where the history pass reads last frame's.
        const at = (binding: number): unknown =>
          entry === "giDebugView" && binding === V.HISTORY_DIFFUSE ? diffuseOut : entry === "giDebugView" && binding === V.HISTORY_SPECULAR ? specularOut : resources.get(binding);
        groups.set(entry, this.device.createBindGroup({ label: `gi.${entry}.view`, layout: pipeline.getBindGroupLayout(GI_VIEW_GROUP), entries: spec.view.map((binding) => ({ binding, resource: at(binding) })) }));
      }
    }
  }
}
