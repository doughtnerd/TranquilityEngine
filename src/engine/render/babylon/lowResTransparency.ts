/**
 * ADR 0673: particle outputs drawn at half resolution, composited with a depth-aware upsample. The one module that
 * knows how; the frame graph (`frameGraph.ts`) only asks whether a scene wants the pass (`wantsLowResPass`), keeps
 * half-res meshes out of a camera's full-res render pass (`keepHalfResOut`) and adds the passes per camera
 * (`addLowResTasks`) after its render pass, before its effects. The pass plan (`render/passPlan.ts`) plans the `lowres`
 * pass, and the geometry pass for its depth.
 *
 * Per camera:
 * 1. **Downsampled depth**: the geometry pass's linear view depth reduced to half size, each texel the nearest of the
 *    2×2 it covers (`mycoNearestDepth`, `render/lowResDepth.ts`), so a particle behind a thin edge is hidden.
 * 2. **Half-res draw**: a half-size RGBA16F target cleared to transparent black, into which only the half-res meshes
 *    draw (their materials test depth by hand against the downsampled depth, `lowResDepth`, and blend premultiplied).
 * 3. **Composite**: a full-screen pass puts the half-res target over the camera's colour (premultiplied over) with the
 *    depth-aware upsample (`mycoUpsampleWeights`): bilinear where the four half-size depths agree with the pixel's, else
 *    the texel nearest in depth.
 *
 * As built: the composite writes a new texture (the camera's colour plus the half-res target, blended in its shader)
 * rather than blending onto the camera's colour in place, which may be multisampled; half-res meshes are kept out of
 * the full-res render pass by its readiness check (as the geometry pass leaves out meshes kept out of the scene depth,
 * ADR 0663) rather than by a layer mask, since editor cameras see every layer.
 *
 * Babylon types stay in this folder (ADR 0010).
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import type { FrameGraphObjectList } from "@babylonjs/core/FrameGraph/frameGraphObjectList.js";
import type { FrameGraphRenderContext } from "@babylonjs/core/FrameGraph/frameGraphRenderContext.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import type { FrameGraphRenderPass } from "@babylonjs/core/FrameGraph/Passes/renderPass.js";
import { FrameGraphCustomPostProcessTask } from "@babylonjs/core/FrameGraph/Tasks/PostProcesses/customPostProcessTask.js";
import { FrameGraphObjectRendererTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/objectRendererTask.js";
import type { FrameGraphShadowGeneratorTask } from "@babylonjs/core/FrameGraph/Tasks/Rendering/shadowGeneratorTask.js";
import { FrameGraphClearTextureTask } from "@babylonjs/core/FrameGraph/Tasks/Texture/clearTextureTask.js";
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { InternalTexture } from "@babylonjs/core/Materials/Textures/internalTexture.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import type { IViewportLike } from "@babylonjs/core/Maths/math.like.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { LOW_RES_DEPTH } from "../lowResDepth";
import { unmarked } from "./materialDirty";
import { sortByQueues } from "./queues";
import { ViewportScale } from "./viewportScale";

// --- which meshes draw at half resolution -------------------------------------------------------------------

/** Half-res meshes, per scene; a mesh leaves when disposed. */
const halfResMeshes = new WeakMap<Scene, Set<AbstractMesh>>();
/** Per scene: frames (`wantsLowResPass` calls) since it last had an enabled half-res mesh. */
const idleFrames = new WeakMap<Scene, number>();

/**
 * How many frames the pass stays planned after a scene's last half-res mesh went away, so effects that come and go
 * (a one-shot explosion's smoke) don't rebuild the frame graph each time (about five seconds at 60 frames a second).
 */
export const LOW_RES_LINGER_FRAMES = 300;

/**
 * @internal Draw `mesh` at half resolution (`on`) or not: kept out of every camera's full-res render pass and drawn in
 * its half-res pass. Its material must test depth by hand against `lowResDepth` (the kernel draws' `halfRes` shader
 * option) and blend premultiplied (`halfResAlphaMode`).
 */
export function drawAtHalfResolution(mesh: AbstractMesh, on: boolean): void {
  const scene = mesh.getScene();
  let set = halfResMeshes.get(scene);
  if (!on) {
    set?.delete(mesh);
    return;
  }
  if (!set) halfResMeshes.set(scene, (set = new Set()));
  if (set.has(mesh)) return;
  set.add(mesh);
  mesh.onDisposeObservable.addOnce(() => halfResMeshes.get(scene)?.delete(mesh));
}

/** Whether `mesh` draws at half resolution. */
export function drawsAtHalfResolution(mesh: AbstractMesh): boolean {
  return !!halfResMeshes.get(mesh.getScene())?.has(mesh);
}

/**
 * @internal Whether `scene`'s cameras need the half-res pass this frame: an enabled half-res mesh exists, or one did
 * within `LOW_RES_LINGER_FRAMES` calls. Call once a frame (the frame graph does, before planning).
 */
export function wantsLowResPass(scene: Scene): boolean {
  let any = false;
  const set = halfResMeshes.get(scene);
  if (set) {
    for (const m of set) {
      if (m.isEnabled()) {
        any = true;
        break;
      }
    }
  }
  if (any) {
    idleFrames.set(scene, 0);
    return true;
  }
  const idle = idleFrames.get(scene);
  if (idle === undefined) return false;
  if (idle + 1 >= LOW_RES_LINGER_FRAMES) {
    idleFrames.delete(scene);
    return false;
  }
  idleFrames.set(scene, idle + 1);
  return true;
}

/** The alpha mode a half-res draw blends into its premultiplied target with: additive adds, the rest go over. */
export function halfResAlphaMode(additive: boolean): number {
  return additive ? Constants.ALPHA_ONEONE : Constants.ALPHA_PREMULTIPLIED_PORTERDUFF;
}

/**
 * @internal Keep half-res meshes out of a camera's full-res render pass (`task`, a camera that has the half-res pass):
 * skipped as not ready (ready while pre-warming, so they don't hold the pass back).
 */
export function keepHalfResOut(task: FrameGraphObjectRendererTask): void {
  const renderer = task.objectRenderer;
  const ready = renderer.customIsReadyFunction;
  renderer.customIsReadyFunction = (mesh, refreshRate, preWarm) =>
    drawsAtHalfResolution(mesh) ? !!preWarm : ready ? ready(mesh, refreshRate, preWarm) : mesh.isReady(!!preWarm || refreshRate === 0);
}

// --- the shaders -------------------------------------------------------------------------------------------

const DOWNSAMPLE_SHADER = "mycoLowResDepth";
const COMPOSITE_SHADER = "mycoLowResComposite";
const UNIFORMS = ["lowResScale"];
const COMPOSITE_SAMPLERS = ["lowColor", "lowDepth", "sceneDepth"];

/**
 * The downsample: `textureSampler` is the full-size depth; `lowResScale.xy` the full size over the half size, `zw` the
 * last texel of the depth drawn this frame (ADR 0780 §2.2: taps stay inside the sub-rectangle).
 */
ShaderStore.ShadersStore[`${DOWNSAMPLE_SHADER}PixelShader`] = /* glsl */ `
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform vec4 lowResScale;
${LOW_RES_DEPTH.text("glsl")}
void main(void) {
  ivec2 maxc = min(textureSize(textureSampler, 0) - ivec2(1), ivec2(lowResScale.zw));
  ivec2 b = ivec2(floor(gl_FragCoord.xy * lowResScale.xy - 0.5));
  float a = abs(texelFetch(textureSampler, clamp(b, ivec2(0), maxc), 0).r);
  float c = abs(texelFetch(textureSampler, clamp(b + ivec2(1, 0), ivec2(0), maxc), 0).r);
  float d = abs(texelFetch(textureSampler, clamp(b + ivec2(0, 1), ivec2(0), maxc), 0).r);
  float e = abs(texelFetch(textureSampler, clamp(b + ivec2(1, 1), ivec2(0), maxc), 0).r);
  gl_FragColor = vec4(mycoNearestDepth(a, c, d, e), 0.0, 0.0, 1.0);
}
`;
ShaderStore.ShadersStoreWGSL[`${DOWNSAMPLE_SHADER}PixelShader`] = /* wgsl */ `
varying vUV: vec2f;
var textureSamplerSampler: sampler;
var textureSampler: texture_2d<f32>;
uniform lowResScale: vec4f;
${LOW_RES_DEPTH.text("wgsl")}
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let maxc = min(vec2i(textureDimensions(textureSampler)) - vec2i(1), vec2i(uniforms.lowResScale.zw));
  let b = vec2i(floor(fragmentInputs.position.xy * uniforms.lowResScale.xy - 0.5));
  let a = abs(textureLoad(textureSampler, clamp(b, vec2i(0), maxc), 0).r);
  let c = abs(textureLoad(textureSampler, clamp(b + vec2i(1, 0), vec2i(0), maxc), 0).r);
  let d = abs(textureLoad(textureSampler, clamp(b + vec2i(0, 1), vec2i(0), maxc), 0).r);
  let e = abs(textureLoad(textureSampler, clamp(b + vec2i(1, 1), vec2i(0), maxc), 0).r);
  fragmentOutputs.color = vec4f(mycoNearestDepth(a, c, d, e), 0.0, 0.0, 1.0);
}
`;

/**
 * The composite: `textureSampler` is the camera's colour, `sceneDepth` its full-size depth, `lowColor` and `lowDepth`
 * the half-res target and depth; `lowResScale.xy` the half size over the full size, `zw` the last half-size texel drawn
 * this frame (ADR 0780 §2.2). Premultiplied over.
 */
ShaderStore.ShadersStore[`${COMPOSITE_SHADER}PixelShader`] = /* glsl */ `
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform sampler2D lowColor;
uniform sampler2D lowDepth;
uniform sampler2D sceneDepth;
uniform vec4 lowResScale;
${LOW_RES_DEPTH.text("glsl")}
void main(void) {
  ivec2 pc = ivec2(gl_FragCoord.xy);
  vec4 scene = texelFetch(textureSampler, pc, 0);
  float full = abs(texelFetch(sceneDepth, pc, 0).r);
  vec2 hp = gl_FragCoord.xy * lowResScale.xy - 0.5;
  vec2 base = floor(hp);
  ivec2 b = ivec2(base);
  ivec2 maxc = min(textureSize(lowColor, 0) - ivec2(1), ivec2(lowResScale.zw));
  ivec2 p0 = clamp(b, ivec2(0), maxc);
  ivec2 p1 = clamp(b + ivec2(1, 0), ivec2(0), maxc);
  ivec2 p2 = clamp(b + ivec2(0, 1), ivec2(0), maxc);
  ivec2 p3 = clamp(b + ivec2(1, 1), ivec2(0), maxc);
  vec4 depths = abs(vec4(texelFetch(lowDepth, p0, 0).r, texelFetch(lowDepth, p1, 0).r, texelFetch(lowDepth, p2, 0).r, texelFetch(lowDepth, p3, 0).r));
  vec4 w = mycoUpsampleWeights(full, depths, hp - base);
  vec4 low = texelFetch(lowColor, p0, 0) * w.x + texelFetch(lowColor, p1, 0) * w.y + texelFetch(lowColor, p2, 0) * w.z + texelFetch(lowColor, p3, 0) * w.w;
  gl_FragColor = vec4(low.rgb + scene.rgb * (1.0 - low.a), low.a + scene.a * (1.0 - low.a));
}
`;
ShaderStore.ShadersStoreWGSL[`${COMPOSITE_SHADER}PixelShader`] = /* wgsl */ `
varying vUV: vec2f;
var textureSamplerSampler: sampler;
var textureSampler: texture_2d<f32>;
var lowColorSampler: sampler;
var lowColor: texture_2d<f32>;
var lowDepthSampler: sampler;
var lowDepth: texture_2d<f32>;
var sceneDepthSampler: sampler;
var sceneDepth: texture_2d<f32>;
uniform lowResScale: vec4f;
${LOW_RES_DEPTH.text("wgsl")}
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  let pc = vec2i(fragmentInputs.position.xy);
  let scene = textureLoad(textureSampler, pc, 0);
  let full = abs(textureLoad(sceneDepth, pc, 0).r);
  let hp = fragmentInputs.position.xy * uniforms.lowResScale.xy - 0.5;
  let base = floor(hp);
  let b = vec2i(base);
  let maxc = min(vec2i(textureDimensions(lowColor)) - vec2i(1), vec2i(uniforms.lowResScale.zw));
  let p0 = clamp(b, vec2i(0), maxc);
  let p1 = clamp(b + vec2i(1, 0), vec2i(0), maxc);
  let p2 = clamp(b + vec2i(0, 1), vec2i(0), maxc);
  let p3 = clamp(b + vec2i(1, 1), vec2i(0), maxc);
  let depths = abs(vec4f(textureLoad(lowDepth, p0, 0).r, textureLoad(lowDepth, p1, 0).r, textureLoad(lowDepth, p2, 0).r, textureLoad(lowDepth, p3, 0).r));
  let w = mycoUpsampleWeights(full, depths, hp - base);
  let low = textureLoad(lowColor, p0, 0) * w.x + textureLoad(lowColor, p1, 0) * w.y + textureLoad(lowColor, p2, 0) * w.z + textureLoad(lowColor, p3, 0) * w.w;
  fragmentOutputs.color = vec4f(low.rgb + scene.rgb * (1.0 - low.a), low.a + scene.a * (1.0 - low.a));
}
`;

// --- the tasks ---------------------------------------------------------------------------------------------

/** The half-res draw: only half-res meshes, and it declares the downsampled depth its materials sample behind the graph's back. */
class FrameGraphLowResDrawTask extends FrameGraphObjectRendererTask {
  readonly reads: FrameGraphTextureHandle[] = [];

  override record(skipCreationOfDisabledPasses?: boolean, additionalExecute?: (context: FrameGraphRenderContext) => void): FrameGraphRenderPass {
    const pass = super.record(skipCreationOfDisabledPasses, additionalExecute);
    if (this.reads.length) pass.addDependencies(this.reads);
    return pass;
  }
}

/** A full-screen pass that also binds (and keeps until it has run) more textures than its source. */
class FrameGraphBindingPostProcessTask extends FrameGraphCustomPostProcessTask {
  readonly textures: [name: string, handle: FrameGraphTextureHandle][] = [];

  override record(skipCreationOfDisabledPasses?: boolean, additionalExecute?: (context: FrameGraphRenderContext) => void, additionalBindings?: (context: FrameGraphRenderContext) => void): FrameGraphRenderPass {
    const pass = super.record(skipCreationOfDisabledPasses, additionalExecute, (context) => {
      const effect = this.drawWrapper.effect;
      if (effect) for (const [name, handle] of this.textures) context.bindTextureHandle(effect, name, handle);
      additionalBindings?.(context);
    });
    if (this.textures.length) pass.addDependencies(this.textures.map(([, h]) => h));
    return pass;
  }
}

/** What a camera's half-res passes are made from. */
export interface LowResInputs {
  /** The camera's index in the frame (names the tasks and textures). */
  index: number;
  camera: TargetCamera;
  /** The camera's colour target size. */
  size: { width: number; height: number };
  /** The camera's culled object list (its render pass's): the half-res meshes are picked from it. */
  objects: FrameGraphObjectList;
  /** The geometry pass's linear view depth, full size. */
  sceneDepth: FrameGraphTextureHandle;
  /** The camera's colour after its render pass (all its full-res transparent draws). */
  color: FrameGraphTextureHandle;
  /** The frame's shadow map tasks (so the pass doesn't switch the lights' shadows off and on). */
  shadowGenerators: FrameGraphShadowGeneratorTask[];
  /**
   * ADR 0780 §2.2: the camera's internal viewport (dynamic resolution), read each frame; `size` is then its allocated
   * size. The downsample and the composite draw its sub-rectangle and tap inside it (the half-res draw follows the
   * camera's own viewport). Without it, the whole of each target.
   */
  viewport?: ViewportScale;
}

/** A camera's half-res passes. */
export class LowResTasks {
  /** The camera's colour with the half-res target composited over it: the source of its effects. */
  readonly output: FrameGraphTextureHandle;
  private readonly depthHandle: FrameGraphTextureHandle;
  private wrapped: { internal: InternalTexture; texture: BaseTexture } | null = null;

  constructor(output: FrameGraphTextureHandle, depth: FrameGraphTextureHandle) {
    this.output = output;
    this.depthHandle = depth;
  }

  /** The downsampled depth as a texture a material binds (this frame graph's; fetch it each frame), or null before it exists. */
  depth(graph: FrameGraph, scene: Scene): BaseTexture | null {
    const internal = graph.textureManager.getTextureFromHandle(this.depthHandle);
    if (!internal) return null;
    if (this.wrapped?.internal !== internal) this.wrapped = { internal, texture: new BaseTexture(scene.getEngine(), internal) };
    return this.wrapped.texture;
  }
}

/** Adds a camera's three half-res passes to `graph` (see the file comment), in order, after its render pass. */
export function addLowResTasks(graph: FrameGraph, scene: Scene, input: LowResInputs): LowResTasks {
  const tm = graph.textureManager;
  const i = input.index;
  const { width, height } = input.size;
  const half = { width: Math.max(1, Math.ceil(width / 2)), height: Math.max(1, Math.ceil(height / 2)) };
  const texture = (name: string, size: { width: number; height: number }, format: number) =>
    tm.createRenderTargetTexture(`${name}${i}`, { size, sizeIsPercentage: false, options: { createMipMaps: false, samples: 1, types: [Constants.TEXTURETYPE_HALF_FLOAT], formats: [format], useSRGBBuffers: [false], labels: [`${name}${i}`] } });
  const language = scene.getEngine().isWebGPU ? ShaderLanguage.WGSL : ShaderLanguage.GLSL;
  // ADR 0780 §2.2: the sub-rectangle drawn this frame, in full-size and half-size texels.
  const viewport = input.viewport ?? new ViewportScale();
  if (!input.viewport) viewport.configure(width, height, 1);
  const fullW = () => Math.max(1, Math.min(width, Math.round(width * viewport.viewportWidth)));
  const fullH = () => Math.max(1, Math.min(height, Math.round(height * viewport.viewportHeight)));
  const rect = viewportRect(viewport);

  // 1. The nearest of each 2×2 of the scene depth.
  const down = new FrameGraphCustomPostProcessTask(`lowresDepth${i}`, graph, { name: DOWNSAMPLE_SHADER, fragmentShader: DOWNSAMPLE_SHADER, useShaderStore: true, shaderLanguage: language, uniforms: [...UNIFORMS], samplers: [] });
  down.sourceTexture = input.sceneDepth;
  down.sourceSamplingMode = Constants.TEXTURE_NEAREST_SAMPLINGMODE;
  down.targetTexture = texture("lowresDepth", half, Constants.TEXTUREFORMAT_R);
  down.viewport = rect;
  down.onApplyObservable.add((effect: Effect) => effect.setFloat4("lowResScale", width / half.width, height / half.height, fullW() - 1, fullH() - 1));
  graph.addTask(down);

  // 2. The half-res meshes into a half-size target cleared to transparent black.
  const clear = new FrameGraphClearTextureTask(`lowresClear${i}`, graph);
  clear.targetTexture = texture("lowresColor", half, Constants.TEXTUREFORMAT_RGBA);
  clear.clearColor = true;
  clear.color.set(0, 0, 0, 0);
  clear.clearDepth = false;
  clear.clearStencil = false;
  graph.addTask(clear);
  const draw = new FrameGraphLowResDrawTask(`lowresDraw${i}`, graph, scene);
  draw.targetTexture = clear.outputTexture;
  draw.camera = input.camera;
  draw.objectList = input.objects;
  draw.shadowGenerators = input.shadowGenerators;
  draw.isMainObjectRenderer = false;
  draw.forceLayerMaskCheck = true;
  unmarked(scene, () => (draw.disableImageProcessing = true)); // as the render pass (ADR 0698 §3)
  draw.reads.push(down.outputTexture);
  draw.objectRenderer.customIsReadyFunction = (mesh, refreshRate, preWarm) => (drawsAtHalfResolution(mesh) ? mesh.isReady(!!preWarm || refreshRate === 0) : !!preWarm);
  sortByQueues(draw.objectRenderer); // ADR 0779 §5: the half-res draws sort as the full-res ones do
  graph.addTask(draw);

  // 3. Composited over the camera's colour with the depth-aware upsample.
  const composite = new FrameGraphBindingPostProcessTask(`lowresComposite${i}`, graph, { name: COMPOSITE_SHADER, fragmentShader: COMPOSITE_SHADER, useShaderStore: true, shaderLanguage: language, uniforms: [...UNIFORMS], samplers: [...COMPOSITE_SAMPLERS] });
  composite.sourceTexture = input.color;
  composite.sourceSamplingMode = Constants.TEXTURE_NEAREST_SAMPLINGMODE;
  composite.targetTexture = texture("lowresOut", { width, height }, Constants.TEXTUREFORMAT_RGBA);
  composite.textures.push(["lowColor", draw.outputTexture], ["lowDepth", down.outputTexture], ["sceneDepth", input.sceneDepth]);
  composite.viewport = rect;
  // The half-size texels drawn: the half of the full ones, rounded up as the half size is.
  composite.onApplyObservable.add((effect: Effect) => effect.setFloat4("lowResScale", half.width / width, half.height / height, Math.min(half.width, Math.ceil(fullW() / 2)) - 1, Math.min(half.height, Math.ceil(fullH() / 2)) - 1));
  graph.addTask(composite);

  return new LowResTasks(composite.outputTexture, down.outputTexture);
}

/** `viewport`'s sub-rectangle as Babylon's relative viewport, read live when a task draws (it allocates nothing). */
function viewportRect(viewport: ViewportScale): IViewportLike {
  return {
    x: 0,
    y: 0,
    get width() {
      return viewport.viewportWidth;
    },
    get height() {
      return viewport.viewportHeight;
    },
  };
}

// --- a depth to bind before the pass exists ------------------------------------------------------------------

const emptyDepths = new WeakMap<Scene, RawTexture>();

/**
 * A 1×1 depth of 0 ("nothing drawn": every particle passes) for a half-res material to compile with before its
 * camera's downsampled depth exists (the frame graph rebuilding), and for a soft particle material while its camera
 * has no scene depth (the same encoding: linear view depth, 0 nothing drawn, so nothing fades).
 */
export function emptyLowResDepth(scene: Scene): RawTexture {
  let t = emptyDepths.get(scene);
  if (!t) {
    t = RawTexture.CreateRGBATexture(new Float32Array(4), 1, 1, scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
    t.name = "empty low-res depth";
    emptyDepths.set(scene, t);
    scene.onDisposeObservable.addOnce(() => emptyDepths.delete(scene));
  }
  return t;
}
