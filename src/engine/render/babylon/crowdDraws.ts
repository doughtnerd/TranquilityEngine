/**
 * Crowd bins as draws (ADR 0786 §4.5, §4.6; T19): the Babylon side of `render/crowds/`. It draws every running crowd
 * through the port the crowds plugin writes (`crowdFramesOf(world)`, `render/crowds/frames.ts`): it fills the port's
 * render origin and view test, loads each archetype's bakes (`.crowdclips`, `.crowdvat`, `.crowdimpostor`, at the paths
 * the frame names) and model, and each frame uploads the rows (`render/crowds/agents.ts`), culls and bins them on the GPU
 * (`culling.ts`), makes the tier 1–2 palettes (`palette.ts`) and draws each bin with `drawIndexedIndirect`.
 *
 * **Bins.** Per archetype, up to three (the culling's LOD slots map onto them, `crowdBinMap`): **skinned** (tier 1 at LOD0
 * and LOD1, tier 2; the model's skinned meshes, skinned in the vertex stage from the agent's palette), **vertex-animated**
 * (tier 3; the same meshes read from the VAT) and **impostor** (tier 4; a card). A tier without its bake draws in the next
 * nearer bin. Every variant of an archetype draws in its bins (the fill tints by variant).
 *
 * **Carriers.** A bin draws through one carrier mesh per skinned part and material (each the part's index range, its UV
 * and colour buffers, and the material the library gives the part, with the crowd variant, `crowdVertexPull.ts`), each
 * with its own `drawIndexedIndirect` record: the bin's instance count and first instance (written by culling) are copied
 * into it after culling. Carriers are scene meshes not owned by the mesh feature's view lists, so every view lists them;
 * before each draw the draw context is armed (as 0781's carriers): with the carrier's record when the main view's camera
 * draws, else with a record of no instances (the scene view, probes, other cameras: crowds draw in the main view only).
 *
 * **Per frame** (`sync`, in the content phase, with the main view's camera): the port's origin and view test, the rows
 * (moved into this frame's render space), last frame's rows, the fill's table, then into Babylon's upload encoder: the
 * main view's culling (frustum, distance, LOD, and last frame's depth pyramid when the instance culling held one,
 * through `CrowdViewHistory`'s rebased matrix), a culling of every agent within range for the palettes (so an agent seen
 * only in the geometry pass's previous frame, or casting, has one), the palette pass, and the copies. Allocation-free
 * once the layout is made; the layout (buffers, bins, carriers) is made again when crowds start or stop or bakes arrive.
 *
 * **Shadows** (T25, `render/crowds/shadows.ts`): each skinned carrier has a caster twin, drawn only by shadow passes (a
 * shadow-depth effect is bound) with the records of a third culling that bins the agents the crowds mark `CASTS` within
 * range of the camera (no frustum: a caster off screen casts on screen). The twin's material is a clone of the part's
 * with a standalone `ShadowDepthWrapper` over a depth-only material (unlit, no lights, the fill, the part's cut-out:
 * `casterMaterial`), so the shadow-depth effect is the fill's vertex stage and reads nothing of lighting, and it is
 * marked as moving (`markShadowMoves`): 0782's caster feed draws it into placed pages through Babylon (its T26 path),
 * composed each frame, and the cascades draw it with their generators. Its world box is the box around the casting
 * agents (`CrowdCasterBounds`), held in its world matrix over a unit local box (the fill ignores the mesh's world), so
 * the pages dirtied are where the casters stand. The mesh feature lists the twins as casters (`castersInto`).
 *
 * Not built: crowds in other views than the main one, the WebGL2
 * and no-`indirect-first-instance` fallback (§4.5: crowds don't draw there), separate LOD meshes (LOD1 draws LOD0) and the
 * reduced far skeleton (tier 2 skins with the full palette, made every second frame).
 *
 * Relies on Babylon internals (`_device`, `_uploadEncoder`, the draw context's indirect fields and our patch's offset, the
 * buffer manager): re-check on each Babylon upgrade. Not public API (ADR 0010).
 *
 * Reference: Dudash, "Animated Crowd Rendering", GPU Gems 3 ch. 2.
 */
import { StorageBuffer } from "@babylonjs/core/Buffers/storageBuffer.js";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { ShadowDepthWrapper } from "@babylonjs/core/Materials/shadowDepthWrapper.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Frustum } from "@babylonjs/core/Maths/math.frustum.js";
import { Plane } from "@babylonjs/core/Maths/math.plane.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { World } from "../../core/World";
import { decodeCrowdClips } from "../../models/crowd/clipsFile";
import { decodeImpostor } from "../../models/crowd/impostor";
import { decodeVat } from "../../models/crowd/vat";
import { Assets } from "../../scene/Assets";
import { loadMeshes, meshesIfLoaded, type ModelMesh } from "../../scene/models";
import { CrowdAgentTable, crowdBinMap, type CrowdBakes } from "../crowds/agents";
import { CrowdCulling, CULL_PARAMS, type CrowdCullingBuffers } from "../crowds/culling";
import { CROWD_FILL_BINDINGS, CROWD_MODE, CROWD_VERTS } from "../crowds/fill";
import { crowdFramesOf, type CrowdViewTest } from "../crowds/frames";
import { AGENT_VIEW, AGENT_WORDS, BIN, DRAW_ARGS } from "../crowds/layout";
import { CrowdPalettes, PALETTE_PARAMS } from "../crowds/palette";
import { CROWD_LOD, CROWD_NO_BIN } from "../crowds/rules";
import { CrowdCasterBounds } from "../crowds/shadows";
import { CrowdViewHistory } from "../crowds/view";
import { BUFFER, type GpuBuffer, type GpuDevice } from "../gpuKernels/webgpu";
import type { GpuEncoder } from "../gpuKernels/commands";
import { renderSpace, type RenderOriginFrame } from "../renderOrigin";
import { packSkinVertices } from "../skinning/skinKernel";
import { skinnedSourceOf } from "../skinning/skinData";
import { clustersUnsupported } from "./clusterDraws";
import { addCrowdFill, markCrowdCarrier, canDrawCrowds, type CrowdDrawStorage } from "./crowdVertexPull";
import { depthPyramidOf } from "./gpuDraws";
import type { BabylonMaterialLibrary } from "./materialLibrary";
import { meshOf } from "./modelVertices";
import { markShadowMoves } from "./movingShadows";
import { shadowRemappedVariables, shareShadowEffects } from "./graphMaterial";
import type { DrawableId } from "../feature/ids";
import { meshOfDrawable } from "./drawableIds";

/** The most agent rows the draws hold (every running crowd's together). */
export const CROWD_DRAW_CAPACITY = 16_384;
/** An agent's bounds for culling: its capsule's height (the radius is the archetypes' largest). */
const AGENT_HEIGHT = 1.9;
/** Tier 1's LOD1 distance (§4.4), metres. */
const LOD1_DISTANCE = 15;
/** GPUBufferUsage.INDIRECT. */
const INDIRECT = 0x100;
const RECORD_BYTES = DRAW_ARGS.words * 4;

/** The Babylon internals used. */
interface Internals {
  _device?: GpuDevice;
  _uploadEncoder: GpuEncoder;
  _currentDrawContext?: DrawContext;
  /** The effect bound for the draw about to run (a shadow pass's has the shadow generator's defines). */
  _currentEffect?: { defines?: string } | null;
  _bufferManager?: { releaseBuffer(buffer: object): boolean };
}

/** A WebGPU draw context's indirect fields (and our patch's offset). */
interface DrawContext {
  fastBundle?: object;
  indirectDrawBuffer?: object;
  indirectDrawOffset?: number;
  _indirectDrawData?: Uint32Array;
  _enableIndirectDrawInCompatMode: boolean;
}

/** One carrier: its mesh, its record in the draw arguments and its bin. */
interface Carrier {
  readonly mesh: Mesh;
  readonly record: number;
  readonly bin: number;
  readonly verts: StorageBuffer;
  readonly storage: { [name: string]: StorageBuffer | null };
  /** A caster twin (T25): drawn by shadow passes alone, with the casters culling's records. */
  readonly caster: boolean;
}

/** What an archetype draws with, made once its model and bakes are there. */
interface Drawn {
  /** Bins by LOD slot (`CROWD_LOD`), or `CROWD_NO_BIN`. */
  readonly slots: number[];
}

/** A model's state: its bakes (loading, loaded, failed) and the meshes its carriers draw. */
interface ModelState {
  bakes: CrowdBakes | null;
  failed: boolean;
  meshes: readonly ModelMesh[] | null;
}

/** The skinned parts of a model, as the crowd bake merges them (same influences as the first), with their first vertex. */
function skinnedParts(meshes: readonly ModelMesh[]): { mesh: ModelMesh; first: number }[] {
  const out: { mesh: ModelMesh; first: number }[] = [];
  let influences = 0, first = 0;
  for (const m of meshes) {
    const skin = skinnedSourceOf(m).geometry.skin;
    if (!skin || m.hidden) continue;
    if (!influences) influences = skin.influences;
    if (skin.influences !== influences) continue;
    out.push({ mesh: m, first });
    first += m.data.positions.length / 3;
  }
  return out;
}

/** @internal One scene's crowd draws (see the module comment). */
export class CrowdDraws {
  private readonly table = new CrowdAgentTable(CROWD_DRAW_CAPACITY);
  private readonly models = new Map<string, ModelState>();
  /** Models still waiting for their meshes and bakes (walked by index each frame: no iterator). */
  private readonly waiting: { model: string; state: ModelState }[] = [];
  private readonly modelList: string[] = [];
  private readonly drawn = new Map<number, Drawn>();
  private readonly carriers: Carrier[] = [];
  private readonly carrierOf = new Map<AbstractMesh, Carrier>();
  private layoutVersion = -1;
  private gpu: Gpu | null = null;
  private compiled = false;
  private failed = false;
  private frame = 0;
  private camera: Camera | null = null;
  /** The pyramid the main view's culling tests against this frame, or null. */
  private pyramid: GpuBuffer | null = null;
  private readonly history = new CrowdViewHistory();
  private readonly vp = new Matrix();
  private readonly planes = Frustum.GetPlanes(Matrix.Identity());
  private readonly planeWords = new Float32Array(24);
  private readonly eye: [number, number, number] = [0, 0, 0];
  private readonly origin = new Float64Array(3);
  private readonly cullView = { clip: new Float32Array(16) as ArrayLike<number>, pyramidClip: null as ArrayLike<number> | null, planes: this.planeWords as ArrayLike<number>, eye: this.eye, near: 0.1 };
  private readonly rangeView = { clip: new Float32Array(16), pyramidClip: null, planes: new Float32Array(0), eye: this.eye, near: 0.1 };
  /** The casters culling's view (T25): every agent marked to cast, binned by its distance to the camera. */
  private readonly casterView = { clip: new Float32Array(16), pyramidClip: null, planes: new Float32Array(0), eye: this.eye, near: 0.1, casters: true };
  private readonly casterBounds = new CrowdCasterBounds();
  /** The caster twins' materials by the part's material, for this layout. */
  private readonly casterMaterials = new Map<Material, Material>();
  private readonly counts = { agents: 0, bins: 0, variants: 1, lod1: LOD1_DISTANCE, maxDistance: 0, radius: 0.3, height: AGENT_HEIGHT };
  /** The main view's test, which the crowds read to keep spawns out of sight (§4.3). */
  private readonly viewTest: CrowdViewTest;
  private disposed = false;

  /** The crowd draws of `scene`, or null where the engine can't (WebGL2, the null engine, no compute or `indirect-first-instance`). */
  static create(scene: Scene, materials: Pick<BabylonMaterialLibrary, "slotMaterials">): CrowdDraws | null {
    if (clustersUnsupported(scene.getEngine()) !== null) return null;
    return new CrowdDraws(scene, materials);
  }

  private constructor(
    private readonly scene: Scene,
    private readonly materials: Pick<BabylonMaterialLibrary, "slotMaterials">,
  ) {
    const planes = this.planes, origin = this.origin;
    this.viewTest = {
      inView(x: number, y: number, z: number): boolean {
        const px = x - origin[0]!, py = y - origin[1]!, pz = z - origin[2]!;
        for (let i = 0; i < planes.length; i++) {
          const p = planes[i]!;
          if (p.normal.x * px + p.normal.y * py + p.normal.z * pz + p.d < 0) return false;
        }
        return true;
      },
    };
  }

  /** Whether drawable `d` is one of its carriers (`ViewDrawing.owns`, ADR 0827 A2). */
  owns(d: DrawableId): boolean {
    const mesh = meshOfDrawable(d);
    return mesh !== null && this.carrierOf.has(mesh);
  }

  /** Append its carriers to a view's list when `camera` draws that view and is the main view's (the only one crowds draw in). */
  carriersInto(camera: Camera | null, out: { push(mesh: AbstractMesh): unknown }): void {
    if (camera === null || camera !== this.camera) return;
    const carriers = this.carriers;
    for (let i = 0; i < carriers.length; i++) if (!carriers[i]!.caster) out.push(carriers[i]!.mesh);
  }

  /** Append its caster twins (T25) to the frame's shadow casters, while some agent casts. */
  castersInto(out: { push(mesh: AbstractMesh): unknown }): void {
    if (!this.casterBounds.casters || !this.compiled || this.failed) return;
    const carriers = this.carriers;
    for (let i = 0; i < carriers.length; i++) if (carriers[i]!.caster) out.push(carriers[i]!.mesh);
  }

  /** Agents drawn into the main view's bins last frame: the rows uploaded (the GPU's counts aren't read back). */
  get rows(): number {
    return this.table.count;
  }

  /** Carriers made (one per bin, skinned part and material). */
  get carrierCount(): number {
    return this.carriers.length;
  }

  /**
   * This frame, from `world`'s crowds, seen by `camera` (the main view's; null: none, nothing draws). Fills the port's
   * origin and view test, uploads the rows and records culling, palettes and the draws' arguments.
   */
  sync(world: World, camera: Camera | null): void {
    if (this.disposed) return;
    const frames = crowdFramesOf(world);
    const space = renderSpace(world).frame;
    this.origin[0] = frames.origin[0] = space.x;
    this.origin[1] = frames.origin[1] = space.y;
    this.origin[2] = frames.origin[2] = space.z;
    this.camera = camera;
    frames.view = camera ? this.viewTest : null;
    if (camera) this.viewOf(camera, space);
    const table = this.table;
    if (table.syncFrames(frames)) this.follow();
    this.loadModels();
    if (table.layoutVersion !== this.layoutVersion) this.relayout();
    const gpu = this.gpu;
    const count = table.write(frames, this.origin);
    if (!gpu || !this.compiled || this.failed || !camera) return;
    const queue = gpu.device.queue;
    const W = AGENT_WORDS.WORDS * 4;
    if (count) queue.writeBuffer(gpu.agents.buffer, 0, table.rowsU32, 0, count * W / 4);
    if (table.previousCount) queue.writeBuffer(gpu.previous.buffer, 0, table.previousU32, 0, table.previousCount * W / 4);
    const t = table.frameTable(this.eye, this.frame, gpu.capacity);
    queue.writeBuffer(gpu.table.buffer, 0, t, 0, 8);
    const c = this.counts;
    c.agents = count;
    c.bins = gpu.bins;
    c.variants = gpu.variants;
    c.maxDistance = 0;
    const cull = gpu.cullFor(this.cullView.pyramidClip ? this.pyramid : null);
    if (cull !== gpu.cull) this.cullView.pyramidClip = null;
    cull.prepare(this.cullView, c);
    gpu.range.prepare(this.rangeView, c);
    gpu.casters.prepare(this.casterView, c);
    if (this.casterBounds.update(table.rowsF32, table.rowsU32, count, c)) this.placeCasters();
    gpu.palettesPass.prepare(count, this.frame);
    const encoder = (this.scene.getEngine() as unknown as Internals)._uploadEncoder;
    cull.encode(encoder);
    gpu.range.encode(encoder);
    gpu.casters.encode(encoder);
    gpu.palettesPass.encode(encoder);
    // By index, here and on every per-frame walk: V8's mid tier (Maglev) keeps a `for…of`'s array iterator and its
    // results as heap objects, and a frame can run in that tier for thousands of calls after a deoptimisation.
    const carriers = this.carriers;
    for (let i = 0; i < carriers.length; i++) {
      const carrier = carriers[i]!;
      const from = carrier.bin * RECORD_BYTES, to = carrier.record * RECORD_BYTES;
      const args = carrier.caster ? gpu.casterArgs : gpu.args;
      encoder.copyBufferToBuffer(args, from + 4, gpu.drawArgs, to + 4, 4);
      encoder.copyBufferToBuffer(args, from + 16, gpu.drawArgs, to + 16, 4);
    }
    this.frame++;
  }

  dispose(): void {
    this.disposed = true;
    this.dropCarriers();
    this.gpu?.dispose();
    this.gpu = null;
  }

  // --- the view ---------------------------------------------------------------------------------------------------------

  /** The main view's matrices, planes and eye (render space), and the pyramid it tests against. */
  private viewOf(camera: Camera, frame: RenderOriginFrame): void {
    const vp = this.vp;
    camera.getViewMatrix().multiplyToRef(camera.getProjectionMatrix(), vp);
    const clip = this.cullView.clip as Float32Array;
    clip.set(vp.m as unknown as ArrayLike<number>);
    Frustum.GetPlanesToRef(vp, this.planes);
    const w = this.planeWords;
    for (let i = 0; i < 6; i++) {
      const p = this.planes[i]!;
      w[i * 4] = p.normal.x;
      w[i * 4 + 1] = p.normal.y;
      w[i * 4 + 2] = p.normal.z;
      w[i * 4 + 3] = p.d;
    }
    const at = camera.globalPosition;
    this.eye[0] = at.x;
    this.eye[1] = at.y;
    this.eye[2] = at.z;
    this.cullView.near = camera.minZ;
    this.rangeView.near = camera.minZ;
    this.casterView.near = camera.minZ;
    // Last frame's depth, when the instance culling held this camera's (ADR 0740), moved with a rebase.
    const shared = depthPyramidOf(camera);
    const held = shared?.pyramidView(camera, "held") ?? null;
    const usable = !!shared && !!held && held.projection === "perspective";
    this.cullView.pyramidClip = this.history.held(usable ? held!.viewProjection : null, frame);
    this.pyramid = usable ? shared!.pyramid : null;
  }

  // --- models and bakes -------------------------------------------------------------------------------------------------

  /** The crowds changed: start loading every model they draw. */
  private follow(): void {
    for (const model of this.table.models(this.modelList)) {
      if (this.models.has(model)) continue;
      const state: ModelState = { bakes: null, failed: false, meshes: null };
      this.models.set(model, state);
      this.waiting.push({ model, state });
      const a = this.table.archetypes.find((e) => e.source.model === model)!.source;
      void loadMeshes(model).catch(() => undefined);
      // `Assets.bytes` throws for a file that isn't there: as a rejection, through a promise.
      const bytes = (path: string) => Promise.resolve(path).then((p) => Assets.bytes(p));
      const optional = (path: string) => bytes(path).then((b) => b, () => null);
      void Promise.all([bytes(a.palettes), optional(a.vat), optional(a.impostor)]).then(
        ([clips, vat, impostor]) => {
          const decoded = decodeCrowdClips(clips);
          if (!decoded) throw new Error(`${a.palettes} isn't a crowd clips file of this version`);
          state.bakes = { clips: decoded, vat: vat ? decodeVat(vat) : null, impostor: impostor ? decodeImpostor(impostor) : null };
        },
        (e: unknown) => {
          state.failed = true;
          console.warn(`[myco] crowds: ${model} has no baked clips (${(e as Error).message ?? e}); run Bake crowd on its crowd set.`);
        },
      );
    }
  }

  /** Models whose meshes and bakes arrived since the last frame join the table (a new layout). */
  private loadModels(): void {
    const waiting = this.waiting;
    for (let i = waiting.length - 1; i >= 0; i--) {
      const { model, state } = waiting[i]!;
      if (state.failed) {
        waiting.splice(i, 1);
        continue;
      }
      if (!state.bakes) continue;
      const meshes = meshesIfLoaded(model);
      if (!meshes || meshes.length === 0) continue;
      state.meshes = meshes;
      waiting.splice(i, 1);
      this.table.setBakes(model, state.bakes);
    }
  }

  // --- the layout -------------------------------------------------------------------------------------------------------

  /** Buffers, bins and carriers for the table's archetypes and bakes. */
  private relayout(): void {
    const table = this.table;
    this.layoutVersion = table.layoutVersion;
    this.dropCarriers();
    this.gpu?.dispose();
    this.gpu = null;
    this.compiled = false;
    const engine = this.scene.getEngine() as unknown as Internals;
    const device = engine._device!;
    const archetypes = table.archetypes;
    let variants = 1, radius = 0.3;
    for (const e of archetypes) {
      variants = Math.max(variants, e.source.variants);
      radius = Math.max(radius, e.source.radius);
    }
    this.counts.radius = radius;
    // Bins per archetype, and their carriers' meshes.
    const slots = new Array<number>(Math.max(1, archetypes.length) * CROWD_LOD.SLOTS).fill(CROWD_NO_BIN);
    const plans: { bin: number; mode: number; part: ModelMesh | null; first: number; archetype: number }[] = [];
    let bins = 0;
    this.drawn.clear();
    archetypes.forEach((e, ai) => {
      const state = this.models.get(e.source.model);
      if (!e.bakes || !state?.meshes) return;
      const parts = skinnedParts(state.meshes);
      if (!parts.length) return;
      const own: number[] = new Array<number>(CROWD_LOD.SLOTS).fill(CROWD_NO_BIN);
      const skinned = bins++;
      for (const p of parts) plans.push({ bin: skinned, mode: CROWD_MODE.SKINNED, part: p.mesh, first: p.first, archetype: ai });
      own[CROWD_LOD.SKINNED_LOD0] = own[CROWD_LOD.SKINNED_LOD1] = own[CROWD_LOD.SKINNED_FAR] = skinned;
      const total = parts.reduce((n, p) => n + p.mesh.data.positions.length / 3, 0);
      let far = skinned;
      if (e.bakes.vat && e.bakes.vat.vertices === total) {
        far = bins++;
        for (const p of parts) plans.push({ bin: far, mode: CROWD_MODE.VAT, part: p.mesh, first: p.first, archetype: ai });
      }
      own[CROWD_LOD.VERTEX_ANIMATED] = far;
      own[CROWD_LOD.IMPOSTOR] = far;
      if (e.bakes.impostor) {
        own[CROWD_LOD.IMPOSTOR] = bins++;
        plans.push({ bin: own[CROWD_LOD.IMPOSTOR], mode: CROWD_MODE.IMPOSTOR, part: null, first: 0, archetype: ai });
      }
      for (let s = 0; s < CROWD_LOD.SLOTS; s++) slots[ai * CROWD_LOD.SLOTS + s] = own[s]!;
      this.drawn.set(ai, { slots: own });
    });
    if (!bins) return;
    const capacity = CROWD_DRAW_CAPACITY;
    const gpu = new Gpu(this.scene, device, { capacity, stride: table.stride, bins, variants, archetypes: Math.max(1, archetypes.length), clipBytes: table.clipWords.byteLength, bakedBytes: table.baked.byteLength, tableBytes: table.table.byteLength });
    this.gpu = gpu;
    const q = device.queue;
    q.writeBuffer(gpu.binMap, 0, crowdBinMap(archetypes.length, variants, slots));
    const binWords = new Uint32Array(bins * BIN.words);
    for (let b = 0; b < bins; b++) binWords[b * BIN.words + 7] = b; // `args`: the bin's own record
    q.writeBuffer(gpu.binRecords, 0, binWords);
    q.writeBuffer(gpu.clips, 0, table.clipWords);
    q.writeBuffer(gpu.baked, 0, table.baked);
    q.writeBuffer(gpu.table.buffer, 0, table.table);
    // Carriers, one per part and material of each bin, each with its record.
    const records: number[] = [];
    for (const plan of plans) this.addCarriers(gpu, plan, records);
    gpu.setRecords(Uint32Array.from(records));
    void gpu.ready.then((errors) => {
      if (this.gpu !== gpu || this.disposed) return;
      if (errors.length) {
        this.failed = true;
        console.warn(`[myco] crowd culling: its shaders didn't compile, so crowds don't draw:\n${errors.join("\n")}`);
      } else this.compiled = true;
    });
  }

  /** The carriers of one bin's part (one per material), their vertices, and their records' static words into `records`. */
  private addCarriers(gpu: Gpu, plan: { bin: number; mode: number; part: ModelMesh | null; first: number; archetype: number }, records: number[]): void {
    const entry = this.table.archetypes[plan.archetype]!;
    const bakes = entry.bakes!;
    const engine = this.scene.getEngine();
    let verts: Float32Array;
    let mesh: Mesh;
    const groups: { start: number; count: number; material: Material }[] = [];
    if (plan.mode === CROWD_MODE.IMPOSTOR) {
      const imp = bakes.impostor!;
      verts = new Float32Array(CROWD_VERTS.DATA * 4);
      verts.set([CROWD_MODE.IMPOSTOR, 0, 4, 0], CROWD_VERTS.MODE * 4);
      verts.set([imp.halfWidth, imp.bottom, imp.top, 0], CROWD_VERTS.FAR * 4);
      verts.set([imp.columns, imp.rows, imp.directions, imp.frames], CROWD_VERTS.ATLAS * 4);
      mesh = new Mesh(`crowd:${entry.source.model}:impostor`, this.scene);
      const data = new VertexData();
      data.positions = new Float32Array(12);
      data.normals = new Float32Array(12);
      data.uvs = new Float32Array(8);
      data.indices = [0, 1, 2, 2, 1, 3];
      data.applyToMesh(mesh);
      groups.push({ start: 0, count: 6, material: this.impostorMaterial(entry.source.model, bakes) });
    } else {
      const part = plan.part!;
      const geometry = skinnedSourceOf(part).geometry;
      if (plan.mode === CROWD_MODE.SKINNED) {
        const rows = packSkinVertices(geometry);
        verts = new Float32Array(CROWD_VERTS.DATA * 4 + rows.length);
        verts.set([CROWD_MODE.SKINNED, geometry.skin!.influences, part.data.positions.length / 3, 0], 0);
        verts.set(rows, CROWD_VERTS.DATA * 4);
      } else {
        const vat = bakes.vat!;
        const texels = vat.positions.length / 4;
        verts = new Float32Array(CROWD_VERTS.DATA * 4 + texels * 8);
        verts.set([CROWD_MODE.VAT, 0, part.data.positions.length / 3, 0], 0);
        verts.set([vat.width, vat.rowsPerFrame, plan.first, texels], CROWD_VERTS.FAR * 4);
        verts.set(vat.positions, CROWD_VERTS.DATA * 4);
        verts.set(vat.normals, CROWD_VERTS.DATA * 4 + texels * 4);
      }
      mesh = meshOf(this.scene, `crowd:${entry.source.model}:${part.name}:${plan.mode}`, part);
      const pick = this.materials.slotMaterials({ mesh: entry.source.model, material: "" }, [part]);
      const m = pick(part);
      const parts = part.data.groups.length ? part.data.groups : [{ start: 0, count: part.data.indices.length, materialIndex: 0 }];
      for (const g of parts) {
        const material = m instanceof MultiMaterial ? (m.subMaterials[g.materialIndex] ?? m.subMaterials[0]!) : m;
        if (canDrawCrowds(material)) groups.push({ start: g.start, count: g.count, material });
      }
    }
    const vertsBuffer = new StorageBuffer(engine as never, Math.max(16, verts.byteLength), Constants.BUFFER_CREATIONFLAG_READWRITE, "crowd vertices");
    vertsBuffer.update(verts);
    groups.forEach((g, i) => {
      const carrier = i === 0 ? mesh : (mesh.clone(`${mesh.name}:${i}`) as Mesh);
      const vertices = carrier.getTotalVertices();
      carrier.subMeshes = [];
      new SubMesh(0, 0, vertices, g.start, g.count, carrier, undefined, false);
      carrier.material = g.material;
      carrier.isPickable = false;
      const far = 1e30;
      carrier.setBoundingInfo(new BoundingInfo(new Vector3(-far, -far, -far), new Vector3(far, far, far)));
      carrier.doNotSyncBoundingInfo = true;
      carrier.alwaysSelectAsActiveMesh = true;
      carrier.freezeWorldMatrix(Matrix.Identity());
      carrier.useVertexColors = plan.mode !== CROWD_MODE.IMPOSTOR && !!plan.part?.data.colors;
      carrier.receiveShadows = true;
      carrier.registerInstancedBuffer("mycoCrowd", 1);
      carrier.instancedBuffers["mycoCrowd"] = 0;
      const storage: { [name: string]: StorageBuffer | null } = {};
      const record = records.length / DRAW_ARGS.words;
      const c: Carrier = { mesh: carrier, record, bin: plan.bin, verts: vertsBuffer, storage, caster: false };
      gpu.bindInto(storage, vertsBuffer, false);
      markCrowdCarrier(carrier, { normals: true, buffers: storage as CrowdDrawStorage });
      carrier.onBeforeDrawObservable.add(() => this.arm(c));
      records.push(g.count, 0, g.start, 0, 0);
      this.carriers.push(c);
      this.carrierOf.set(carrier, c);
      if (plan.mode === CROWD_MODE.SKINNED) this.addCaster(gpu, carrier, g, plan.bin, vertsBuffer, records);
    });
  }

  /** `carrier`'s caster twin (T25, see the module comment): same vertices and range, the casters' visible list. */
  private addCaster(gpu: Gpu, carrier: Mesh, g: { start: number; count: number; material: Material }, bin: number, verts: StorageBuffer, records: number[]): void {
    const twin = carrier.clone(`${carrier.name}:caster`) as Mesh;
    const vertices = twin.getTotalVertices();
    twin.subMeshes = [];
    new SubMesh(0, 0, vertices, g.start, g.count, twin, undefined, false);
    twin.material = this.casterMaterial(g.material);
    twin.isPickable = false;
    twin.receiveShadows = false;
    twin.alwaysSelectAsActiveMesh = false;
    // A unit box, placed over the casting agents by its world matrix (`placeCasters`).
    twin.setBoundingInfo(new BoundingInfo(new Vector3(0, 0, 0), new Vector3(1, 1, 1)));
    twin.doNotSyncBoundingInfo = false;
    twin.unfreezeWorldMatrix();
    twin.registerInstancedBuffer("mycoCrowd", 1);
    twin.instancedBuffers["mycoCrowd"] = 0;
    const storage: { [name: string]: StorageBuffer | null } = {};
    const c: Carrier = { mesh: twin, record: records.length / DRAW_ARGS.words, bin, verts, storage, caster: true };
    gpu.bindInto(storage, verts, true);
    markCrowdCarrier(twin, { normals: true, buffers: storage as CrowdDrawStorage });
    twin.onBeforeDrawObservable.add(() => this.arm(c));
    records.push(g.count, 0, g.start, 0, 0);
    this.carriers.push(c);
    this.carrierOf.set(twin, c);
    this.placeCasters();
  }

  /**
   * A part material's caster clone, moving, whose shadow depth is drawn by a depth-only material of its own (as the graph
   * and terrain wrappers do, and as Unreal draws a shadow depth pass with a depth-only shader): standalone over an unlit,
   * unlit-by-lights PBR material with the fill and the part's alpha cut-out. Built over the part's own lit shader, the
   * depth effect declared the lights' blocks, the environment's maps and the decal buffer, which the shadow pass's bind
   * of the twin didn't set on WebGPU (every frame threw); the depth-only shader reads none of them.
   */
  private casterMaterial(material: Material): Material {
    let m = this.casterMaterials.get(material);
    if (m) return m;
    m = material.clone(`${material.name}:crowd caster`)!;
    const depth = new PBRMaterial(`${material.name}:crowd caster depth`, this.scene);
    depth.doNotSerialize = true;
    depth.unlit = true;
    depth.disableLighting = true;
    depth.environmentBRDFTexture = null;
    if (material instanceof PBRMaterial) {
      // The shadow keeps the part's cut-out edge.
      depth.albedoTexture = material.albedoTexture;
      depth.opacityTexture = material.opacityTexture;
      depth.useAlphaFromAlbedoTexture = material.useAlphaFromAlbedoTexture;
      depth.transparencyMode = material.transparencyMode;
      depth.alphaCutOff = material.alphaCutOff;
      depth.backFaceCulling = material.backFaceCulling;
    }
    addCrowdFill(depth);
    // Babylon's injected normal bias reads `vNormalW`; in WGSL the world normal is the varying `vertexOutputs.vNormalW`,
    // so the name is remapped (as the graph, terrain and detail wrappers do), else the caster's shader doesn't compile
    // wherever a cascade has a normal bias (every Light: `shadowNormalBias` is 0.02 m by default).
    const wrapper = new ShadowDepthWrapper(depth, this.scene, { standalone: true, remappedVariables: shadowRemappedVariables(this.scene) });
    shareShadowEffects(wrapper);
    m.shadowDepthWrapper = wrapper;
    markShadowMoves(m);
    this.casterMaterials.set(material, m);
    return m;
  }

  /** The caster twins' world boxes: the casting agents' (`CrowdCasterBounds`), or a point while none casts. */
  private placeCasters(): void {
    const b = this.casterBounds.box;
    const empty = !(b[0]! <= b[3]!);
    const carriers = this.carriers;
    for (let i = 0; i < carriers.length; i++) {
      const c = carriers[i]!;
      if (!c.caster) continue;
      const m = c.mesh;
      if (empty) {
        m.position.set(0, 0, 0);
        m.scaling.set(1e-3, 1e-3, 1e-3);
      } else {
        m.position.set(b[0]!, b[1]!, b[2]!);
        m.scaling.set(Math.max(b[3]! - b[0]!, 1e-3), Math.max(b[4]! - b[1]!, 1e-3), Math.max(b[5]! - b[2]!, 1e-3));
      }
      m.computeWorldMatrix(true);
    }
  }

  /** An archetype's impostor card material: the colour atlas, cut out at half coverage. */
  private impostorMaterial(model: string, bakes: CrowdBakes): Material {
    const imp = bakes.impostor!;
    const m = new PBRMaterial(`crowd:${model}:impostor`, this.scene);
    const texture = RawTexture.CreateRGBATexture(imp.color, imp.width, imp.height, this.scene, false, false);
    m.albedoTexture = texture;
    m.useAlphaFromAlbedoTexture = true;
    m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
    m.alphaCutOff = 0.5;
    m.metallic = 0;
    m.roughness = 1;
    m.backFaceCulling = false;
    return m;
  }

  /** Arm the draw about to run for `c`: its record when the main view's camera draws, else no instance. */
  private arm(c: Carrier): void {
    const e = this.scene.getEngine() as unknown as Internals;
    const context = e._currentDrawContext;
    const gpu = this.gpu;
    if (!context || !gpu) return;
    // A shadow pass binds a shadow generator's effect (its defines always name `SM_USEDISTANCE`): only casters draw there,
    // and casters draw nowhere else.
    const shadow = e._currentEffect?.defines?.includes("SM_USEDISTANCE") ?? false;
    const live = this.compiled && !this.failed && this.camera !== null && shadow === c.caster && (c.caster || this.scene.activeCamera === this.camera);
    const args = (live ? gpu.drawArgs : gpu.none) as object;
    const offset = live ? c.record * RECORD_BYTES : 0;
    const own = context.indirectDrawBuffer;
    if (own !== args) {
      if (own && own !== gpu.drawArgs && own !== gpu.none) e._bufferManager?.releaseBuffer(own);
      context.indirectDrawBuffer = args;
      context.fastBundle = undefined;
    }
    if (context.indirectDrawOffset !== offset) {
      context.indirectDrawOffset = offset;
      context.fastBundle = undefined;
    }
    context._indirectDrawData = undefined;
    context._enableIndirectDrawInCompatMode = true;
  }

  private dropCarriers(): void {
    const verts = new Set<StorageBuffer>();
    for (const c of this.carriers) {
      verts.add(c.verts);
      c.mesh.dispose(false, false);
    }
    for (const v of verts) v.dispose();
    this.carriers.length = 0;
    this.carrierOf.clear();
    for (const m of this.casterMaterials.values()) {
      const wrapper = m.shadowDepthWrapper;
      m.shadowDepthWrapper = null;
      wrapper?.dispose();
      wrapper?.baseMaterial.dispose(false, false);
      m.dispose(false, false);
    }
    this.casterMaterials.clear();
  }
}

/** Babylon's buffer manager must leave these alone when a draw context lets go of them. */
const keptBuffers = new WeakSet<object>();
const guardedManagers = new WeakSet<object>();

function keep(engine: Internals, buffer: object): void {
  keptBuffers.add(buffer);
  const manager = engine._bufferManager;
  if (!manager || guardedManagers.has(manager)) return;
  guardedManagers.add(manager);
  const release = manager.releaseBuffer;
  manager.releaseBuffer = function (b: object) {
    return keptBuffers.has(b) ? false : release.call(this, b);
  };
}

/** A Babylon storage buffer and the GPU buffer under it (what the kernels bind). */
class Shared {
  readonly storage: StorageBuffer;
  readonly buffer: GpuBuffer;
  constructor(scene: Scene, bytes: number, label: string) {
    this.storage = new StorageBuffer(scene.getEngine() as never, Math.max(16, bytes), Constants.BUFFER_CREATIONFLAG_READWRITE, label);
    this.buffer = this.storage.getBuffer().underlyingResource as GpuBuffer;
  }
}

/** The device side of one layout: buffers, the two cullings and the palette pass. */
class Gpu {
  readonly agents: Shared;
  readonly previous: Shared;
  readonly visible: Shared;
  readonly palettes: Shared;
  readonly table: Shared;
  readonly binMap: GpuBuffer;
  readonly binRecords: GpuBuffer;
  readonly args: GpuBuffer;
  drawArgs: GpuBuffer;
  readonly none: GpuBuffer;
  readonly clips: GpuBuffer;
  readonly baked: GpuBuffer;
  readonly cull: CrowdCulling;
  readonly range: CrowdCulling;
  /** T25: the agents marked to cast, binned with the same bin map into their own arguments and visible list. */
  readonly casters: CrowdCulling;
  readonly casterArgs: GpuBuffer;
  readonly casterVisible: Shared;
  readonly palettesPass: CrowdPalettes;
  readonly capacity: number;
  readonly bins: number;
  readonly variants: number;
  private readonly own: GpuBuffer[] = [];
  private readonly emptyPyramid: GpuBuffer;
  private readonly cullBuffers: CrowdCullingBuffers;
  /** The main view's culling against each pyramid it was given, and whether its kernels compiled. */
  private readonly withPyramid = new Map<GpuBuffer, { culling: CrowdCulling; compiled: boolean }>();

  constructor(
    private readonly scene: Scene,
    readonly device: GpuDevice,
    sizes: { capacity: number; stride: number; bins: number; variants: number; archetypes: number; clipBytes: number; bakedBytes: number; tableBytes: number },
  ) {
    const { capacity, stride, bins, variants, archetypes } = sizes;
    this.capacity = capacity;
    this.bins = bins;
    this.variants = variants;
    const make = (size: number, label: string, usage = BUFFER.STORAGE | BUFFER.COPY_DST | BUFFER.COPY_SRC) => {
      const b = device.createBuffer({ size: Math.max(16, Math.ceil(size / 4) * 4), usage, label });
      this.own.push(b);
      return b;
    };
    const rowBytes = AGENT_WORDS.WORDS * 4;
    this.agents = new Shared(scene, capacity * rowBytes, "crowd agents");
    this.previous = new Shared(scene, capacity * rowBytes, "crowd previous agents");
    this.visible = new Shared(scene, capacity * 4, "crowd visible");
    this.palettes = new Shared(scene, 2 * capacity * stride * 48, "crowd palettes");
    this.table = new Shared(scene, sizes.tableBytes, "crowd table");
    this.binMap = make(archetypes * CROWD_LOD.SLOTS * variants * 4, "crowd bin map");
    this.binRecords = make(bins * BIN.words * 4, "crowd bins");
    this.args = make(bins * RECORD_BYTES, "crowd bin arguments");
    this.drawArgs = make(RECORD_BYTES, "crowd draw arguments", INDIRECT | BUFFER.STORAGE | BUFFER.COPY_DST);
    this.none = make(RECORD_BYTES, "crowd no draw", INDIRECT | BUFFER.COPY_DST);
    this.clips = make(sizes.clipBytes, "crowd clips");
    this.baked = make(sizes.bakedBytes, "crowd baked palettes");
    this.emptyPyramid = make(16, "crowd no pyramid");
    const engine = scene.getEngine() as unknown as Internals;
    keep(engine, this.none as object);
    this.cullBuffers = {
      params: make(CULL_PARAMS.words * 4, "crowd cull params", BUFFER.UNIFORM | BUFFER.COPY_DST),
      agents: this.agents.buffer,
      binMap: this.binMap,
      bins: this.binRecords,
      args: this.args,
      visible: this.visible.buffer,
      views: make(capacity * AGENT_VIEW.words * 4, "crowd agent views"),
      agentBin: make(capacity * 4, "crowd agent bins"),
      pyramid: this.emptyPyramid,
    };
    this.cull = new CrowdCulling(device, this.cullBuffers);
    // Every agent within range, for the palettes: its own bins, arguments and lists, the same agents and bin map.
    const rangeBins = make(bins * BIN.words * 4, "crowd range bins");
    const rangeAgentBin = make(capacity * 4, "crowd range agent bins");
    this.range = new CrowdCulling(device, {
      params: make(CULL_PARAMS.words * 4, "crowd range params", BUFFER.UNIFORM | BUFFER.COPY_DST),
      agents: this.agents.buffer,
      binMap: this.binMap,
      bins: rangeBins,
      args: make(bins * RECORD_BYTES, "crowd range arguments"),
      visible: make(capacity * 4, "crowd range visible"),
      views: make(capacity * AGENT_VIEW.words * 4, "crowd range views"),
      agentBin: rangeAgentBin,
      pyramid: this.emptyPyramid,
    });
    const binWords = new Uint32Array(bins * BIN.words);
    for (let b = 0; b < bins; b++) binWords[b * BIN.words + 7] = b;
    device.queue.writeBuffer(rangeBins, 0, binWords);
    const casterBins = make(bins * BIN.words * 4, "crowd caster bins");
    device.queue.writeBuffer(casterBins, 0, binWords);
    this.casterArgs = make(bins * RECORD_BYTES, "crowd caster arguments");
    this.casterVisible = new Shared(scene, capacity * 4, "crowd caster visible");
    this.casters = new CrowdCulling(device, {
      params: make(CULL_PARAMS.words * 4, "crowd caster params", BUFFER.UNIFORM | BUFFER.COPY_DST),
      agents: this.agents.buffer,
      binMap: this.binMap,
      bins: casterBins,
      args: this.casterArgs,
      visible: this.casterVisible.buffer,
      views: make(capacity * AGENT_VIEW.words * 4, "crowd caster views"),
      agentBin: make(capacity * 4, "crowd caster agent bins"),
      pyramid: this.emptyPyramid,
    });
    const rowAgents = make(capacity * 4, "crowd palette rows");
    device.queue.writeBuffer(rowAgents, 0, Uint32Array.from({ length: capacity }, (_, i) => i));
    this.palettesPass = new CrowdPalettes(device, { params: make(PALETTE_PARAMS.words * 4, "crowd palette params", BUFFER.UNIFORM | BUFFER.COPY_DST), agents: this.agents.buffer, rowAgents, clips: this.clips, baked: this.baked, agentBin: rangeAgentBin, palettes: this.palettes.buffer }, capacity, stride);
  }

  get ready(): Promise<string[]> {
    return Promise.all([this.cull.ready, this.range.ready, this.casters.ready, this.palettesPass.ready]).then((e) => e.flat());
  }

  /** The carriers' draw records (`DRAW_ARGS`; instance count and first instance copied in each frame). */
  setRecords(words: Uint32Array): void {
    const b = this.device.createBuffer({ size: Math.max(RECORD_BYTES, words.byteLength), usage: INDIRECT | BUFFER.STORAGE | BUFFER.COPY_DST, label: "crowd draw arguments" });
    this.own.push(b);
    keep(this.scene.getEngine() as unknown as Internals, b as object);
    this.device.queue.writeBuffer(b, 0, words);
    this.drawArgs = b;
  }

  /**
   * The main view's culling against `pyramid` (the instance culling's of the camera; its own culling the first time it is
   * given, compiled meanwhile), or the one without a pyramid (null, or while the other compiles).
   */
  cullFor(pyramid: GpuBuffer | null): CrowdCulling {
    if (!pyramid) return this.cull;
    let c = this.withPyramid.get(pyramid);
    if (!c) {
      const made = { culling: new CrowdCulling(this.device, { ...this.cullBuffers, pyramid }), compiled: false };
      void made.culling.ready.then((errors) => void (made.compiled = errors.length === 0));
      this.withPyramid.set(pyramid, (c = made));
    }
    return c.compiled ? c.culling : this.cull;
  }

  /** The fill's buffers for a carrier (a caster twin reads the casters' visible list), by binding name. */
  bindInto(out: { [name: string]: StorageBuffer | null }, verts: StorageBuffer, caster: boolean): void {
    const by: Record<string, StorageBuffer> = { crowdAgents: this.agents.storage, crowdPrevious: this.previous.storage, crowdVisible: (caster ? this.casterVisible : this.visible).storage, crowdPalettes: this.palettes.storage, crowdVerts: verts, crowdTable: this.table.storage };
    for (const b of CROWD_FILL_BINDINGS) out[b.name] = by[b.name] ?? null;
  }

  dispose(): void {
    this.cull.dispose();
    for (const c of this.withPyramid.values()) c.culling.dispose();
    this.range.dispose();
    this.casters.dispose();
    this.palettesPass.dispose();
    for (const s of [this.agents, this.previous, this.visible, this.casterVisible, this.palettes, this.table]) s.storage.dispose();
    for (const b of this.own) b.destroy();
  }
}
