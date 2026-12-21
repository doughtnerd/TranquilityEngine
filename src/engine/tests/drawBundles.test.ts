// ADR 0734: a draw that is the same as last frame's plays its recorded commands back
// (`render/babylon/drawBundles.ts`). No WebGPU in Node, so the hook runs against a stand-in for Babylon's engine with
// the members it reads, whose `_draw` keeps a bundle per draw context as Babylon 9.32's does: it records when the
// context has none, and otherwise plays back what it recorded. `submitted` is what reached the GPU.
import type { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine.js";
import { describe, expect, it, vi } from "vitest";
import { indirectDraws, keepDrawBundles } from "../render/babylon/drawBundles";

const gpuBuffer = (name: string) => ({ underlyingResource: { name } });

function context() {
  return { fastBundle: undefined as object | undefined, indirectDrawBuffer: undefined as object | undefined, _enableIndirectDrawInCompatMode: false };
}

/** A render target: its colour textures' formats, as Babylon's format indices. */
interface Target {
  formats: number[];
  /** One texture bound alone (a cube face, a mip): Babylon gives the pipeline state nothing more when its pass begins. */
  single?: boolean;
}

function fakes() {
  const position = { effectiveBuffer: gpuBuffer("position") };
  const world = { effectiveBuffer: gpuBuffer("world") };
  const state = {
    indexBuffer: gpuBuffer("index"),
    _vertexBuffers: { position } as Record<string, { effectiveBuffer: ReturnType<typeof gpuBuffer> }>,
    _overrideVertexBuffers: { world } as Record<string, { effectiveBuffer: ReturnType<typeof gpuBuffer> }> | null,
    _frontFace: 1,
    _cullEnabled: true,
    _cullFace: 1,
    _clampDepth: false,
    _alphaToCoverageEnabled: false,
    _depthBias: 0,
    _depthBiasSlopeScale: 0,
    _depthTestEnabled: true,
    _depthWriteEnabled: true,
    _depthCompare: 3,
    _depthStencilFormat: 10,
    _writeMask: 15,
    _colorFormat: 5,
    _mrtAttachments: 0,
    _mrtEnabledMask: 0xffff,
    _alphaBlendEnabled: [false],
    _alphaBlendFuncParams: [770, 771, 1, 1] as (number | null)[],
    _alphaBlendEqParams: [32774, 32774] as (number | null)[],
    _stencilEnabled: false,
    _stencilFrontCompare: 7,
    _stencilFrontDepthFailOp: 1,
    _stencilFrontPassOp: 1,
    _stencilFrontFailOp: 1,
    _stencilBackCompare: 7,
    _stencilBackDepthFailOp: 1,
    _stencilBackPassOp: 1,
    _stencilBackFailOp: 1,
    _stencilReadMask: 255,
    _stencilWriteMask: 255,
  };
  const engine = {
    compatibilityMode: true,
    currentSampleCount: 1,
    /** The pass being drawn into; null from a target's bind until its first draw, as Babylon begins passes. */
    _currentRenderPass: {} as object | null,
    _currentRenderTarget: null as Target | null,
    passes: 0,
    getCurrentRenderPassName: () => "render0",
    /** As Babylon's `_startRenderTargetRenderPass`: only now does the pipeline state get the pass's colour targets. */
    _getCurrentRenderPass() {
      if (!this._currentRenderPass) {
        const target = this._currentRenderTarget;
        if (target && !target.single) {
          state._mrtAttachments = target.formats.reduce((sum, f, i) => sum + f * 64 ** i, 0);
          state._mrtEnabledMask = (1 << target.formats.length) - 1;
        }
        this._currentRenderPass = {};
        this.passes++;
      }
      return this._currentRenderPass;
    },
    /** Blending as the material asked for it; the pipeline state has it only once it's applied. */
    blending: false,
    applyStates() {
      state._alphaBlendEnabled = [this.blending];
    },
    _cacheRenderPipeline: state,
    _currentDrawContext: context(),
    _currentMaterialContext: { uniqueId: 1 },
    _currentEffect: { uniqueId: 1, name: "pbr", _pipelineContext: { shaderProcessingContext: { attributeNamesFromEffect: ["position", "world", "color"] } } },
    recordings: 0,
    submitted: [] as { count: number; instances: number; indirect: boolean; targets: number; buffers: unknown[] }[],
    _draw(_type: number, _fill: number, _start: number, count: number, instances: number) {
      this._getCurrentRenderPass();
      this.applyStates();
      const c = this._currentDrawContext;
      if (!c.fastBundle) {
        this.recordings++;
        c.fastBundle = { count, instances, indirect: !!c.indirectDrawBuffer, targets: this._currentRenderTarget?.formats.length ?? 1, buffers: [state.indexBuffer, position, state._overrideVertexBuffers?.world].map((b) => (b && "effectiveBuffer" in b ? b.effectiveBuffer : b)?.underlyingResource) };
      }
      this.submitted.push(c.fastBundle as never);
    },
  };
  keepDrawBundles(engine as unknown as WebGPUEngine);
  /**
   * As Babylon's `bindFramebuffer`: the pass before ends, the next begins at its first draw, and until then the pipeline
   * state has no colour targets but the first one's format. Unbinding the target before is what clears them, so the
   * engine's first bind leaves the state as it was made (every target written).
   */
  const bind = (target: Target): void => {
    if (engine._currentRenderTarget) {
      state._mrtAttachments = 0;
      state._mrtEnabledMask = 0;
    }
    engine._currentRenderTarget = target;
    engine._currentRenderPass = null;
    state._colorFormat = target.formats[0]!;
  };
  return { engine, state, position, world, bind, draw: (count = 36, instances = 2, start = 0, fill = 0) => engine._draw(0, fill, start, count, instances) };
}

describe("kept draw bundles (ADR 0734)", () => {
  it("records a draw once and plays it back while nothing changes", () => {
    const f = fakes();
    expect(f.engine.compatibilityMode).toBe(false); // the mode that keeps bundles
    f.draw();
    f.draw();
    f.draw();
    expect(f.engine.recordings).toBe(1);
    expect(f.engine.submitted).toHaveLength(3);
  });

  it("never plays back a buffer that was replaced", () => {
    const f = fakes();
    f.draw();
    const bigger = gpuBuffer("world, bigger");
    f.world.effectiveBuffer = bigger; // the same vertex buffer object with a new GPU buffer
    f.draw();
    expect(f.engine.submitted[1]!.buffers).toContain(bigger.underlyingResource);
    f.state._overrideVertexBuffers = { world: { effectiveBuffer: gpuBuffer("another pass's") } };
    f.draw();
    f.state.indexBuffer = gpuBuffer("index, coarser");
    f.draw();
    expect(f.engine.submitted[3]!.buffers[0]).toBe(f.state.indexBuffer.underlyingResource);
    f.draw();
    expect(f.engine.recordings).toBe(4);
  });

  it("records again for another range, instance count, effect, sample count or fill mode", () => {
    const f = fakes();
    f.draw();
    f.draw(72);
    f.draw(72, 3);
    expect(f.engine.submitted.at(-1)).toMatchObject({ count: 72, instances: 3 });
    f.draw(72, 3, 36);
    f.draw(72, 3, 36, 1);
    f.engine.currentSampleCount = 4;
    f.draw(72, 3, 36, 1);
    f.engine._currentEffect = { ...f.engine._currentEffect, uniqueId: 2 };
    f.draw(72, 3, 36, 1);
    expect(f.engine.recordings).toBe(7);
  });

  it.each([
    ["culling", { _cullEnabled: false }],
    ["the culled side", { _cullFace: 2 }],
    ["winding", { _frontFace: 2 }],
    ["the depth test", { _depthCompare: 6 }],
    ["depth writes", { _depthWriteEnabled: false }],
    ["depth bias", { _depthBias: 1 }],
    ["colour writes", { _writeMask: 0 }],
    ["the depth format", { _depthStencilFormat: 11 }],
    ["the colour format", { _colorFormat: 6 }],
    ["the render targets", { _mrtAttachments: 77 }],
    ["stencil", { _stencilEnabled: true }],
  ])("records again when %s changes", (_what, change) => {
    const f = fakes();
    f.draw();
    Object.assign(f.state, change);
    f.draw();
    f.draw();
    expect(f.engine.recordings).toBe(2);
  });

  it("compares the blending the draw will have, not the last draw's", () => {
    const f = fakes();
    f.draw();
    f.engine.blending = true;
    f.draw();
    expect(f.engine.recordings).toBe(2);
    f.state._alphaBlendFuncParams = [1, 771, 1, 1];
    f.draw();
    f.draw();
    expect(f.engine.recordings).toBe(3);
  });

  it("keeps each draw context's own recording", () => {
    const f = fakes();
    const a = f.engine._currentDrawContext;
    const b = context();
    f.draw(36);
    f.engine._currentDrawContext = b;
    f.draw(72);
    f.engine._currentDrawContext = a;
    f.draw(36);
    expect(f.engine.recordings).toBe(2);
    expect(f.engine.submitted.map((s) => s.count)).toEqual([36, 72, 36]);
  });

  it("records a pass's first draw again when the pass has other colour targets", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const f = fakes();
      const image = 5;
      // The image and a second target, frame after frame: the draw begins the pass each time and stays recorded.
      for (let frame = 0; frame < 3; frame++) {
        f.bind({ formats: [image, image] });
        f.draw();
      }
      expect(f.engine.recordings).toBe(1);
      expect(warn).not.toHaveBeenCalled();
      // The pass is rebuilt with the image alone (a tier without the second target). Nothing else about the draw changed.
      f.bind({ formats: [image] });
      f.draw();
      expect(f.engine.recordings).toBe(2);
      expect(f.engine.submitted.at(-1)!.targets).toBe(1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toMatch(/render0.*pbr/);
      f.bind({ formats: [image] });
      f.draw();
      expect(f.engine.recordings).toBe(2);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("reports nothing when the state the pass was bound with already differed", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const f = fakes();
      // One effect drawn into a texture's faces, each bound alone (Babylon's environment prefilter): the engine's first
      // bind has the state as it was made, the next ones cleared. Seen without beginning the pass, so nothing was missed.
      const face = { formats: [5], single: true };
      f.engine.getCurrentRenderPassName = () => "main"; // a pass nothing was reported for yet (once a pass)
      for (let i = 0; i < 3; i++) {
        f.bind(face);
        f.draw();
      }
      expect(f.engine.recordings).toBe(2);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps a draw's recording whether or not it is the first of its pass", () => {
    const f = fakes();
    const a = f.engine._currentDrawContext;
    const b = context();
    const target = { formats: [5, 5] };
    f.bind(target);
    f.draw(36); // a begins the pass
    f.bind(target);
    f.engine._currentDrawContext = b;
    f.draw(72); // b does, the frame after
    f.engine._currentDrawContext = a;
    f.draw(36);
    f.bind(target);
    f.draw(36);
    expect(f.engine.recordings).toBe(2);
  });

  it("begins no pass for a draw that has nothing to draw", () => {
    const f = fakes();
    f.state._overrideVertexBuffers = { world0: f.world }; // the buffer a GPU-culled mesh's instances come from
    indirectDraws.set(f.world, { args: () => ({}), offset: () => -1 }); // none of them is visible
    f.bind({ formats: [5] });
    f.draw();
    expect(f.engine.passes).toBe(0);
    expect(f.engine.submitted).toHaveLength(0);
  });

  it("draws indirectly only where the caller asked for it", () => {
    const f = fakes();
    const c = f.engine._currentDrawContext;
    const args = {};
    c.indirectDrawBuffer = args; // as Babylon gives every instanced mesh
    f.draw();
    expect(f.engine.submitted[0]!.indirect).toBe(false);
    expect(c.indirectDrawBuffer).toBe(args); // still Babylon's to release
    const asked = { ...context(), indirectDrawBuffer: {}, _enableIndirectDrawInCompatMode: true };
    f.engine._currentDrawContext = asked;
    f.draw();
    expect(f.engine.submitted[1]!.indirect).toBe(true);
  });
});
