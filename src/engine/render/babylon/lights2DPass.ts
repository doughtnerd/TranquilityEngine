/**
 * A camera's 2D light pass in the frame graph (ADR 0399, 0413, 0415): its shadow and light textures, the task that draws
 * them through the 2D lighting rig before the render pass, and their wrapped textures for the lit layered-quad material
 * (`lights2DMaterial.ts`, through `lights2DTextures` in `sceneDepthRegistry.ts`). Part of the frame graph (ADR 0693).
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { FrameGraphTextureHandle } from "@babylonjs/core/FrameGraph/frameGraphTypes.js";
import { ThinTexture } from "@babylonjs/core/Materials/Textures/thinTexture.js";
import { Viewport } from "@babylonjs/core/Maths/math.viewport.js";
import type { CameraPassPlan } from "../passPlan";
import type { BabylonLights2D } from "./lights2D";

/** @internal A camera's 2D light textures this frame, for the lit layered-quad material (`lights2DMaterial.ts`). */
export interface Lights2DTextures {
  /** The camera's colour target size in pixels. */
  size: [number, number];
  /** Per layer batch, per style slot: the flat light texture, and the directional colour and direction textures (empty without). */
  batches: { flat: ThinTexture[]; dirColor: ThinTexture[]; dirVec: ThinTexture[] }[];
  /** The shadow textures (a channel per shadowed light), for accurate lights in the lit material (ADR 0415). */
  shadows: ThinTexture[];
  /** The light and shadow textures' size in pixels. */
  lightSize: [number, number];
}

/** A camera's 2D light textures (ADR 0399): handles per layer batch and style slot, and their wrapped textures once built. */
export interface ViewLights2D {
  flat: FrameGraphTextureHandle[][];
  dirColor: FrameGraphTextureHandle[][];
  dirVec: FrameGraphTextureHandle[][];
  shadows: FrameGraphTextureHandle[];
  /** The camera's colour target size (what lit fragments' screen positions divide by). */
  size: [number, number];
  /** The light and shadow textures' size. */
  lightSize: [number, number];
  wrapped: Lights2DTextures | null;
}

const FULL_VIEWPORT = new Viewport(0, 0, 1, 1);

/** The frame graph task drawing a camera's 2D shadow and light textures (ADR 0399, 0413) through the rig. */
class FrameGraphLights2DTask extends FrameGraphTask {
  readonly outputTexture: FrameGraphTextureHandle;
  constructor(
    name: string,
    graph: FrameGraph,
    private readonly rig: BabylonLights2D,
    private readonly camera: TargetCamera,
    private readonly lights: ViewLights2D,
    private readonly lightSize: [number, number],
  ) {
    super(name, graph);
    this.outputTexture = this._frameGraph.textureManager.createDanglingHandle();
  }

  getClassName(): string {
    return "FrameGraphLights2DTask";
  }

  record(): void {
    const l = this.lights;
    const first = l.flat[0]?.[0] ?? l.shadows[0];
    if (first !== undefined) this._frameGraph.textureManager.resolveDanglingHandle(this.outputTexture, first);
    const engine = this._frameGraph.engine;
    const zero = { r: 0, g: 0, b: 0, a: 0 };
    const prepare = (context: { _applyRenderTarget(): void; clear(color: typeof zero, backBuffer: boolean, depth: boolean): void }) => {
      context._applyRenderTarget();
      engine.setViewport(FULL_VIEWPORT);
      context.clear(zero, true, false); // `true`: the colour buffer (Babylon calls it the back buffer)
    };
    // What the last pass draws into: Babylon requires the disabled pass to draw into the same (`_checkTask`).
    let last: FrameGraphTextureHandle | FrameGraphTextureHandle[] | undefined;
    l.shadows.forEach((handle, k) => {
      last = handle;
      const pass = this._frameGraph.addRenderPass(`${this.name}_shadow${k}`);
      pass.setRenderTarget(handle);
      pass.setExecuteFunc((context) => {
        prepare(context as unknown as Parameters<typeof prepare>[0]);
        this.rig.drawShadows(k, this.camera.getTransformationMatrix());
      });
    });
    l.flat.forEach((row, b) =>
      row.forEach((flat, s) => {
        const pass = this._frameGraph.addRenderPass(`${this.name}_light${b}_${s}`);
        const directional = l.dirColor[b]?.length ? [flat, l.dirColor[b]![s]!, l.dirVec[b]![s]!] : null;
        last = directional ?? flat;
        pass.setRenderTarget(last);
        if (l.shadows.length) pass.addDependencies(l.shadows);
        pass.setExecuteFunc((context) => {
          prepare(context as unknown as Parameters<typeof prepare>[0]);
          this.rig.drawLights(b, s, this.camera.getTransformationMatrix(), this.lightSize, (effect, name, k) => {
            const h = l.shadows[k];
            if (h === undefined) return false;
            context.bindTextureHandle(effect, name, h);
            return true;
          });
        });
      }),
    );
    const disabled = this._frameGraph.addRenderPass(this.name + "_disabled", true);
    if (last !== undefined) disabled.setRenderTarget(last);
    disabled.setExecuteFunc(() => {});
  }
}

/**
 * Adds camera `index`'s 2D light textures and the task drawing them (before the render pass, which samples them in the
 * lit 2D material) to `graph`, sized from the camera's drawing size `size` and the plan's light scale.
 */
export function addLights2DPass(
  graph: FrameGraph,
  rig: BabylonLights2D,
  o: { index: number; camera: TargetCamera; size: { width: number; height: number }; plan: NonNullable<CameraPassPlan["lights2D"]> },
): ViewLights2D {
  const { index: i, size, plan: l } = o;
  const tm = graph.textureManager;
  const lightSize: [number, number] = [Math.max(1, Math.round(size.width * l.scale)), Math.max(1, Math.round(size.height * l.scale))];
  const make = (name: string, type: number) =>
    tm.createRenderTargetTexture(`${name}${i}`, { size: { width: lightSize[0], height: lightSize[1] }, sizeIsPercentage: false, options: { createMipMaps: false, samples: 1, types: [type], formats: [Constants.TEXTUREFORMAT_RGBA], useSRGBBuffers: [false], labels: [`${name}${i}`] } });
  const lightType = l.lowPrecision ? Constants.TEXTURETYPE_UNSIGNED_BYTE : Constants.TEXTURETYPE_HALF_FLOAT;
  const lights: ViewLights2D = {
    flat: l.batches.map((b, bi) => Array.from({ length: b.styles }, (_, s) => make(`light2d_${bi}_${s}_`, lightType))),
    dirColor: l.batches.map((b, bi) => (b.directional ? Array.from({ length: b.styles }, (_, s) => make(`light2dDirColor_${bi}_${s}_`, lightType)) : [])),
    dirVec: l.batches.map((b, bi) => (b.directional ? Array.from({ length: b.styles }, (_, s) => make(`light2dDirVec_${bi}_${s}_`, lightType)) : [])),
    shadows: Array.from({ length: l.shadowTextures }, (_, k) => make(`shadow2d_${k}_`, Constants.TEXTURETYPE_UNSIGNED_BYTE)),
    size: [size.width, size.height],
    lightSize,
    wrapped: null,
  };
  graph.addTask(new FrameGraphLights2DTask(`lights2d${i}`, graph, rig, o.camera, lights, lightSize));
  return lights;
}

/** The camera's 2D light textures of the built `graph`, wrapped on first call and kept in `l`; null while any is missing. */
export function wrapLights2D(graph: FrameGraph, l: ViewLights2D): Lights2DTextures | null {
  if (!l.wrapped) {
    const wrap = (h: FrameGraphTextureHandle): ThinTexture | null => {
      const internal = graph.textureManager.getTextureFromHandle(h);
      return internal ? new ThinTexture(internal) : null;
    };
    const batches: Lights2DTextures["batches"] = [];
    for (let b = 0; b < l.flat.length; b++) {
      const flat = l.flat[b]!.map(wrap), dirColor = (l.dirColor[b] ?? []).map(wrap), dirVec = (l.dirVec[b] ?? []).map(wrap);
      if ([...flat, ...dirColor, ...dirVec].some((x) => !x)) return null;
      batches.push({ flat: flat as ThinTexture[], dirColor: dirColor as ThinTexture[], dirVec: dirVec as ThinTexture[] });
    }
    const shadows = l.shadows.map(wrap);
    if (shadows.some((x) => !x)) return null;
    l.wrapped = { size: l.size, batches, shadows: shadows as ThinTexture[], lightSize: l.lightSize };
  }
  return l.wrapped;
}
