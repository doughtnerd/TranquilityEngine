/**
 * The DBuffer (ADR 0785 §6.2–6.4): decals drawn into four screen targets after the geometry pass, then one full-screen
 * resolve that patches the geometry pass's targets and packs the four planes into one `rgba32uint` texture, which opaque
 * materials load before lighting (`decalSurface.ts`). Registered as the scene's `"dbuffer"` frame-pass provider
 * (`framePasses.ts`) by the decal host (`decals.ts`) while the decals feature is loaded.
 *
 * - **The draw** (`DBufferDrawTask`) is a geometry-renderer task over the alpha and multiply decal boxes only: its
 *   attachments are the DBuffer planes (Babylon's albedo, world-normal, reflectivity and local-position geometry slots,
 *   in that order, carry `db0`–`db3`), so the decal material is compiled in Babylon's geometry configuration and its
 *   plugin writes the premultiplied planes there (`decals.ts`). Its blend is per attachment (`dbufferBlendParameters`),
 *   set by the plugin at each draw. HDRP's DBuffer pass is the reference (`DecalSystem.cs`, `DBufferManager`'s four
 *   targets and the `DBufferRender` pass, HDRP 14 `Runtime/Material/Decal/`): the same layout and blend, a tint plane
 *   added.
 * - **The resolve** (`DBufferResolveTask`) reads the planes with `texelFetch`/`textureLoad` at the pixel and writes the
 *   patched view normal (always), reflectivity and albedo (where the plan has them), and the packed texel
 *   (`decalPacking.ts`). Godot's forward shader mixes decals into the surface the same way, per pixel
 *   (`servers/rendering/renderer_rd/shaders/forward_clustered/scene_forward_clustered.glsl:1614` albedo, `:1628`
 *   normal, `:1638-1640` ORM); here the mix runs once, in the resolve and the material, not per decal.
 *
 * The provider asks for the DBuffer while the scene has a DBuffer decal batch, whether one of its decals draws now or
 * not (ADR 0815: the frame's passes and the geometry pass's targets follow the scene, not the view, as ADR 0699's
 * variants do), and for a short while after the last batch goes (so spawned decals that come and go don't rebuild the
 * graph every time). Without it no target is allocated and the materials bind the neutral texel.
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphRenderContext } from "@babylonjs/core/FrameGraph/frameGraphRenderContext.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import { FrameGraphGeometryRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/geometryRendererTask.js";
import { EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { ThinTexture } from "@babylonjs/core/Materials/Textures/thinTexture.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { DBUFFER_NEUTRAL_TEXEL } from "../decals";
import { DBUFFER_KSL, DBUFFER_SOURCE } from "../decalPacking";
import type { DBufferRequest } from "../passPlan";
import type { CameraView } from "./cameraView";
import { provideFramePasses, type DBufferFramePasses, type FramePassContext } from "./framePasses";
import { drawGeometryOnly } from "./geometryOnly";
import { dbufferTintPlane, type GeometryHandles, type PatchedGeometry } from "./geometryPasses";
import { drawInViewport } from "./upscaler";
import type { ViewportScale } from "./viewportScale";

/** The layers a decal box draws for (Babylon's default mask): a camera seeing none of them draws no decals. */
export const DECAL_LAYERS = 0x0fffffff;

/** How many frames the DBuffer stays after the scene's last DBuffer decal batch goes, so decals that blink don't rebuild the graph. */
const LINGER_FRAMES = 120;

// --- What the decal plugin and the material plugin read ------------------------------------------------------------------

/** @internal The DBuffer draw running now on a scene: the decal plugin sets its blend and binds the surface's normal. */
export interface DBufferDraw {
  /** Whether `db3` (the tint plane) is attached: `dbufferTintPlane`. */
  readonly tint: boolean;
  /** The geometry pass's view normal (flags in alpha), unpatched, wrapped on first use. */
  surface(): ThinTexture | null;
}

const drawing = new WeakMap<Scene, DBufferDraw>();

/** @internal The DBuffer draw running on `scene` now, or null (every other pass). */
export function dbufferDrawing(scene: Scene): DBufferDraw | null {
  return drawing.get(scene) ?? null;
}

/** One camera's packed texture in the graph that made it, wrapped on first read. */
interface PackedView {
  readonly graph: FrameGraph;
  readonly handle: FrameGraphTextureHandle;
  texture: ThinTexture | null;
}

const packedViews = new WeakMap<Camera, PackedView>();

/**
 * @internal ADR 0785 §6.4: the packed DBuffer `camera` draws with, or null: none (bind the neutral texel). Only while
 * the graph that made it is the scene's: a graph rebuilt without the DBuffer leaves the camera none.
 */
export function dbufferPacked(scene: Scene, camera: Camera | null): ThinTexture | null {
  const v = camera ? packedViews.get(camera) : undefined;
  if (!v || v.graph !== scene.frameGraph) return null;
  if (!v.texture) {
    const internal = v.graph.textureManager.getTextureFromHandle(v.handle);
    if (!internal) return null;
    v.texture = new ThinTexture(internal);
  }
  return v.texture;
}

const neutralTexels = new WeakMap<Scene, RawTexture>();

/** @internal ADR 0785 §6.4: the 1 × 1 packed texel with no decal (`DBUFFER_NEUTRAL_TEXEL`), one per scene. */
export function dbufferNeutral(scene: Scene): RawTexture {
  let t = neutralTexels.get(scene);
  if (!t || t.getScene() !== scene) {
    t = new RawTexture(new Uint32Array(DBUFFER_NEUTRAL_TEXEL), 1, 1, Constants.TEXTUREFORMAT_RGBA_INTEGER, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_UNSIGNED_INTEGER);
    t.name = "mycoDBufferNeutral";
    neutralTexels.set(scene, t);
  }
  return t;
}

// --- The draw ----------------------------------------------------------------------------------------------------------

const CLEAR_PLANE = new Color4(0, 0, 0, 1);
const CLEAR_TINT = new Color4(1, 1, 1, 1);
const DB_TYPES = [Constants.PREPASS_ALBEDO_TEXTURE_TYPE, Constants.PREPASS_WORLD_NORMAL_TEXTURE_TYPE, Constants.PREPASS_REFLECTIVITY_TEXTURE_TYPE, Constants.PREPASS_LOCAL_POSITION_TEXTURE_TYPE] as const;

/**
 * The decal boxes drawn into the DBuffer (ADR 0785 §6.2). A geometry-renderer task so the decal material is compiled in
 * Babylon's geometry configuration; its attachments are its own planes (cleared to the layout's values) and no depth.
 */
class DBufferDrawTask extends FrameGraphGeometryRendererTask {
  private readonly state: DBufferDraw;
  private clearPlanes: number[] | null = null;
  private clearTint: number[] | null = null;
  private colorLayout: number[] | null = null;

  constructor(name: string, graph: FrameGraph, scene: Scene, readonly tint: boolean, meshes: AbstractMesh[], geometry: Readonly<GeometryHandles>) {
    super(name, graph, scene);
    const normal = geometry.geometryViewNormalTexture;
    let surface: ThinTexture | null = null;
    this.state = {
      tint,
      surface: () => {
        if (!surface) {
          const internal = graph.textureManager.getTextureFromHandle(normal);
          if (internal) surface = new ThinTexture(internal);
        }
        return surface;
      },
    };
    this.objectList = { meshes, particleSystems: [], spriteManagers: [] };
    this.dontRenderWhenMaterialDepthWriteIsDisabled = false; // the boxes write no depth
    this.forceLayerMaskCheck = false; // the boxes are on no layer, so no other pass draws them (`decals.ts`)
    this.depthTest = false;
    this.depthWrite = false;
    // Shadows stay as they are: the boxes draw without lights (`drawGeometryOnly`), and Babylon's object renderer sets
    // each shadow-capable light's `shadowEnabled` to "in `shadowGenerators`, unless `disableShadows`" before it draws and
    // back after, each flip marking every mesh the light lights for new defines. `add` gives it the frame's shadow maps.
    this.renderParticles = false;
    this.renderSprites = false;
    this.textureDescriptions = (tint ? DB_TYPES : DB_TYPES.slice(0, 3)).map((type) => ({ type, textureType: Constants.TEXTURETYPE_UNSIGNED_BYTE, textureFormat: Constants.TEXTUREFORMAT_RGBA }));
    this.dependencies = new Set([geometry.geometryViewDepthTexture, geometry.geometryViewNormalTexture]);
    drawGeometryOnly(this.objectRenderer, scene); // no lights: the decal's surface is lit later, with the surface
    const engine = scene.getEngine();
    this.objectRenderer.onBeforeRenderingManagerRenderObservable.add(() => {
      drawing.set(scene, this.state);
    });
    this.objectRenderer.onAfterRenderingManagerRenderObservable.add(() => {
      drawing.delete(scene);
      // The plugin set a blend per attachment; the next pass with several attachments must not inherit it.
      engine.wipeCaches(true);
    });
  }

  override getClassName(): string {
    return "FrameGraphDBufferDrawTask";
  }

  /** `db0` (sRGB) to `db3`, in the order of the descriptions. */
  protected override _getTargetHandles(): FrameGraphTextureHandle[] {
    const n = this.textureDescriptions.length;
    const base = this._frameGraph.textureManager.createRenderTargetTexture(this.name, {
      size: { ...(this.size as { width: number; height: number }) },
      sizeIsPercentage: false,
      options: {
        createMipMaps: false,
        samples: 1,
        types: new Array(n).fill(Constants.TEXTURETYPE_UNSIGNED_BYTE),
        formats: new Array(n).fill(Constants.TEXTUREFORMAT_RGBA),
        useSRGBBuffers: [true, false, false, false].slice(0, n),
        labels: ["db0", "db1", "db2", "db3"].slice(0, n),
      },
    });
    const handles: FrameGraphTextureHandle[] = [];
    for (let i = 0; i < n; i++) handles.push(base + i);
    return handles;
  }

  /** Clears `db0`–`db2` to (0, 0, 0, 1) and `db3` to white (`DBUFFER_LAYOUT`); no depth. */
  protected override _prepareRendering(context: FrameGraphRenderContext): number[] {
    const n = this.textureDescriptions.length;
    this.clearPlanes ??= this._engine.buildTextureLayout([true, true, true, false].slice(0, n));
    this.colorLayout ??= this._engine.buildTextureLayout(new Array(n).fill(false));
    context.setDepthStates(false, false);
    context.clearColorAttachments(CLEAR_PLANE, this.clearPlanes);
    if (this.tint) context.clearColorAttachments(CLEAR_TINT, (this.clearTint ??= this._engine.buildTextureLayout([false, false, false, true])));
    context.restoreDefaultFramebuffer();
    return this.colorLayout;
  }
}

// --- The resolve -------------------------------------------------------------------------------------------------------

/** Which targets a resolve writes: the tint plane read, and the reflectivity and albedo patched. */
interface ResolveShape {
  readonly tint: boolean;
  readonly reflectivity: boolean;
  readonly albedo: boolean;
}

const shaderName = (s: ResolveShape): string => `mycoDBufferResolve${s.tint ? "T" : ""}${s.reflectivity ? "R" : ""}${s.albedo ? "A" : ""}`;

/**
 * The resolve's fragment shader (ADR 0785 §6.4) for one shape, in `language`. Outputs, in order: the patched view
 * normal, the patched reflectivity and albedo (where the shape has them), the packed texel.
 * - Normal: `N = normalize(N × w₁ + view × Nd)`, flags kept (Godot `:1628`, in view space as the target holds it).
 * - Reflectivity (Babylon's `specularEnvironmentR0`, `microSurface`): F0 = `F0 × w₂ + 0.04 × (1 − w₂ − metallic) +
 *   metallic × the decal's albedo`, glossiness = `gloss × w₂ + (1 − w₂) − roughness` (premultiplied decal values).
 * - Albedo: `albedo × tint × w₀ + A` (Godot `:1614`).
 */
function resolveShader(language: "glsl" | "wgsl", s: ResolveShape): string {
  const glsl = language === "glsl";
  const v4 = glsl ? "vec4" : "vec4f";
  const v3 = glsl ? "vec3" : "vec3f";
  const load = (name: string): string => (glsl ? `texelFetch(${name}, p, 0)` : `textureLoad(${name}, p, 0)`);
  const decl = (kind: "var" | "let", name: string, type: string, value: string): string => (glsl ? `  ${type === "f" ? "float" : type === "3" ? "vec3" : "vec4"} ${name} = ${value};` : `  ${kind} ${name} = ${value};`);
  const textures = ["mycoDb0", "mycoDb1", "mycoDb2", ...(s.tint ? ["mycoDb3"] : []), "mycoDbNormal", ...(s.reflectivity ? ["mycoDbReflectivity"] : []), ...(s.albedo ? ["mycoDbAlbedo"] : [])];
  const outs: string[] = ["normal", ...(s.reflectivity ? ["reflectivity"] : []), ...(s.albedo ? ["albedo"] : []), "packed"];
  const out = (name: string): string => (glsl ? `mycoOut_${name}` : `fragmentOutputs.fragData${outs.indexOf(name)}`);
  const lines: string[] = [];
  if (glsl) {
    lines.push("precision highp float;", "precision highp int;");
    for (const t of textures) lines.push(`uniform sampler2D ${t};`);
    lines.push("uniform mat4 mycoDbView;");
    outs.forEach((o, i) => lines.push(`layout(location = ${i}) out highp ${o === "packed" ? "uvec4" : "vec4"} ${out(o)};`));
  } else {
    for (const t of textures) lines.push(`var ${t}: texture_2d<f32>;`);
    lines.push("uniform mycoDbView: mat4x4f;");
  }
  lines.push(DBUFFER_SOURCE.text(language));
  lines.push(glsl ? "void main(void) {" : "@fragment\nfn main(input: FragmentInputs) -> FragmentOutputs {");
  lines.push(glsl ? "  ivec2 p = ivec2(gl_FragCoord.xy);" : "  let p = vec2i(fragmentInputs.position.xy);");
  lines.push(decl("let", "d0", "4", load("mycoDb0")), decl("let", "d1", "4", load("mycoDb1")), decl("let", "d2", "4", load("mycoDb2")));
  lines.push(decl("let", "d3", "4", s.tint ? load("mycoDb3") : `${v4}(1.0)`));
  lines.push(decl("let", "n", "4", load("mycoDbNormal")));
  // The premultiplied world normal (`decalPacking.ts`: Nd = 2 · rgb − (1 − w)), into view space.
  lines.push(decl("let", "nd", "3", `d1.rgb * 2.0 - ${v3}(1.0 - d1.a)`));
  lines.push(decl("var", "nv", "3", "n.xyz"));
  lines.push(`  if (d1.a < 0.999) { nv = normalize(n.xyz * d1.a + (${glsl ? "mycoDbView" : "uniforms.mycoDbView"} * ${v4}(nd, 0.0)).xyz); }`);
  lines.push(`  ${out("normal")} = ${v4}(nv, n.a);`);
  if (s.reflectivity) {
    lines.push(decl("let", "r", "4", load("mycoDbReflectivity")));
    lines.push(decl("let", "covered", "f", "1.0 - d2.a"));
    // The decal's own albedo (unpremultiplied), for a metallic decal's F0.
    lines.push(decl("let", "own", "3", `d0.rgb / max(1.0 - d0.a, 0.0001)`));
    lines.push(decl("let", "f0", "3", `r.rgb * d2.a + ${v3}(0.04) * max(covered - d2.r, 0.0) + own * d2.r`));
    lines.push(`  ${out("reflectivity")} = ${v4}(f0, clamp(r.a * d2.a + covered - d2.b, 0.0, 1.0));`);
  }
  if (s.albedo) {
    lines.push(decl("let", "g", "4", load("mycoDbAlbedo")));
    lines.push(`  ${out("albedo")} = ${v4}(g.rgb * d3.rgb * d0.a + d0.rgb, g.a);`);
  }
  const words = [0, 1, 2, 3].map((w) => `${DBUFFER_KSL.pack}(d0, d1, d2, d3, ${w}u)`).join(", ");
  lines.push(`  ${out("packed")} = ${glsl ? "uvec4" : "vec4<u32>"}(${words});`);
  lines.push("}");
  return lines.join("\n");
}

const registered = new Set<string>();
function registerResolve(s: ResolveShape): string {
  const name = shaderName(s);
  if (registered.has(name)) return name;
  registered.add(name);
  ShaderStore.ShadersStore[`${name}PixelShader`] = resolveShader("glsl", s);
  ShaderStore.ShadersStoreWGSL[`${name}PixelShader`] = resolveShader("wgsl", s);
  return name;
}

/** The resolve (ADR 0785 §6.4): one full-screen pass in the camera's sub-rectangle, several outputs. */
class DBufferResolveTask extends FrameGraphTask {
  readonly patched: PatchedGeometry;
  readonly packed: FrameGraphTextureHandle;
  private readonly fx: EffectWrapper;
  private readonly inputs: [string, FrameGraphTextureHandle][];
  /** Each patched target, the geometry target it is made like, and its name. */
  private readonly like: (readonly [FrameGraphTextureHandle, FrameGraphTextureHandle, string])[];
  private readonly size: { width: number; height: number };
  private context: FrameGraphRenderContext | null = null;
  private readonly bind = (): void => {
    const effect = this.fx.drawWrapper.effect!;
    const context = this.context!;
    for (let i = 0; i < this.inputs.length; i++) context.bindTextureHandle(effect, this.inputs[i]![0], this.inputs[i]![1]);
    effect.setMatrix("mycoDbView", this.camera.getViewMatrix());
  };

  constructor(
    name: string,
    graph: FrameGraph,
    private readonly camera: Camera,
    private readonly viewport: ViewportScale,
    size: { width: number; height: number },
    draw: DBufferDrawTask,
    geometry: Readonly<GeometryHandles>,
    shape: ResolveShape,
  ) {
    super(name, graph);
    const engine = graph.engine;
    const tm = graph.textureManager;
    // The geometry pass's targets exist once it records: the patched ones are made like them then (`record`).
    this.patched = {
      normal: tm.createDanglingHandle(),
      ...(shape.reflectivity ? { reflectivity: tm.createDanglingHandle() } : {}),
      ...(shape.albedo ? { albedo: tm.createDanglingHandle() } : {}),
    };
    this.like = [
      [this.patched.normal!, geometry.geometryViewNormalTexture, "normal"],
      ...(shape.reflectivity ? ([[this.patched.reflectivity!, geometry.geometryReflectivityTexture, "reflectivity"]] as const) : []),
      ...(shape.albedo ? ([[this.patched.albedo!, geometry.geometryAlbedoTexture, "albedo"]] as const) : []),
    ];
    this.size = size;
    this.packed = tm.createRenderTargetTexture(`${name}_packed`, {
      size: { ...size },
      sizeIsPercentage: false,
      options: { createMipMaps: false, samples: 1, types: [Constants.TEXTURETYPE_UNSIGNED_INTEGER], formats: [Constants.TEXTUREFORMAT_RGBA_INTEGER], useSRGBBuffers: [false], labels: [`${name}_packed`] },
    });
    this.inputs = [
      ["mycoDb0", draw.geometryAlbedoTexture],
      ["mycoDb1", draw.geometryWorldNormalTexture],
      ["mycoDb2", draw.geometryReflectivityTexture],
      ...(shape.tint ? ([["mycoDb3", draw.geometryLocalPositionTexture]] as [string, FrameGraphTextureHandle][]) : []),
      ["mycoDbNormal", geometry.geometryViewNormalTexture],
      ...(shape.reflectivity ? ([["mycoDbReflectivity", geometry.geometryReflectivityTexture]] as [string, FrameGraphTextureHandle][]) : []),
      ...(shape.albedo ? ([["mycoDbAlbedo", geometry.geometryAlbedoTexture]] as [string, FrameGraphTextureHandle][]) : []),
    ];
    const shader = registerResolve(shape);
    this.fx = new EffectWrapper({
      engine,
      name: shader,
      fragmentShader: shader,
      useShaderStore: true,
      useAsPostProcess: true,
      allowEmptySourceTexture: true,
      shaderLanguage: engine.isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL,
      uniforms: ["mycoDbView"],
      samplers: this.inputs.map(([n]) => n),
    });
  }

  override getClassName(): string {
    return "FrameGraphDBufferResolveTask";
  }

  override isReady(): boolean {
    return this.fx.isReady();
  }

  record(): void {
    const g = this._frameGraph;
    const engine = g.engine;
    const tm = g.textureManager;
    for (const [patched, source, part] of this.like) {
      const options = tm.getTextureCreationOptions(source).options;
      const label = `${this.name}_${part}`;
      tm.resolveDanglingHandle(patched, tm.createRenderTargetTexture(label, { size: { ...this.size }, sizeIsPercentage: false, options: { ...options, createMipMaps: false, samples: 1, labels: [label] } }));
    }
    const p = this.patched;
    const targets = [p.normal!, ...(p.reflectivity !== undefined ? [p.reflectivity] : []), ...(p.albedo !== undefined ? [p.albedo] : []), this.packed];
    const pass = g.addRenderPass(this.name);
    pass.setRenderTarget(targets);
    pass.addDependencies(this.inputs.map(([, h]) => h));
    pass.setExecuteFunc((context) => {
      if (!this.fx.drawWrapper.effect) return;
      this.context = context;
      for (let i = 0; i < this.inputs.length; i++) context.setTextureSamplingMode(this.inputs[i]![1], Constants.TEXTURE_NEAREST_SAMPLINGMODE);
      context.setTextureSamplingMode(this.packed, Constants.TEXTURE_NEAREST_SAMPLINGMODE); // an integer texture: no filtering
      drawInViewport(context, engine, this.viewport, this.fx.drawWrapper, this.bind);
    });
  }

  override dispose(): void {
    this.fx.dispose();
    super.dispose();
  }
}

// --- The provider ------------------------------------------------------------------------------------------------------

/** @internal What the DBuffer takes from the decal host. */
export interface DBufferDecalSource {
  /** The alpha and multiply decal boxes (kept and changed in place: the draw reads it each frame). */
  readonly meshes: AbstractMesh[];
  /** Whether the scene has an alpha or multiply decal batch, with decals to draw now or not (ADR 0815). */
  present(): boolean;
  warnOnce(key: string, message: string): void;
}

/**
 * @internal The scene's `"dbuffer"` provider (ADR 0785 §6), while the decals feature is loaded: `dispose` takes it away.
 */
export class DBufferDecals implements DBufferFramePasses {
  private readonly remove: () => void;
  private readonly kept: DBufferRequest;
  /** The scene frame the scene last had a DBuffer decal batch in, or −∞. */
  private lastSeen = -Infinity;
  private checked = -1;

  constructor(
    private readonly scene: Scene,
    private readonly source: DBufferDecalSource,
  ) {
    const tint = dbufferTintPlane(scene.getEngine());
    this.kept = Object.freeze({ tint });
    this.remove = provideFramePasses(scene, "dbuffer", this);
  }

  request(view: CameraView): DBufferRequest | null {
    const frame = this.scene.getFrameId();
    if (this.checked !== frame) {
      this.checked = frame;
      if (this.source.present()) this.lastSeen = frame;
    }
    if (frame - this.lastSeen > LINGER_FRAMES) return null;
    if ((view.camera.layerMask & DECAL_LAYERS) === 0) return null;
    return this.kept;
  }

  add(graph: FrameGraph, scene: Scene, o: FramePassContext & { geometry: Readonly<GeometryHandles> }): ReturnType<DBufferFramePasses["add"]> {
    const tint = !!o.plan.dbuffer?.tint;
    if (!tint) this.source.warnOnce("dbuffer-tint", "This GPU blends one way for every target (WebGL2 without OES_draw_buffers_indexed): multiply decals darken in grey.");
    const draw = new DBufferDrawTask(`dbuffer${o.index}`, graph, scene, tint, this.source.meshes, o.geometry);
    draw.shadowGenerators = [...o.shadowGenerators]; // so it doesn't switch the lights' shadows (see the task)
    draw.camera = o.camera;
    draw.size = { ...o.size };
    draw.sizeIsPercentage = false;
    graph.addTask(draw);
    const shape: ResolveShape = { tint, reflectivity: !!o.plan.geometry?.reflectivity, albedo: !!o.plan.geometry?.albedo };
    const resolve = new DBufferResolveTask(`decalResolve${o.index}`, graph, o.camera, o.viewport, o.size, draw, o.geometry, shape);
    graph.addTask(resolve);
    packedViews.set(o.camera, { graph, handle: resolve.packed, texture: null });
    return {
      reads: [resolve.packed],
      jittered: [draw],
      patched: resolve.patched,
    };
  }

  dispose(): void {
    this.remove();
  }
}
