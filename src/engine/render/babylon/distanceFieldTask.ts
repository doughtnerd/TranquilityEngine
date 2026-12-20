/**
 * The global distance field in the frame (ADR 0784 §2, §8, T19): one field per scene, fed from the world each frame
 * and updated by a frame graph task before every camera's passes, centred on the first camera. Runs only on WebGPU,
 * when the tier's `globalIllumination` isn't `off` or a field debug view is shown (`distanceFieldRules.ts`); otherwise
 * it holds nothing (the field and its feed are disposed). Its work is recorded into the engine's upload encoder, which
 * Babylon submits before the frame's render passes, so every pass of the frame reads this frame's field.
 *
 * - `distanceFieldFrame(scene, world, view, readCounters)`: the renderer, once a frame before the frame graph runs: which
 *   world, whether a field view is shown, whether the counters are wanted (the Profiler or Stats is open).
 * - `addDistanceFieldTask(graph, scene, camera)`: the frame graph's registration (one task, first in the graph).
 * - `sceneDistanceField(scene)`: the field for its readers (GI, 0783's shadow rays, the debug views), or null.
 * - `setSceneFieldTerrain(scene, id, matrix, map)`: a terrain's heightmap in the field (the terrain drawing's call), kept
 *   for the scene across fields.
 *
 * Relies on Babylon internals: `_device` (the GPUDevice) and `_uploadEncoder`. Internal: not public API.
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { World } from "../../core/World";
import type { GpuEncoder } from "../gpuKernels/commands";
import type { DistanceField, FieldHeightmap } from "../distanceField";
import { ATLAS_PAGE_SIZE } from "../distanceField/layout";
import { createDistanceField, FIELD_FEATURE, type FieldDevice } from "../distanceField/merge";
import type { FieldRules } from "../gi/giRules";
import { Graphics } from "../Graphics";
import { isFieldDebugView, type DebugView } from "../renderPolicy";
import { DistanceFieldFeed } from "./distanceFieldFeed";
import { distanceFieldRules, worldIndirectLighting } from "./distanceFieldRules";
import { sceneOrigin } from "./sceneRenderSpace";

interface Internals {
  readonly isWebGPU?: boolean;
  _device?: FieldDevice;
  _uploadEncoder: GpuEncoder;
  frameId: number;
}

/** Why the field (and its debug views) can't run on `engine`, as a sentence for the View menu, or null when it can. */
export function distanceFieldUnsupported(engine: AbstractEngine): string | null {
  const e = engine as unknown as Internals;
  if (!e.isWebGPU || !e._device) return "The distance field views need WebGPU.";
  if (!e._device.features?.has(FIELD_FEATURE)) return "The distance field needs a GPU that writes r8unorm storage textures (texture-formats-tier1).";
  return null;
}

/** One scene's field, its feed and what the frame wants of it. */
class SceneField {
  field: DistanceField | null = null;
  feed: DistanceFieldFeed | null = null;
  private rules: FieldRules | null = null;
  private world: World | null = null;
  private readCounters = false;
  private encodedFrame = -1;
  private cut = true;
  private readonly eye = [0, 0, 0];
  private readonly afterSubmit = (done: () => void): void => void this.scene.getEngine().onEndFrameObservable.addOnce(done);
  private readonly frame = { eye: this.eye as ArrayLike<number>, cut: true, originShift: null as ArrayLike<number> | null, readCounters: false, afterSubmit: this.afterSubmit };

  constructor(private readonly scene: Scene) {}

  /** The frame's wants: the rules (null: no field), the world, whether the counters are read. */
  prepare(world: World, rules: FieldRules | null, readCounters: boolean): void {
    if (rules !== this.rules || (this.field?.lost ?? false)) this.rebuild(rules);
    this.world = world;
    this.readCounters = readCounters;
  }

  /** The frame's update, centred on `camera`: once a frame however often the graph runs. */
  encode(camera: Camera | null): void {
    const field = this.field, feed = this.feed, world = this.world;
    if (!field || !feed || !world || !camera) return;
    const e = this.scene.getEngine() as unknown as Internals;
    if (this.encodedFrame === e.frameId) return;
    this.encodedFrame = e.frameId;
    feed.update(world);
    const p = camera.globalPosition;
    this.eye[0] = p.x;
    this.eye[1] = p.y;
    this.eye[2] = p.z;
    this.frame.cut = this.cut;
    this.frame.originShift = feed.takeOriginShift();
    this.frame.readCounters = this.readCounters;
    this.cut = false;
    field.encodeFrame(e._uploadEncoder, this.frame);
  }

  dispose(): void {
    this.rebuild(null);
  }

  private rebuild(rules: FieldRules | null): void {
    this.field?.dispose();
    this.field = null;
    this.feed = null;
    this.rules = rules;
    this.cut = true;
    if (!rules) return;
    const device = (this.scene.getEngine() as unknown as Internals)._device;
    if (!device) return;
    this.field = createDistanceField(device, { fieldSize: rules.fieldSize, atlasPages: Math.max(1, Math.round(rules.atlasBytes / ATLAS_PAGE_SIZE ** 3)), bricksPerFrame: rules.bricksPerFrame, stashBricks: rules.stashBricks, instances: rules.instances, meshFields: rules.meshFields, steps: rules.steps });
    void this.field.compiled.then((errors) => {
      if (errors.length) console.warn(`[myco] distance field: ${errors.join("; ")}`);
    });
    const feed = (this.feed = new DistanceFieldFeed(this.field, rules.meshFields, () => sceneOrigin(this.scene)));
    // The scene's terrains outlive any one field: a new feed starts with them.
    terrainsOf(this.scene)?.forEach((t, id) => feed.setTerrain(id, t.matrix, t.map, t.albedo));
  }
}

const fields = new WeakMap<Scene, SceneField>();

/** A terrain the scene's field holds: where it is and its heights (the same object while they don't change). */
interface FieldTerrain {
  readonly matrix: Float64Array;
  map: FieldHeightmap;
  albedo: readonly number[] | null;
}

/** Each scene's terrains, by id, kept whether or not a field runs. */
const terrains = new WeakMap<Scene, Map<string, FieldTerrain>>();
const terrainsOf = (scene: Scene): Map<string, FieldTerrain> | undefined => terrains.get(scene);

/**
 * A terrain into `scene`'s field under `id` (ADR 0784 §2; the terrain drawing's call, `terrain/terrainDrawing.ts`): its
 * world matrix (column-major at `offset`) and heights, or null for either to take it out. Kept for the scene, so a field
 * made later (the tier turns GI on, a field view opens) or remade starts with it. A call with the same `map` object
 * moves it; a new object (heights or shape changed) replaces its heights. Allocates nothing for a move. `albedo` is
 * its colour for GI's material rows (linear RGB, its layers' mean; null: `giMaterialFeed`'s stand-in).
 */
export function setSceneFieldTerrain(scene: Scene, id: string, matrix: ArrayLike<number> | null, map: FieldHeightmap | null, offset = 0, albedo: readonly number[] | null = null): void {
  let all = terrains.get(scene);
  if (!matrix || !map) {
    if (!all?.delete(id)) return;
    fields.get(scene)?.feed?.setTerrain(id, null, null);
    return;
  }
  if (!all) terrains.set(scene, (all = new Map()));
  let t = all.get(id);
  if (!t) all.set(id, (t = { matrix: new Float64Array(16), map, albedo }));
  for (let i = 0; i < 16; i++) t.matrix[i] = matrix[offset + i]!;
  t.map = map;
  t.albedo = albedo;
  fields.get(scene)?.feed?.setTerrain(id, t.matrix, map, albedo);
}

/**
 * The renderer's call once a frame, before the frame graph runs: the field runs (made, resized or disposed to match)
 * when the tier wants it on WebGPU or `view` is a field debug view; `readCounters` while something shows its counters.
 */
export function distanceFieldFrame(scene: Scene, world: World, view: DebugView, readCounters: boolean): void {
  const engine = scene.getEngine() as unknown as Internals;
  const rules = distanceFieldRules(Graphics.tier, engine.isWebGPU === true && !!engine._device, isFieldDebugView(view), worldIndirectLighting(world));
  let f = fields.get(scene);
  if (!f) {
    if (!rules) return;
    fields.set(scene, (f = new SceneField(scene)));
    scene.onDisposeObservable.addOnce(() => {
      fields.get(scene)?.dispose();
      fields.delete(scene);
    });
  }
  f.prepare(world, rules, readCounters);
}

/** The scene's field for its readers, or null while none runs. */
export function sceneDistanceField(scene: Scene): DistanceField | null {
  return fields.get(scene)?.field ?? null;
}

/** The scene's feed (its counts for the stats), or null. */
export function sceneDistanceFieldFeed(scene: Scene): DistanceFieldFeed | null {
  return fields.get(scene)?.feed ?? null;
}

/** The field's frame graph task: its update, recorded before the frame's passes. */
class FrameGraphDistanceFieldTask extends FrameGraphTask {
  constructor(
    name: string,
    graph: FrameGraph,
    private readonly scene: Scene,
    private readonly camera: Camera,
  ) {
    super(name, graph);
  }

  getClassName(): string {
    return "FrameGraphDistanceFieldTask";
  }

  record(): void {
    const pass = this._frameGraph.addPass(this.name);
    pass.setExecuteFunc(() => fields.get(this.scene)?.encode(this.camera));
    const disabled = this._frameGraph.addPass(this.name + "_disabled", true);
    disabled.setExecuteFunc(() => {});
  }
}

/** Adds the field's task to `graph` (first, so its work precedes every camera's passes), centred on `camera`. */
export function addDistanceFieldTask(graph: FrameGraph, scene: Scene, camera: Camera): void {
  graph.addTask(new FrameGraphDistanceFieldTask("distanceField", graph, scene, camera));
}
