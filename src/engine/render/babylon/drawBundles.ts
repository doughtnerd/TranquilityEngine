/**
 * A draw that is the same as last frame's plays back its recorded commands (ADR 0734): Babylon 9.32's WebGPU
 * non-compatibility mode, which keeps one render bundle per draw context, made safe for what the engine does.
 *
 * Babylon drops a kept bundle when the draw's uniform buffers, textures or samplers change. It expects the application
 * to keep everything else the bundle recorded fixed, and the engine doesn't: instance buffers are replaced when they
 * outgrow their size, a mesh's geometry and level of detail change, and one draw context can draw with another
 * pipeline state. So before each draw this compares what the draw would record now (vertex and index buffers,
 * pipeline state, pass formats, range and instance count) with what its bundle recorded, and drops the bundle on any
 * difference. That costs far less than finding the pipeline and setting every buffer and bind group again.
 *
 * Babylon also draws every instanced mesh indirectly in this mode, so that a bundle outlives a change of instance
 * count. Each indirect draw has to be validated on the GPU, so only draws that ask for one, and those whose instances the
 * GPU culls (`indirectDraws`, ADR 0740), are indirect here; a new instance count records again.
 *
 * Babylon begins a render target's pass at its first draw, and only then gives the pipeline state the pass's colour
 * targets: between a bind and that draw it holds none, whatever the target has. So the pass is begun before comparing.
 * Compared before, the first draw of a pass read the same nothing for every target, and a recording for an image and a
 * second target was played into a pass with the image alone (WebGPU: "Attachment state of renderBundles[0] … is not
 * compatible", and the frame's commands were refused).
 *
 * Relies on Babylon internals (`WebGPUEngine._draw`, `WebGPUDrawContext.fastBundle`, `WebGPUCacheRenderPipeline`'s
 * state fields): re-check on each Babylon upgrade. Not public API (ADR 0010).
 */
import type { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine.js";
import { onceWarner } from "../../core/onceWarnings";

const warnOnce = onceWarner({ prefix: "[myco] " });

/** Draws whose instance count the GPU finds (ADR 0740): the arguments to draw with, by the buffer a mesh's `world0` comes from. */
export interface IndirectDraw {
  args(): object;
  /** Where the arguments of a range of indices are, in bytes; -1 while it has none: it isn't drawn. */
  offset(start: number, count: number): number;
}
export const indirectDraws = new WeakMap<object, IndirectDraw>();

interface BoundVertexBuffer {
  effectiveBuffer?: { underlyingResource: unknown } | null;
}
type VertexBuffers = Record<string, BoundVertexBuffer | null | undefined>;

interface DrawContext {
  fastBundle?: object;
  indirectDrawBuffer?: object;
  /** Our patch: where in it the arguments are, in bytes. */
  indirectDrawOffset?: number;
  _indirectDrawData?: Uint32Array;
  /** True only where the caller asked for indirect draws itself (a GPU particle system). */
  _enableIndirectDrawInCompatMode: boolean;
}

/** The state a pipeline is looked up by. */
interface PipelineState {
  indexBuffer: { underlyingResource: unknown } | null;
  _vertexBuffers: VertexBuffers | null;
  _overrideVertexBuffers: VertexBuffers | null;
  _frontFace: number;
  _cullEnabled: boolean;
  _cullFace: number;
  _clampDepth: boolean;
  _alphaToCoverageEnabled: boolean;
  _depthBias: number;
  _depthBiasSlopeScale: number;
  _depthTestEnabled: boolean;
  _depthWriteEnabled: boolean;
  _depthCompare: number;
  _depthStencilFormat: number;
  _writeMask: number;
  _colorFormat: number;
  _mrtAttachments: number;
  _mrtEnabledMask: number;
  _alphaBlendEnabled: boolean[];
  _alphaBlendFuncParams: (number | null)[];
  _alphaBlendEqParams: (number | null)[];
  _stencilEnabled: boolean;
  _stencilFrontCompare: number;
  _stencilFrontDepthFailOp: number;
  _stencilFrontPassOp: number;
  _stencilFrontFailOp: number;
  _stencilBackCompare: number;
  _stencilBackDepthFailOp: number;
  _stencilBackPassOp: number;
  _stencilBackFailOp: number;
  _stencilReadMask: number;
  _stencilWriteMask: number;
}

interface Internals {
  _draw(drawType: number, fillMode: number, start: number, count: number, instancesCount: number): void;
  applyStates(): void;
  /** Begins the bound target's pass when it hasn't begun, as Babylon's own `_draw` does first. */
  _getCurrentRenderPass(): unknown;
  /** Null from a target's bind until its pass begins. */
  _currentRenderPass: object | null;
  getCurrentRenderPassName?(): string | undefined;
  _currentDrawContext: DrawContext;
  _currentMaterialContext: { uniqueId: number };
  _currentEffect: { uniqueId: number; name?: unknown; _pipelineContext: { shaderProcessingContext: { attributeNamesFromEffect: string[] } } };
  _cacheRenderPipeline: PipelineState;
  currentSampleCount: number;
}

/** What a draw context's bundle was recorded with. */
interface Recorded {
  numbers: number[];
  buffers: unknown[];
  /** Whether its last draw began its pass, and the colour targets the pipeline state held just before it did. */
  first: boolean;
  attachments: number;
  mask: number;
}

/** What `changed` found: nothing, the pass's colour targets alone, or anything else. */
const SAME = 0;
const TARGETS = 1;
const CHANGED = 2;

const MAX_TARGETS = 8;

/** Write `value` at `at`; returns whether it differs from what was there. */
function put<T>(into: T[], at: number, value: T): boolean {
  if (into[at] === value) return false;
  into[at] = value;
  return true;
}

/** Note in `was` what the draw about to run would record; returns what of it changed (`SAME`, `TARGETS`, `CHANGED`). */
function changed(engine: Internals, was: Recorded, drawType: number, fillMode: number, start: number, count: number, instances: number, args: object | undefined, offset: number): number {
  const s = engine._cacheRenderPipeline;
  const n = was.numbers;
  let i = 0;
  let diff = false;
  let targets = false;
  const number = (value: number): void => {
    if (put(n, i++, value)) diff = true;
  };
  number(engine._currentEffect.uniqueId);
  number(engine._currentMaterialContext.uniqueId);
  number(start);
  number(count);
  number(instances);
  number(offset);
  number(
    drawType |
      (s._cullEnabled ? s._cullFace << 1 : 0) |
      (s._frontFace << 3) |
      (s._clampDepth ? 32 : 0) |
      (s._alphaToCoverageEnabled ? 64 : 0) |
      (s._depthTestEnabled ? 128 | (s._depthCompare << 8) : 0) |
      (s._depthWriteEnabled ? 2048 : 0) |
      (s._writeMask ? 4096 : 0) |
      (fillMode << 13) |
      (engine.currentSampleCount << 18),
  );
  number(s._depthBias);
  number(s._depthBiasSlopeScale);
  number(s._depthStencilFormat);
  number(s._colorFormat);
  // The pass's colour targets (their formats, and which are written): set when the pass begins, not when it's bound.
  if (put(n, i++, s._mrtAttachments)) targets = true;
  if (put(n, i++, s._mrtEnabledMask)) targets = true;
  if (s._stencilEnabled) {
    number(1 + s._stencilFrontCompare + (s._stencilFrontDepthFailOp << 3) + (s._stencilFrontPassOp << 6) + (s._stencilFrontFailOp << 9) + (s._stencilBackCompare << 12) + (s._stencilBackDepthFailOp << 15) + (s._stencilBackPassOp << 18) + (s._stencilBackFailOp << 21));
    number(s._stencilReadMask);
    number(s._stencilWriteMask);
  } else number(0);
  for (let t = 0; t < MAX_TARGETS; t++) {
    if (!s._alphaBlendEnabled[t]) continue;
    number(t);
    for (let k = t * 4; k < t * 4 + 4; k++) number(s._alphaBlendFuncParams[k] ?? -1);
    for (let k = t * 2; k < t * 2 + 2; k++) number(s._alphaBlendEqParams[k] ?? -1);
  }
  if (n.length !== i) {
    n.length = i;
    diff = true;
  }

  const b = was.buffers;
  const names = engine._currentEffect._pipelineContext.shaderProcessingContext.attributeNamesFromEffect;
  const own = s._vertexBuffers;
  const override = s._overrideVertexBuffers;
  if (put(b, 0, s.indexBuffer?.underlyingResource)) diff = true;
  if (put(b, 1, args)) diff = true;
  let at = 2;
  for (let a = 0; a < names.length; a++) {
    const name = names[a]!;
    const buffer = override?.[name] ?? own?.[name];
    // The object stands for its offset, stride and format, which never change; its GPU buffer can be replaced.
    if (put(b, at++, buffer)) diff = true;
    if (put(b, at++, buffer?.effectiveBuffer?.underlyingResource)) diff = true;
  }
  if (b.length !== at) {
    b.length = at;
    diff = true;
  }
  return diff ? CHANGED : targets ? TARGETS : SAME;
}

/** A shader's name for a message. */
function shaderName(effect: Internals["_currentEffect"]): string {
  const name = effect.name as string | { fragment?: unknown; vertex?: unknown } | undefined;
  const text = typeof name === "string" ? name : name?.fragment ?? name?.vertex;
  return typeof text === "string" ? text.slice(0, 60) : "unnamed";
}

/** @internal Have `gpu` keep each draw's commands and play them back while the draw stays the same. */
export function keepDrawBundles(gpu: WebGPUEngine): void {
  const engine = gpu as unknown as Internals;
  const recorded = new WeakMap<DrawContext, Recorded>();
  const draw = engine._draw;
  gpu.compatibilityMode = false;
  engine._draw = function (drawType, fillMode, start, count, instancesCount) {
    const context = engine._currentDrawContext;
    const buffers = engine._cacheRenderPipeline;
    const world = buffers._overrideVertexBuffers?.world0 ?? buffers._vertexBuffers?.world0;
    const culled = world ? indirectDraws.get(world) : undefined;
    const offset = culled ? culled.offset(start, count) : 0;
    if (offset < 0) return;
    // The state as the draw will have it: the pass's colour targets are known only once it has begun, and Babylon
    // copies stencil and blending over only in `applyStates`.
    const first = !engine._currentRenderPass;
    const attachments = buffers._mrtAttachments;
    const mask = buffers._mrtEnabledMask;
    engine._getCurrentRenderPass();
    engine.applyStates();
    let was = recorded.get(context);
    if (!was) recorded.set(context, (was = { numbers: [], buffers: [], first: false, attachments: 0, mask: 0 }));
    const args = culled?.args();
    const diff = changed(engine, was, drawType, fillMode, start, count, instancesCount, args, offset);
    if (diff !== SAME) {
      // What comparing before the pass began couldn't see: this draw and its last each began their pass, from the same
      // state, and only the targets the passes began with differ. Reported, because nothing known should leave a
      // recording on a draw whose pass was rebuilt.
      if (diff === TARGETS && first && was.first && was.attachments === attachments && was.mask === mask && context.fastBundle) {
        const pass = engine.getCurrentRenderPassName?.() ?? "unnamed";
        warnOnce(
          `targets|${pass}`,
          `The first draw of the "${pass}" pass (shader "${shaderName(engine._currentEffect)}") still had commands recorded for other colour targets than the pass has now. They were recorded again (ADR 0734); played back, WebGPU would have refused the frame ("Attachment state of renderBundles[0] … is not compatible"). Please report this message.`,
        );
      }
      context.fastBundle = undefined;
    }
    was.first = first;
    was.attachments = attachments;
    was.mask = mask;
    if (context._enableIndirectDrawInCompatMode || (!args && !context.indirectDrawBuffer)) {
      draw.call(engine, drawType, fillMode, start, count, instancesCount);
      return;
    }
    const own = context.indirectDrawBuffer, data = context._indirectDrawData;
    context.indirectDrawBuffer = args;
    context._indirectDrawData = undefined; // Babylon writes the count it knows with it
    context.indirectDrawOffset = offset;
    try {
      draw.call(engine, drawType, fillMode, start, count, instancesCount);
    } finally {
      context.indirectDrawBuffer = own;
      context._indirectDrawData = data;
      context.indirectDrawOffset = 0;
    }
  };
}
