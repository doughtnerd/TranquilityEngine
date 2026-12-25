// ADR 0827, ADR 0829 (the proof's task P5): with `Graphics.renderCore.extraction` on, the mesh feature's thin batches
// draw the instances the render core listed, and what Babylon is given is what it is given with the switch off.
//
// A `BabylonMeshes` feature on Babylon's NullEngine, driven as the renderer drives it: `sync`, `prepareViews`, then
// the core's frame unless the feature ran it (`coreFrameTaken`, the renderer's own question); the core's host is
// made after the first frame's views are listed, with the feeds the scene's features have offered by then. The same seeded
// scene is played twice, switch off and switch on, and each frame's passes are read where the product reads them:
// the meshes `prepareViews`' drawing gives each view and the feature's `casters`, each thin source's instance count,
// and the floats the engine was given for each instance buffer (what the GPU would hold). Inside a batch the
// instances are compared as a set (ruling R52: the core's order is the rows', the feature's its drawables'), and one
// difference is allowed by name (ruling R53: an instance the feature made this frame for a moving renderer has no
// motion there; the core gives it the row's).
//
//
// A pass has one source for a batch whoever listed its instances, so nothing in a frame's meshes says who did. Who
// did is read from what it costs: going from the feature's lists to the core's, or back, gives the engine every
// source's instances again (`Snapshot.rewritten`), and the feature runs the core's frame itself only in a frame it
// asks the core to list (`Rig.early`).
//
// Passes the GPU culls are covered for which meshes they draw (a fake GPU device: `Rig.make`'s `gpu`), not for the
// instances' values, which go to the GPU's own table. Not covered: views that draw clusters. The picture itself is the
// GPU's to show.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { _startWorldService } from "../../core/worldServices";
import { Assets, Engine, GameObject, Graphics, Material, SceneManager } from "../../index";
import { memoryLodCache, setLodHost } from "../../models/lod/cache";
import { generateLods } from "../../models/lod/generate";
import { DEFAULT_LOD_SETTINGS } from "../../scene/lod/types";
import { loadMeshes } from "../../scene/models";
import { allocationsIn } from "../../tests/allocationProfile";
import { Camera, LODGroup, MeshRenderer } from "../components";
import { CoreHost, type FrameCapacities, type FrameInputs } from "../core/CoreHost";
import type { CoreFeed } from "../core/feeds";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import type { VisibilityView } from "../visibility/types";
import { makeView } from "../visibility/views";
import { coreFeedsOf, coreFramePlannedAt, coreFrameTaken, offerCoreFeed } from "./coreFeeds";
import type { FeatureView } from "./feature";
import { LIGHTMAP_ST_ATTRIBUTE } from "./lightmapPlugin";
import { LOD_FADE_ATTRIBUTE } from "./lodFade";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { MeshBatches } from "./meshBatches";
import { BabylonMeshes } from "./meshes";
import { fakeGpu } from "../manyLights/fakeGpu.testSupport";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import type { Casters, ReachPlane } from "./shadowCulling";
import { meshesInto, viewFor } from "./featureIds.testSupport";
import { drawableOf } from "./drawableIds";

/** Whether a switch of `Graphics.renderCore` is on: the renderer wants the core's host then. */
const anySwitch = (): boolean => Graphics.renderCore.extraction || Graphics.renderCore.casterFeed || Graphics.renderCore.cascades;

/** The frames (from 1) in which the engine was given every drawing source again: the lists are new, or changed hands. */
const handovers = (shots: readonly Snapshot[]): number[] => shots.flatMap((shot, f) => (shot.rewritten ? [f + 1] : []));

/** The slab `lo ≤ x ≤ hi` as a shadow map's planes. */
const slab = (lo: number, hi: number): ReachPlane[] => [{ normal: { x: 1, y: 0, z: 0 }, d: -lo }, { normal: { x: -1, y: 0, z: 0 }, d: hi }];

/** A bumpy sphere as an OBJ (latitude-longitude grid with normals and UVs): a model the import pipeline gives levels. */
function bumpyObj(rows = 16, columns = 24): string {
  const lines = ["o Rock"];
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= columns; c++) {
      const theta = (r / rows) * Math.PI, phi = (c / columns) * 2 * Math.PI;
      const k = 1 + 0.08 * Math.sin(5 * theta) * Math.cos(3 * phi);
      const x = Math.sin(theta) * Math.cos(phi), y = Math.cos(theta), z = Math.sin(theta) * Math.sin(phi);
      lines.push(`v ${(x * k * 0.5).toFixed(5)} ${(y * k * 0.5).toFixed(5)} ${(z * k * 0.5).toFixed(5)}`, `vn ${x.toFixed(5)} ${y.toFixed(5)} ${z.toFixed(5)}`, `vt ${(c / columns).toFixed(5)} ${(1 - r / rows).toFixed(5)}`);
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const i = r * (columns + 1) + c + 1;
      const [a, b, d, e] = [i, i + 1, i + columns + 1, i + columns + 2];
      const f = (...v: number[]) => `f ${v.map((x) => `${x}/${x}/${x}`).join(" ")}`;
      if (r > 0) lines.push(f(a, d, b));
      if (r < rows - 1) lines.push(f(b, d, e));
    }
  }
  return `${lines.join("\n")}\n`;
}

const ROCK = "asset:models/rock.obj";
const TREE = "asset:models/tree.obj";
const CUBE = "builtin:cube";
const GREEN = "asset:materials/green.material.json";
const RED = "asset:materials/red.material.json";
const BLUE = "asset:materials/blue.material.json";
const SOLO = "asset:materials/solo.material.json";

const node = (id: string, position: number[], components: object[]) => ({ id, name: id, components: [{ type: "engine.Transform", data: { position } }, ...components] });
/** Two walls with a bake (ADR 0690): a lightmapped batch of two instances, each with its own scale and offset. */
const YARD = {
  format: "myco.scene@5",
  nodes: [
    node("wallA", [-4, 0, 9], [{ type: "engine.MeshRenderer", data: { mesh: CUBE, contributeGI: true } }]),
    node("wallB", [4, 0, 9], [{ type: "engine.MeshRenderer", data: { mesh: CUBE, contributeGI: true } }]),
  ],
};
const BAKE = {
  format: "myco.lightmaps@1",
  settings: {},
  inputHash: "0123456789abcdef",
  atlases: [{ width: 64, height: 64, light: "light-0.png" }],
  renderers: { wallA: { atlas: 0, scaleOffset: [0.5, 0.25, 0.5, 0] }, wallB: { atlas: 0, scaleOffset: [0.5, 0.25, 0, 0.5] } },
};
// A 1×1 PNG: the runtime only needs the files to be there (NullEngine textures load nothing).
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const IMPOSTOR = { layout: "hemisphere", frames: 16, resolution: 2048 };

/** One instance as the engine was given it: everything but its previous matrix, and the previous matrix (null where none is kept). */
interface Instance {
  values: string;
  world: string;
  previous: string | null;
}
/** One frame: each pass's thin sources that draw, by what the source shows of its draw. */
interface Snapshot {
  passes: Map<string, Map<string, Instance[]>>;
  /** Whether the engine was given every drawing source's matrices again in this frame: the lists changed hands, or are new. */
  rewritten: boolean;
  /** Every source that drew, by pass and draw: the Babylon meshes. */
  sources: Map<string, Mesh[]>;
  /** The meshes a pass draws that are no batch's: each renderer's own, with its place. */
  alone: string[];
}
/** One view of a frame. */
interface Shot {
  visibility: VisibilityView;
  camera: TargetCamera | null;
}

/** A view at (x, 0, z) looking along +Z with a 90° field of view, 1080 pixels square. */
const viewAt = (key: string, x: number, z: number): VisibilityView =>
  makeView({ key, kind: "camera", position: [x, 0, z], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion: false });

/** A group of size 1 at (x, 0, z) whose levels stop at the screen heights `levels`, and its renderers, one a mesh. */
const group = (name: string, x: number, z: number, levels: readonly number[], meshes: readonly { mesh: string; material?: string; castShadows?: boolean }[]): MeshRenderer[] => {
  const parent = GameObject.create(name);
  parent.transform!.position.set(x, 0, z);
  const g = parent.addComponent(LODGroup);
  g.levels = [...levels];
  g.size = 1;
  return meshes.map((m, i) => {
    const child = GameObject.create(`${name}-${i}`, { parent });
    child.transform!.position.set(i * 0.25, 0, 0);
    return child.addBehavior(MeshRenderer, m);
  });
};

/** One feature, its scene and its World, with a core host when the switch is on: what the renderer holds. */
class Rig {
  engine!: Engine;
  nullEngine!: NullEngine;
  scene!: BabylonScene;
  lib!: BabylonMaterialLibrary;
  feature!: BabylonMeshes;
  host: CoreHost | null = null;
  /** Whether a host is made (after the first frame, as the renderer makes it). */
  private wanted = false;
  private drawing: ReturnType<BabylonMeshes["prepareViews"]> = null;
  service!: VisibilityService;
  /** The floats last given to the engine for each of its buffers, and every buffer written since `written` was emptied. */
  readonly uploads = new Map<unknown, Float32Array>();
  readonly written: unknown[] = [];
  /** How many bytes each write of `written` gave the engine, write by write. */
  readonly writtenBytes: number[] = [];
  /** The frame (counted here) each buffer was last written in. */
  private readonly given = new Map<unknown, number>();
  private frames = 0;
  /** The frames whose core frame the feature ran itself, and those the core refused. */
  early = 0;
  refused = 0;
  /** What the test's own feed does to a frame before `frame_begin`: null, nothing. */
  meddle: ((capacities: FrameCapacities, settings: FrameInputs) => void) | null = null;
  /** What the test's own feed does once the features' feeds applied a frame: null, nothing. */
  afterPlan: (() => void) | null = null;
  /** Whether frames are drawn with the World paused: an edit's redraw (`World.redraw`), which does not step it. */
  paused = false;
  /**
   * Whether the host follows the switches as the renderer's does in an engine that does not share its device with the
   * core: dropped in a frame every switch of `Graphics.renderCore` is off, made again after one in which one is on.
   */
  follows = false;
  /** With `follows`: the engine shares its device with the core, so the host is kept, idle, while every switch is off. */
  shared = false;

  /** With `gpu`, the engine has a (fake) GPU device, so the batches cull camera views there (ADR 0740) once `settleGpu` ran. */
  static async make(on: boolean, meddle: Rig["meddle"] = null, gpu = false): Promise<Rig> {
    const rig = new Rig();
    rig.meddle = meddle;
    Graphics.renderCore.extraction = on;
    rig.engine = await Engine.create({ headless: true });
    await SceneManager.load("scenes/yard.scene.json");
    // the models are loaded before the first frame: every renderer draws from frame 1
    await loadMeshes(ROCK);
    await loadMeshes(TREE);
    await loadMeshes(CUBE);
    rig.nullEngine = new NullEngine();
    if (gpu) {
      const fake = fakeGpu();
      rig.watchGpu(fake.device);
      Object.defineProperty(rig.nullEngine, "isWebGPU", { value: true });
      rig.nullEngine.getCaps().supportComputeShaders = true;
      Object.assign(rig.nullEngine, {
        _device: fake.device,
        _uploadEncoder: fake.encoder(),
        _renderEncoder: fake.encoder(),
        _endCurrentRenderPass: () => {},
        flushFramebuffer: () => {},
        _bufferManager: { releaseBuffer: () => true },
        createStorageBuffer: (size: number, _flags: number, label: string) => ({ underlyingResource: fake.device.createBuffer({ size, usage: 0x80, label }), capacity: size, references: 1 }),
      });
    }
    rig.watchUploads();
    rig.scene = new BabylonScene(rig.nullEngine);
    rig.lib = new BabylonMaterialLibrary(rig.scene, { editorPicking: () => false });
    rig.feature = new BabylonMeshes({ scene: rig.scene, materials: rig.lib, probes: { any: false, version: 0, lookup: () => null } });
    rig.wanted = on;
    rig.service = (await _startWorldService(rig.engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    GameObject.create("eye").addComponent(Camera).projection = "perspective";
    return rig;
  }

  dispose(): void {
    this.host?.dispose();
    Graphics.renderCore.extraction = false;
    Material._resetShared();
    this.feature.dispose();
    this.lib.dispose();
    this.scene.dispose();
    this.nullEngine.dispose();
    this.engine.dispose();
  }

  /** With a GPU: what each of its buffers holds (`queue.writeBuffer`), the last made of each label, and the writes since `gpuWrites` was emptied. */
  private readonly gpuHeld = new Map<string, { buffer: GpuBuffer; bytes: Uint8Array }>();
  readonly gpuWrites: { label: string; bytes: number }[] = [];

  private watchGpu(device: GpuDevice): void {
    const held = this.gpuHeld, writes = this.gpuWrites;
    const create = device.createBuffer.bind(device);
    device.createBuffer = (d) => {
      const made = create(d);
      held.set(d.label ?? "", { buffer: made, bytes: new Uint8Array(d.size) });
      return made;
    };
    device.queue.writeBuffer = (buffer, offset, data, dataOffset = 0, size) => {
      const label = (buffer as { label?: string }).label ?? "", kept = held.get(label);
      const view = ArrayBuffer.isView(data) ? data : null;
      const per = view && "BYTES_PER_ELEMENT" in view ? (view as Uint8Array).BYTES_PER_ELEMENT : 1;
      const base = view ? view.byteOffset : 0, whole = view ? view.byteLength : (data as ArrayBuffer).byteLength;
      const from = base + dataOffset * per, bytes = size === undefined ? whole - dataOffset * per : size * per;
      writes.push({ label, bytes });
      if (!kept || kept.buffer !== buffer) return;
      kept.bytes.set(new Uint8Array(view ? view.buffer : (data as ArrayBuffer), from, bytes), offset);
    };
  }

  /**
   * With a GPU: what its culling tables hold for each draw the GPU culls, as the cull reads it: the records of the
   * instances among the draw's items. Each record is its world matrix, scale-offset, fade, world box and whether it may
   * be occluded (`key`), and its previous matrix. Draws of nothing are left out; the draws and their records sorted.
   */
  culledDraws(): { key: string; world: number[]; previous: number[]; fade: number }[][] {
    const items = this.gpuHeld.get("culling items"), instances = this.gpuHeld.get("culling instances"), drawn = this.gpuHeld.get("culling draws"), seen = this.gpuHeld.get("culling views");
    if (!items || !instances || !drawn || !seen) return [];
    const pairs = new Uint32Array(items.bytes.buffer, 0, items.bytes.byteLength >> 2), records = new Float32Array(instances.bytes.buffer, 0, instances.bytes.byteLength >> 2);
    const draws = new Uint32Array(drawn.bytes.buffer, 0, drawn.bytes.byteLength >> 2), views = new Float32Array(seen.bytes.buffer, 0, seen.bytes.byteLength >> 2);
    // The kernel's `reaches`: the box inside the view's planes, and big enough from its eye (no view here has a pyramid).
    const reaches = (o: number, view: number): boolean => {
      const v = view * (12 * 4 + 4 + 16 + 4), count = views[v + 12 * 4 + 4 + 16]!;
      const lo = [records[o + 36]!, records[o + 37]!, records[o + 38]!], hi = [records[o + 40]!, records[o + 41]!, records[o + 42]!];
      for (let p = 0; p < count; p++) {
        const at = v + p * 4;
        let d = views[at + 3]!;
        for (let a = 0; a < 3; a++) d += views[at + a]! * (views[at + a]! >= 0 ? hi[a]! : lo[a]!);
        if (d + 0.001 < 0) return false;
      }
      const eye = v + 12 * 4, w = views[eye + 3]!;
      if (w <= 0) return true;
      let half = 0, away = 0;
      for (let a = 0; a < 3; a++) {
        const h = (hi[a]! - lo[a]!) * 0.5, x = lo[a]! + h - views[eye + a]!;
        half += h * h;
        away += x * x;
      }
      return half >= w * w * away;
    };
    const byDraw = new Map<number, { key: string; world: number[]; previous: number[]; fade: number }[]>();
    for (let i = 0; i + 1 < pairs.length; i += 2) {
      const instance = pairs[i]!, draw = pairs[i + 1]!;
      if (instance === 0xffffffff || !reaches(instance * 44, draws[draw * 4 + 1]!)) continue;
      const o = instance * 44, world = Array.from(records.subarray(o, o + 16)), previous = Array.from(records.subarray(o + 16, o + 32));
      const key = [world.join(","), Array.from(records.subarray(o + 32, o + 36)).join(","), records[o + 39], Array.from(records.subarray(o + 36, o + 39)).join(","), Array.from(records.subarray(o + 40, o + 43)).join(","), records[o + 43]].join(" | ");
      let listed = byDraw.get(draw);
      if (!listed) byDraw.set(draw, (listed = []));
      listed.push({ key, world, previous, fade: records[o + 39]! });
    }
    const sorted = [...byDraw.values()].map((listed) => listed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)));
    const name = (listed: { key: string }[]): string => listed.map((r) => r.key).join("\n");
    return sorted.sort((a, b) => (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0));
  }

  /** Keeps what the engine is given for each vertex buffer: what the GPU would hold. */
  private watchUploads(): void {
    const { nullEngine, uploads, written, writtenBytes } = this;
    const keep = (buffer: unknown, data: unknown, byteOffset = 0, byteLength?: number): void => {
      written.push(buffer);
      writtenBytes.push(byteLength ?? (ArrayBuffer.isView(data) ? data.byteLength : Array.isArray(data) ? data.length * 4 : 0));
      this.given.set(buffer, this.frames);
      if (!(data instanceof Float32Array)) return;
      const count = byteLength === undefined ? data.length : byteLength / 4, at = byteOffset / 4;
      let held = uploads.get(buffer);
      if (!held || held.length < at + count) {
        const grown = new Float32Array(at + count);
        if (held) grown.set(held);
        uploads.set(buffer, (held = grown));
      }
      held.set(data.subarray(0, count), at);
    };
    const create = nullEngine.createVertexBuffer.bind(nullEngine), createDynamic = nullEngine.createDynamicVertexBuffer.bind(nullEngine);
    vi.spyOn(nullEngine, "createVertexBuffer").mockImplementation((...args) => {
      const made = create(...args);
      keep(made, args[0]);
      return made;
    });
    vi.spyOn(nullEngine, "createDynamicVertexBuffer").mockImplementation((...args) => {
      const made = createDynamic(...args);
      keep(made, args[0]);
      return made;
    });
    vi.spyOn(nullEngine, "updateDynamicVertexBuffer").mockImplementation((buffer, data, byteOffset, byteLength) => keep(buffer, data, byteOffset, byteLength));
  }

  /** One frame as the renderer runs it, and the host made after the first (`BabylonRenderer.loadCore`). */
  async step(views: readonly FeatureView[], shots: readonly Shot[]): Promise<void> {
    this.frame(views, shots);
    if (!(this.follows ? anySwitch() : this.wanted) || this.host !== null) return;
    // A feed of the test's own, after the features': it can cut a frame's lists short or have the core refuse it.
    const feed: CoreFeed = { part: null, prepare: (_host, capacities, settings) => this.meddle?.(capacities, settings), write() {}, apply: () => this.afterPlan?.(), detach() {} };
    offerCoreFeed(this.scene, feed);
    this.host = await CoreHost.create(coreFeedsOf(this.scene));
  }

  /** Whether each frame ends as the engine's does, its GPU work submitted (`flushFramebuffer`): what the GPU's cull is given is uploaded then. */
  submitting = false;

  /** One frame as the renderer runs it. */
  frame(views: readonly FeatureView[], shots: readonly Shot[]): void {
    this.list(views, shots);
    if (this.submitting) (this.nullEngine as unknown as { flushFramebuffer(): void }).flushFramebuffer();
  }

  private list(views: readonly FeatureView[], shots: readonly Shot[]): void {
    const { engine, feature, service } = this;
    this.frames++;
    if (!this.paused) engine.step(1 / 60);
    feature.sync(engine.world);
    for (let k = 0; k < shots.length; k++) (views[k] as { result: FeatureView["result"] }).result = service.select(shots[k]!.visibility);
    this.drawing = feature.prepareViews(views, views[0]!.result);
    // `BabylonRenderer.coreFrame`: the core's frame once the views are listed, unless the mesh feature ran it
    const time = engine.world.time;
    const taken = coreFrameTaken(this.scene);
    if (this.follows && !anySwitch()) {
      if (this.host !== null && !this.shared) {
        this.host.dispose();
        this.host = null;
      }
      return;
    }
    const host = this.host;
    if (host === null) return;
    if (taken) {
      this.early++;
      return;
    }
    if (host.frame({ frame: time.frameCount, dt: time.deltaTime, time: time.time, origin: [0, 0, 0] }).refused) this.refused++;
  }

  private uploaded(mesh: Mesh, kind: string): Float32Array | null {
    const buffer = mesh.getVertexBuffer(kind);
    return buffer ? (this.uploads.get(buffer.getBuffer()) ?? null) : null;
  }

  /** What a pass draws in thin batches: each source's instances, as the engine holds them, by what the source shows of its draw. */
  private readPass(pass: string, meshes: readonly AbstractMesh[], layerMask: number | null, into: Snapshot): void {
    const out = new Map<string, Instance[]>();
    for (const drawn of meshes) {
      const mesh = drawn as Mesh;
      // a mesh that is not a thin batch's source draws itself: a renderer whose material batches nothing
      if (!mesh.name.startsWith("batch:")) {
        into.alone.push(`${pass}: ${mesh.name} at ${Array.from(mesh.computeWorldMatrix(true).m.slice(12, 15)).join(",")}`);
        continue;
      }
      if (!mesh.hasThinInstances) continue;
      // Babylon draws a mesh in a camera's view when their layers meet
      if (layerMask !== null && (mesh.layerMask & layerMask) === 0) continue;
      const count = mesh.thinInstanceCount;
      if (count === 0) continue;
      expect(mesh.isEnabled(), `${pass}: ${mesh.name} is listed, so it draws`).toBe(true);
      if (this.given.get(mesh.getVertexBuffer("world0")?.getBuffer()) !== this.frames) into.rewritten = false;
      const world = this.uploaded(mesh, "world0"), previous = this.uploaded(mesh, "previousWorld0"), fades = this.uploaded(mesh, LOD_FADE_ATTRIBUTE), sts = this.uploaded(mesh, LIGHTMAP_ST_ATTRIBUTE);
      expect(world, `${pass}: ${mesh.name} gave the engine its matrices`).not.toBeNull();
      const id = `${mesh.name.split(":")[1]}/${mesh.getTotalVertices()}v/${mesh.getTotalIndices() / 3}t ${mesh.material?.name}${fades ? " fading" : ""}${sts ? " lightmapped" : ""}${mesh.receiveShadows ? "" : " no-receive"} layers ${(mesh.layerMask >>> 0).toString(2)}`;
      let listed = out.get(id);
      if (!listed) out.set(id, (listed = []));
      const sources = into.sources.get(`${pass} ${id}`) ?? [];
      sources.push(mesh);
      into.sources.set(`${pass} ${id}`, sources);
      for (let i = 0; i < count; i++) {
        const w = world!.subarray(i * 16, i * 16 + 16).join(",");
        listed.push({
          world: w,
          values: `${w}|${fades ? fades[i] : ""}|${sts ? sts.subarray(i * 4, i * 4 + 4).join(",") : ""}`,
          previous: previous ? previous.subarray(i * 16, i * 16 + 16).join(",") : null,
        });
      }
    }
    into.passes.set(pass, out);
  }

  /** The frame just run: every view's pass and the casters'. */
  read(shots: readonly Shot[]): Snapshot {
    const snapshot: Snapshot = { passes: new Map(), rewritten: true, sources: new Map(), alone: [] };
    const drawing = this.drawing!;
    shots.forEach((shot, k) => {
      const meshes: AbstractMesh[] = [];
      drawing.meshes(k, meshesInto(meshes));
      this.readPass(shot.visibility.key, meshes, shot.camera ? shot.camera.layerMask >>> 0 : null, snapshot);
    });
    const casters: AbstractMesh[] = [];
    this.feature.casters(meshesInto(casters));
    this.readPass("casters", casters, null, snapshot);
    if (snapshot.sources.size === 0) snapshot.rewritten = false;
    return snapshot;
  }

  /** The frame just run: the batch sources each view's pass draws, as the scene would draw them (enabled, in the view's list), by name and material. */
  drawn(shots: readonly Shot[]): string[] {
    const out: string[] = [];
    const drawing = this.drawing!;
    shots.forEach((shot, k) => {
      const meshes: AbstractMesh[] = [];
      drawing.meshes(k, meshesInto(meshes));
      for (const mesh of meshes) if (mesh.name.startsWith("batch:") && mesh.isEnabled()) out.push(`${mesh.name} ${mesh.material?.name} ×${(mesh as Mesh).thinInstanceCount}`);
    });
    return out.sort();
  }

  /**
   * What a shadow map is given of the frame just run, as the shadow passes ask (`CascadeExpander`): for the casters
   * inside `planes`, list `list`'s layer `layer`, each batch's instances by what its source shows of its draw. A
   * casters source of a batch that the expander does not claim is listed under `unclaimed`: a shadow map would draw
   * it whole, wherever its instances are.
   */
  cascade(list: number, layer: number, which: Casters, planes: readonly ReachPlane[]): { batches: Map<string, string[]>; unclaimed: string[] } {
    const expander = this.drawing!.cascades!;
    const casters: AbstractMesh[] = [];
    this.feature.casters(meshesInto(casters));
    const batches = new Map<string, string[]>(), unclaimed: string[] = [];
    expander.begin(list, layer, which, planes, null, null, false);
    for (const caster of casters) {
      if (!caster.name.startsWith("batch:")) continue;
      if (!expander.claims(drawableOf(caster))) {
        unclaimed.push(caster.name);
        continue;
      }
      const out: AbstractMesh[] = [];
      expect(expander.expand(drawableOf(caster), meshesInto(out)), `${caster.name} is the expander's to draw`).toBe(true);
      for (const drawn of out) {
        const mesh = drawn as Mesh;
        const world = this.uploaded(mesh, "world0");
        const id = `${mesh.name.split(":")[1]}/${mesh.getTotalIndices() / 3}t ${mesh.material?.name}`;
        if (!world) {
          // a source the GPU culls: its instances are in the GPU's table, and the engine was given none
          batches.set(id, ["on the GPU"]);
          continue;
        }
        const listed = batches.get(id) ?? [];
        for (let i = 0; i < mesh.thinInstanceCount; i++) listed.push(world.subarray(i * 16, i * 16 + 16).join(","));
        batches.set(id, listed.sort());
      }
    }
    return { batches, unclaimed };
  }

  /** The (fake) GPU's culling becomes ready: its shaders "compile" between frames. */
  async settleGpu(): Promise<void> {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  }
}

/** What two runs' frames differ in, by kind. */
interface Tally {
  batches: number;
  instances: number;
  fading: number;
  lightmapped: number;
  moving: number;
  /** Meshes drawn by no batch, the same in both runs. */
  alone: number;
  /** Instances that differ only in their previous matrix, where the switch-off run gives the instance no motion (R53). */
  noMotion: number;
  /** The frames where the switch-on run gives an instance no motion and the switch-off run does: frames it listed anew. */
  relisted: Set<string>;
  different: string[];
}

/** One frame of both runs, pass by pass and batch by batch, the instances of a batch as a set. */
function compare(what: string, off: Snapshot, on: Snapshot, tally: Tally): void {
  expect([...on.passes.keys()], `${what}: the passes`).toEqual([...off.passes.keys()]);
  // what no batch draws is the feature's to list in both runs: the same meshes at the same places
  expect([...on.alone].sort(), `${what}: the meshes no batch draws`).toEqual([...off.alone].sort());
  tally.alone += on.alone.length;
  // the same draws: each pass draws the same batch sources, as many meshes for each
  const meshes = (shot: Snapshot): string[] => [...shot.sources].map(([key, sources]) => `${key}: ${sources.map((mesh) => mesh.name).sort().join(" + ")}`).sort();
  expect(meshes(on), `${what}: the meshes each pass draws`).toEqual(meshes(off));
  for (const [pass, theirs] of off.passes) {
    const ours = on.passes.get(pass)!;
    for (const id of ours.keys()) if (!theirs.has(id)) tally.different.push(`${what}, ${pass}: ${id} draws ${ours.get(id)!.length} with the switch on, nothing with it off`);
    for (const [id, listed] of theirs) {
      const got = ours.get(id);
      if (!got) {
        tally.different.push(`${what}, ${pass}: ${id} draws ${listed.length} with the switch off, nothing with it on`);
        continue;
      }
      tally.batches++;
      tally.instances += listed.length;
      if (id.includes(" fading")) tally.fading += listed.length;
      if (id.includes(" lightmapped")) tally.lightmapped += listed.length;
      if (got.length !== listed.length) {
        tally.different.push(`${what}, ${pass}, ${id}: ${listed.length} instances with the switch off, ${got.length} with it on`);
        continue;
      }
      // as sets (R52): each of theirs against one of ours with the same values; its previous matrix too where one has it
      const left = [...got];
      for (const instance of listed) {
        if (instance.previous !== null && instance.previous !== instance.world) tally.moving++;
        let at = left.findIndex((other) => other.values === instance.values && other.previous === instance.previous);
        if (at < 0) {
          at = left.findIndex((other) => other.values === instance.values);
          if (at < 0) {
            tally.different.push(`${what}, ${pass}, ${id}: no instance ${instance.values} with the switch on`);
            continue;
          }
          // R53 is only this: with the switch off the instance has no motion (its previous matrix is its matrix). The
          // same in a frame the feature lists after frames it did not: every instance is new to its lists there.
          if (instance.previous === instance.world) tally.noMotion++;
          else if (left[at]!.previous === left[at]!.world) tally.relisted.add(what);
          else tally.different.push(`${what}, ${pass}, ${id}: previous ${instance.previous} with the switch off, ${left[at]!.previous} with it on`);
        }
        left.splice(at, 1);
      }
    }
  }
}

const tallyOf = (): Tally => ({ batches: 0, instances: 0, fading: 0, lightmapped: 0, moving: 0, alone: 0, noMotion: 0, relisted: new Set(), different: [] });

describe("the batch feed: thin batches drawn from the render core's lists (ADR 0827, the proof's task P5)", () => {
  let rig: Rig | null = null;
  let warnings: string[] = [];

  beforeEach(() => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    Assets.clearSources();
    warnings = [];
    vi.spyOn(console, "warn").mockImplementation((...args) => void warnings.push(args.join(" ")));
    Assets.addSource(
      Assets.fromObject({
        "scenes/yard.scene.json": YARD,
        "scenes/yard.lightmaps/lightmaps.json": BAKE,
        "scenes/yard.lightmaps/light-0.png": PNG,
        "models/rock.obj": `data:text/plain;base64,${Buffer.from(bumpyObj()).toString("base64")}`,
        "models/rock.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS },
        "models/tree.obj": `data:text/plain;base64,${Buffer.from(bumpyObj(12, 16).replace("o Rock", "o Tree")).toString("base64")}`,
        "models/tree.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS, impostor: IMPOSTOR },
        "models/tree.obj.impostor.json": { ...IMPOSTOR, center: [0, 0, 0], radius: 0.6, roughness: 0.7, metallic: 0, key: "" },
        "models/tree.obj.impostor.color.png": PNG,
        "models/tree.obj.impostor.normal.png": PNG,
        "materials/green.material.json": { format: "myco.material@1", color: "#00ff00" },
        "materials/red.material.json": { format: "myco.material@1", color: "#ff0000" },
        "materials/blue.material.json": { format: "myco.material@1", color: "#0000ff" },
        "materials/solo.material.json": { format: "myco.material@1", color: "#ffff00", instancing: "off" },
      }),
    );
  });
  afterEach(() => {
    rig?.dispose();
    rig = null;
    Graphics.renderCore.extraction = false;
    Graphics.renderCore.casterFeed = false;
    Graphics.renderCore.cascades = false;
    setLodHost(null);
    Assets.clearSources();
    vi.restoreAllMocks();
  });

  /**
   * The seeded scene, played for `frames` frames in a new rig: moving renderers, groups that change level and
   * crossfade as the first view walks in and out (and are culled past their last level), lightmapped walls, renderers
   * that do not cast, one on a layer the second view's camera does not draw, a batch that empties and fills again, a
   * renderer whose material changes, one destroyed and one made late.
   */
  const play = async (on: boolean, frames: number, meddle: (f: number) => Rig["meddle"] = () => null, each: (rig: Rig) => void = () => {}, gpu = false): Promise<{ rig: Rig; shots: Snapshot[] }> => {
    rig = await Rig.make(on, null, gpu);
    const made = rig;
    made.submitting = gpu;
    made.scene.needsPreviousWorldMatrices = true; // previous matrices are kept only while something needs them: on, so they are compared
    let seed = 7;
    const next = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const members: MeshRenderer[] = [];
    const reds: MeshRenderer[] = [];
    for (let g = 0; g < 14; g++) {
      const x = (next() - 0.5) * 8, z = 1 + next() * 14;
      const kind = g % 4;
      // a tree's group has a level for each of its meshes' and one more, its impostor's; the others end at a height
      // the far ones are below, so they are culled
      const levels = kind === 1 || kind === 2 ? [0.5, 0.25, 0.12, 0.06, 0.03] : [0.5, 0.2, 0.08];
      const of = group(`group-${g}`, x, z, levels, kind === 0 ? [{ mesh: ROCK }, { mesh: CUBE, material: GREEN }] : kind === 1 ? [{ mesh: TREE }] : kind === 2 ? [{ mesh: ROCK }, { mesh: TREE }] : [{ mesh: ROCK, material: RED, castShadows: false }]);
      members.push(...of);
      if (kind === 3) reds.push(...of);
    }
    const loose: MeshRenderer[] = [];
    for (let i = 0; i < 6; i++) {
      const cube = GameObject.create(`loose-${i}`);
      cube.transform!.position.set((next() - 0.5) * 10, 0, 2 + next() * 10);
      if (i === 4) cube.layer = 3;
      loose.push(cube.addBehavior(MeshRenderer, { mesh: CUBE, material: i < 4 ? GREEN : undefined }));
    }
    // red cubes near the first view's path: with the groups' red rocks, every renderer of the red material
    for (let i = 0; i < 2; i++) {
      const cube = GameObject.create(`red-${i}`);
      cube.transform!.position.set(i - 0.5, 0, 7);
      reds.push(cube.addBehavior(MeshRenderer, { mesh: CUBE, material: RED }));
    }
    // renderers whose material batches nothing: each draws its own mesh, which the core lists none of; one moves
    const solos: GameObject[] = [];
    for (let i = 0; i < 2; i++) {
      const cube = GameObject.create(`solo-${i}`);
      cube.transform!.position.set(i * 2 - 1, 0, 5);
      cube.addBehavior(MeshRenderer, { mesh: CUBE, material: SOLO });
      solos.push(cube);
    }
    const wanderer = loose[1]!.node;
    // a group that moves every frame, through its levels: its members change level, and crossfade, while they move
    const runner = group("runner", -1, 3, [0.5, 0.25, 0.12, 0.06, 0.03], [{ mesh: ROCK }, { mesh: TREE }])[0]!.node.parent!;
    const side = new TargetCamera("side", new Vector3(3, 0, -2), made.scene);
    side.layerMask = 0x0fffffff & ~(1 << 3);
    // with a GPU, the first view has a camera too, so the GPU culls both views' passes
    const front = gpu ? new TargetCamera("front", Vector3.Zero(), made.scene) : null;
    const shots: Snapshot[] = [];
    for (let f = 0; f < frames; f++) {
      const z = f < 40 ? -3 + f * 0.2 : 5 - (f - 40) * 0.25;
      wanderer.transform!.position.set(Math.sin(f * 0.3) * 3, 0, 6);
      solos[0]!.transform!.position.set(-1, Math.sin(f * 0.2), 5);
      runner.transform!.position.set(-1, 0, 6 + 5 * Math.sin(f * 0.17));
      // the red batch empties (its renderers are its only ones) and fills again
      if (f === 20) for (const r of reds) r.enabled = false;
      if (f === 45) for (const r of reds) r.enabled = true;
      if (f === 26) loose[0]!.material = BLUE;
      if (f === 30) {
        GameObject.destroy(loose[2]!.node);
        made.feature.release(loose[2]!); // as the renderer's feature set does for a destroyed component
      }
      if (f === 50) {
        const late = GameObject.create("late");
        late.transform!.position.set(1, 0, 7);
        late.addBehavior(MeshRenderer, { mesh: CUBE, material: GREEN });
      }
      const frame: Shot[] = [
        { visibility: viewAt("a/camera", 0, z), camera: front },
        { visibility: viewAt("b/camera", 3, -2 + 3 * Math.sin(f * 0.11)), camera: side },
      ];
      made.meddle = meddle(f);
      await made.step(frame.map((shot) => ({ view: viewFor(shot.camera), camera: shot.camera, visibility: shot.visibility, result: null })), frame);
      // (a pass the GPU culls gives Babylon one instance a source: what it draws is `culledDraws`)
      if (!gpu) shots.push(made.read(frame));
      each(made);
      // with a GPU, the batches cull the camera views there from the third frame (when it is ready is the event loop's to say)
      if (gpu && f === 1) await made.settleGpu();
    }
    return { rig: made, shots };
  };

  it("gives the engine, with the switch on, the instances it is given with it off: every pass and batch of a seeded scene, 80 frames", async () => {
    const off = await play(false, 80);
    expect(handovers(off.shots), "switch off: the lists are the feature's from the first frame").toEqual([1]);
    off.rig.dispose();
    rig = null;
    const on = await play(true, 80);
    const tally = tallyOf();
    for (let f = 0; f < 80; f++) compare(`frame ${f + 1}`, off.shots[f]!, on.shots[f]!, tally);
    expect(tally.different.slice(0, 5)).toEqual([]);
    expect(warnings).toEqual([]);
    expect(on.rig.host!.diagnostics().createRefused).toBe(0);
    // The first two frames are the feature's own (the host is made after the first, and the feed learns of it in the
    // frame the renderer runs after the second); from the third on the feature runs the core's frame while it lists,
    // and the lists change hands once, in the third: every source is given to the engine again there, and never after.
    expect(on.rig.early).toBe(78);
    expect(on.rig.refused).toBe(0);
    expect(handovers(on.shots)).toEqual([1, 3]);
    // What the scene covered.
    expect(tally.instances).toBeGreaterThan(6000);
    expect(tally.fading, "instances of crossfading batches").toBeGreaterThan(1000);
    expect(tally.lightmapped, "lightmap rectangles").toBe(480);
    expect(tally.moving, "instances that moved").toBeGreaterThan(700);
    expect(tally.alone, "meshes of renderers no batch draws, listed by the feature beside the core's").toBeGreaterThan(200);
    const drawn = new Set<string>();
    for (const shot of on.shots) for (const key of shot.sources.keys()) drawn.add(key);
    for (const needed of ["a/camera Rock/", "b/camera Tree/", "casters Rock/", "casters cube/", "Impostor/", " fading", " lightmapped", "layers 1000", "blue", "red"])
      expect([...drawn].some((key) => key.includes(needed)), `a batch of ${needed} was drawn from the core's lists`).toBe(true);
    // The red batch emptied and filled again; the culled level left some groups out of the far frames.
    const reds = (shot: Snapshot): number => [...shot.passes.get("a/camera")!].filter(([id]) => id.includes("red")).reduce((n, [, listed]) => n + listed.length, 0);
    const redAt = on.shots.map(reds);
    expect([redAt.slice(2, 20).some((n) => n > 0), redAt.slice(20, 45).every((n) => n === 0), redAt.slice(45).some((n) => n > 0)]).toEqual([true, true, true]);
    // R53, and nothing else, in the previous matrices: few, and only where the switch-off run gives no motion.
    expect(tally.noMotion).toBeGreaterThan(0);
    expect(tally.noMotion).toBeLessThan(tally.moving / 10);
    expect([...tally.relisted]).toEqual([]);
  }, 120_000);

  it("allocates nothing in a steady frame drawn from the core's lists: the feed, the batches and the feature", async () => {
    const made = (rig = await Rig.make(true));
    for (let i = 0; i < 40; i++) {
      const cube = GameObject.create(`cube-${i}`);
      cube.transform!.position.set((i % 8) - 4, 0, 4 + (i >> 3));
      cube.addBehavior(MeshRenderer, { mesh: i % 3 === 0 ? ROCK : CUBE, material: i % 2 === 0 ? GREEN : RED });
    }
    group("rocks", 0, 8, [0.5, 0.2, 0.05], [{ mesh: ROCK }, { mesh: TREE }]);
    const shots: Shot[] = [{ visibility: viewAt("a/camera", 0, 0), camera: null }, { visibility: viewAt("b/camera", 1, -1), camera: null }];
    const views: FeatureView[] = shots.map((shot) => ({ view: viewFor(null), camera: null, visibility: shot.visibility, result: null }));
    for (let f = 0; f < 4; f++) await made.step(views, shots);
    // lists and pools grow; once-a-frame code reaches V8's optimising tier (earlier tiers box values and iterators)
    for (let f = 0; f < 6000; f++) made.frame(views, shots);
    const before = made.read(shots);
    expect(before.sources.size).toBeGreaterThan(4);
    made.written.length = 0;
    const early = made.early;
    // Everything of the adapter and the core's host, but two places that are neither the feed's nor the batches': the
    // view rows' `prepare` empties and refills its lists, and the core's clock boxes the time it reads.
    const allocated = await allocationsIn(
      /render\/(babylon|core)\//,
      () => {
        for (let f = 0; f < 240; f++) made.frame(views, shots);
      },
      { tries: 40, ignore: /coreViewRows\.ts:prepare:|myco_render\.js:__wbg_now_/ },
    );
    expect(allocated).toEqual([]);
    expect(made.early - early, "every sampled frame's lists were the core's").toBeGreaterThanOrEqual(240);
    expect(made.written.length).toBe(0);
    expect(warnings).toEqual([]);
  }, 240_000);

  it("uploads nothing in a frame where nothing changed; a changed range uploads only itself; a range that is gone draws nothing", async () => {
    const made = (rig = await Rig.make(true));
    const cubes: MeshRenderer[] = [];
    for (let i = 0; i < 6; i++) {
      const cube = GameObject.create(`cube-${i}`);
      cube.transform!.position.set(i - 3, 0, 6);
      cubes.push(cube.addBehavior(MeshRenderer, { mesh: CUBE, material: i < 4 ? GREEN : RED }));
    }
    group("rocks", 0, 8, [0.5, 0.2, 0.05], [{ mesh: ROCK }, { mesh: CUBE, material: GREEN }]);
    const shots: Shot[] = [{ visibility: viewAt("a/camera", 0, 0), camera: null }];
    const views: FeatureView[] = [{ view: viewFor(null), camera: null, visibility: shots[0]!.visibility, result: null }];
    for (let f = 0; f < 6; f++) await made.step(views, shots);
    const settled = made.read(shots);
    expect([made.early, settled.sources.size > 0], "the lists are the core's from the third frame").toEqual([4, true]);

    // Nothing changes: no buffer is written.
    made.written.length = 0;
    for (let f = 0; f < 10; f++) made.frame(views, shots);
    expect(made.written.length, "buffers written in ten frames where nothing changed").toBe(0);

    // One green cube moves: the green cube batch's sources are written again (the view's and the casters'), no other.
    const buffersOf = (snapshot: Snapshot, wanted: (key: string) => boolean): Set<unknown> => {
      const out = new Set<unknown>();
      for (const [key, sources] of snapshot.sources) {
        if (!wanted(key)) continue;
        for (const mesh of sources) for (const kind of ["world0", "previousWorld0", LOD_FADE_ATTRIBUTE, LIGHTMAP_ST_ATTRIBUTE]) {
          const buffer = mesh.getVertexBuffer(kind);
          if (buffer) out.add(buffer.getBuffer());
        }
      }
      return out;
    };
    const greenCube = (key: string): boolean => key.includes("cube/") && key.includes("green");
    cubes[1]!.node.transform!.position.set(-2, 0.5, 6);
    made.frame(views, shots);
    const moved = made.read(shots);
    const green = buffersOf(moved, greenCube);
    expect(made.written.length, "the moved cube's batch was written").toBeGreaterThan(0);
    expect(made.written.filter((buffer) => !green.has(buffer)).length, "buffers written that are not the green cube batch's").toBe(0);
    expect(moved.passes.get("a/camera")!.size).toBe(settled.passes.get("a/camera")!.size);
    // the frame after, the cube's previous matrix is its matrix: the same batch once more, then nothing
    made.written.length = 0;
    made.frame(views, shots);
    expect([made.written.length > 0, made.written.filter((buffer) => !green.has(buffer)).length]).toEqual([true, 0]);
    made.written.length = 0;
    made.frame(views, shots);
    expect(made.written.length, "two frames after: nothing").toBe(0);

    // The red cubes go: their range is gone from the core's lists, and the sources that drew them draw nothing.
    const redSources = [...moved.sources].filter(([key]) => key.includes("red")).flatMap(([, sources]) => sources);
    expect(redSources.length).toBe(2); // the view's and the casters'
    for (const source of redSources) expect(source.thinInstanceCount).toBe(2);
    cubes[4]!.enabled = cubes[5]!.enabled = false;
    made.frame(views, shots);
    for (const source of redSources) expect([source.name, source.thinInstanceCount, source.isEnabled()]).toEqual([source.name, 0, false]);
    const after = made.read(shots);
    expect([...after.sources.keys()].some((key) => key.includes("red"))).toBe(false);
    expect(warnings).toEqual([]);
  }, 120_000);

  it("uploads, for one instance that moved, that instance's matrices alone: not its range's", async () => {
    const made = (rig = await Rig.make(true));
    const cubes: MeshRenderer[] = [];
    for (let i = 0; i < 8; i++) {
      const cube = GameObject.create(`cube-${i}`);
      cube.transform!.position.set(i - 4, 0, 6);
      cubes.push(cube.addBehavior(MeshRenderer, { mesh: CUBE, material: GREEN }));
    }
    made.scene.needsPreviousWorldMatrices = true;
    const shots: Shot[] = [{ visibility: viewAt("a/camera", 0, 0), camera: null }];
    const views: FeatureView[] = [{ view: viewFor(null), camera: null, visibility: shots[0]!.visibility, result: null }];
    for (let f = 0; f < 6; f++) await made.step(views, shots);
    expect(made.early).toBe(4);
    const greenCube = (key: string): boolean => key.includes("cube/") && key.includes("green");
    const sources = [...made.read(shots).sources].filter(([key]) => greenCube(key)).flatMap(([, list]) => list);
    expect(sources.map((source) => source.thinInstanceCount), "the view's source and the casters'").toEqual([8, 8]);
    const matrix = 16 * 4;
    // A cube in the middle of the range moves: each source's matrices and previous matrices are written for it alone.
    cubes[4]!.node.transform!.position.set(0, 0.5, 6);
    made.written.length = made.writtenBytes.length = 0;
    made.frame(views, shots);
    expect(made.writtenBytes, "the frame it moved: two sources, matrices and previous matrices").toEqual([matrix, matrix, matrix, matrix]);
    // the frame after, its previous matrix catches up: once more, then nothing
    made.written.length = made.writtenBytes.length = 0;
    made.frame(views, shots);
    expect(made.writtenBytes, "the frame after").toEqual([matrix, matrix, matrix, matrix]);
    made.written.length = made.writtenBytes.length = 0;
    made.frame(views, shots);
    expect(made.writtenBytes, "two frames after").toEqual([]);
    expect(warnings).toEqual([]);
  }, 120_000);

  it("uploads, of an instance that moves while it crossfades, its matrices alone: each stream only where the core wrote it (task B7)", async () => {
    const made = (rig = await Rig.make(true));
    // Groups whose crossfades last for ever (a billion seconds holds each fade at its first value, `fadeIn`'s floor):
    // the rocks stay in their fading batches with the same fades from frame to frame.
    const rocks: MeshRenderer[] = [];
    for (let i = 0; i < 6; i++) {
      const [rock] = group(`rocks-${i}`, i - 3, 8, [0.5, 0.2, 0.05], [{ mesh: ROCK }]);
      rock!.node.parent!.getComponent(LODGroup)!.fadeDuration = 1e9;
      rocks.push(rock!);
    }
    made.scene.needsPreviousWorldMatrices = true;
    let z = 0;
    const shots = (): Shot[] => [{ visibility: viewAt("a/camera", 0, z), camera: null }];
    const views = (): FeatureView[] => [{ view: viewFor(null), camera: null, visibility: shots()[0]!.visibility, result: null }];
    for (let f = 0; f < 6; f++) await made.step(views(), shots());
    // the view steps nearer, past the groups' first level: the rocks start crossfading, and hold there
    z = 6;
    for (let f = 0; f < 10; f++) made.frame(views(), shots());
    expect(made.early).toBe(14);
    // Which buffer is which stream's: every source's, by kind.
    const kinds = new Map<unknown, string>();
    for (const [, sources] of made.read(shots()).sources)
      for (const mesh of sources)
        for (const kind of ["world0", "previousWorld0", LOD_FADE_ATTRIBUTE, LIGHTMAP_ST_ATTRIBUTE]) {
          const buffer = mesh.getVertexBuffer(kind)?.getBuffer();
          if (buffer) kinds.set(buffer, kind);
        }
    expect([...kinds.values()].includes(LOD_FADE_ATTRIBUTE), "fading batches drawn").toBe(true);
    const tally = (): Record<string, number> => {
      const out: Record<string, number> = {};
      made.written.forEach((buffer, i) => {
        const kind = kinds.get(buffer) ?? "other";
        out[kind] = (out[kind] ?? 0) + made.writtenBytes[i]!;
      });
      return out;
    };
    made.written.length = made.writtenBytes.length = 0;
    made.frame(views(), shots());
    expect(tally(), "a frame in which nothing changed").toEqual({});
    // One rock moves (its group, sideways and back by a hair): its matrices are written in every batch it draws in, its fades in none.
    const node = rocks[2]!.node.parent!;
    for (let f = 0; f < 3; f++) {
      node.transform!.position.x += f % 2 === 0 ? 0.01 : -0.01;
      made.written.length = made.writtenBytes.length = 0;
      made.frame(views(), shots());
      const written = tally();
      expect(written.world0 ?? 0, `matrices written, frame ${f}: ${JSON.stringify(written)}`).toBeGreaterThan(0);
      expect(written[LOD_FADE_ATTRIBUTE] ?? 0, `fades written, frame ${f}: ${JSON.stringify(written)}`).toBe(0);
    }
    expect(warnings).toEqual([]);
  }, 120_000);

  it("gives the engine, with the switch on, the mirrored instances it is given with it off: a batch split by handedness, an instance that turns over and back (ruling R54; task B7's parity list)", async () => {
    const run = async (on: boolean): Promise<Snapshot[]> => {
      const made = (rig = await Rig.make(on));
      made.scene.needsPreviousWorldMatrices = true;
      const cubes: GameObject[] = [];
      for (let i = 0; i < 6; i++) {
        const cube = GameObject.create(`cube-${i}`);
        cube.transform!.position.set(i - 3, 0, 6);
        if (i % 3 === 1) cube.transform!.scale.set(-1, 1, 1); // mirrored from the start
        cube.addBehavior(MeshRenderer, { mesh: CUBE, material: GREEN });
        cubes.push(cube);
      }
      group("rocks", 0, 8, [0.5, 0.2, 0.05], [{ mesh: ROCK }]).forEach((r) => r.node.parent!.transform!.scale.set(1, 1, -1));
      const shots: Shot[] = [{ visibility: viewAt("a/camera", 0, 0), camera: null }];
      const views: FeatureView[] = [{ view: viewFor(null), camera: null, visibility: shots[0]!.visibility, result: null }];
      const out: Snapshot[] = [];
      for (let f = 0; f < 30; f++) {
        // cube 0 turns over at frame 10 and back at frame 20; cube 2 moves while mirrored from frame 12
        if (f === 10) cubes[0]!.transform!.scale.set(1, -1, 1);
        if (f === 20) cubes[0]!.transform!.scale.set(1, 1, 1);
        if (f === 12) cubes[2]!.transform!.scale.set(1, 1, -1);
        if (f >= 12) cubes[2]!.transform!.position.set(-1, 0.1 * (f - 12), 6);
        await made.step(views, shots);
        out.push(made.read(shots));
      }
      if (on) expect(made.early).toBe(28);
      made.dispose();
      rig = null;
      return out;
    };
    const off = await run(false);
    const on = await run(true);
    const tally = tallyOf();
    for (let f = 0; f < 30; f++) compare(`frame ${f + 1}`, off[f]!, on[f]!, tally);
    expect(tally.different.slice(0, 5)).toEqual([]);
    expect(tally.instances).toBeGreaterThan(200);
    expect(warnings).toEqual([]);
  }, 120_000);

  it("keeps the picture through forced growth mid-run: the core's memory grown under the lists, and the batches' buffers grown and pointed at again (task B7)", async () => {
    // Frame 31: the test's feed asks for far more rows than the scene has, so `frame_begin` grows the core's memory
    // and lays the tables out again; frame 41: it grows the memory itself before the frame. From frame 51, forty more
    // green cubes: the green batches' sources outgrow their buffers, which Babylon is given again.
    let grew = 0;
    const meddle = (f: number): Rig["meddle"] =>
      f === 30
        ? (capacities) => {
            capacities.instances += 200_000;
            capacities.drawables += 50_000;
          }
        : f === 40
          ? () => void (grew = rig!.host!.memory.memory.grow(64))
          : null;
    const more = (made: Rig): void => {
      if (made.engine.world.time.frameCount !== 50) return;
      for (let i = 0; i < 40; i++) {
        const cube = GameObject.create(`more-${i}`);
        cube.transform!.position.set((i % 8) - 4, 0.5 * (i >> 3), 9);
        cube.addBehavior(MeshRenderer, { mesh: CUBE, material: GREEN });
      }
    };
    const off = await play(false, 70, () => null, more);
    off.rig.dispose();
    rig = null;
    let before = 0, after = 0;
    const sizes = (f: number): Rig["meddle"] => {
      const inner = meddle(f);
      return (capacities, settings) => {
        const bytes = rig!.host!.memory.memory.buffer.byteLength;
        if (f === 29) before = bytes;
        inner?.(capacities, settings);
      };
    };
    const greenSources = new Map<Mesh, unknown>();
    const watch = (made: Rig): void => {
      more(made);
      const frame = made.engine.world.time.frameCount;
      if (frame === 45 || frame === 69) {
        if (frame === 69) after = made.host!.memory.memory.buffer.byteLength;
        for (const mesh of made.scene.meshes) if (mesh.name.startsWith("batch:cube") && (mesh as Mesh).material?.name.includes("green")) {
          const buffer = (mesh as Mesh).getVertexBuffer("world0")?.getBuffer();
          if (frame === 45) greenSources.set(mesh as Mesh, buffer);
          else if (greenSources.has(mesh as Mesh)) greenSources.set(mesh as Mesh, greenSources.get(mesh as Mesh) === buffer ? "kept" : "pointed again");
        }
      }
    };
    const on = await play(true, 70, sizes, watch);
    const tally = tallyOf();
    for (let f = 0; f < 70; f++) compare(`frame ${f + 1}`, off.shots[f]!, on.shots[f]!, tally);
    expect(tally.different.slice(0, 5)).toEqual([]);
    expect([...tally.relisted]).toEqual([]);
    expect(on.rig.refused).toBe(0);
    expect(on.rig.early, "every frame from the third listed by the core").toBe(68);
    expect(grew, "the memory's pages before frame 41's growth").toBeGreaterThan(0);
    expect(after, "the core's memory grew").toBeGreaterThan(before);
    expect([...greenSources.values()].includes("pointed again"), "a green source outgrew its buffers and was pointed at new ones").toBe(true);
    expect(warnings).toEqual([]);
  }, 120_000);

  it("lists a frame the core refused, and one whose list was cut short, whole in the feature, and draws from the core again the frame after", async () => {
    // Frames 2 to 8, the host's first: the test's feed leaves room for three instances, and the lists are cut short (a
    // capacity never goes down, so only a host's first frames can be short of room). Frames 31 to 33: it counts more
    // views than the frame has room for, and the core refuses the frame.
    const meddle = (f: number): Rig["meddle"] =>
      f < 8
        ? (capacities) => void (capacities.instances = 3)
        : f >= 30 && f < 33
          ? (capacities, settings) => void (settings.viewCount = capacities.views + 4)
          : null;
    const off = await play(false, 60);
    off.rig.dispose();
    rig = null;
    const on = await play(true, 60, meddle);
    const tally = tallyOf();
    for (let f = 0; f < 60; f++) compare(`frame ${f + 1}`, off.shots[f]!, on.shots[f]!, tally);
    expect(tally.different.slice(0, 5)).toEqual([]);
    // The one difference: in the first frame the feature lists again, every instance is new to its lists, and one that
    // moves has no motion there (what `MeshBatches` gives an instance it makes, R53); and none in the first frame drawn
    // from the core again, whose rows' previous matrices are of the last frame it planned, four frames back.
    expect([...tally.relisted]).toEqual(["frame 31", "frame 34"]);
    expect(on.rig.refused).toBe(0); // the feature ran them, and listed the frame itself
    // The lists change hands where the core's become whole and stop being: the feature's until frame 8, the core's
    // from 9, the feature's again from 31 to 33, the core's from 34. (The feature asked the core in every frame from 3.)
    expect(on.rig.early).toBe(58);
    expect(handovers(on.shots)).toEqual([1, 9, 31, 34]);
  }, 120_000);

  it("lists a frame in which a feed threw whole in the feature, with nothing the core's lists filled left in a source, says so once a feed, and draws from the core again the frame after", async () => {
    // Frames 21 and 22: the test's own feed (after the features') throws as the frame is prepared. Frames 41 and 42:
    // the batch feed's own walk throws out of its second fill, once that source is filled: two sources hold this
    // frame's lists and the walk is cut short. Frames 51 and 52: the test's feed throws after the batch feed applied
    // the frame's lists whole.
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fill = MeshBatches.prototype.fillCore;
    let walkThrows = false, fills = 0, filledBefore = 0;
    vi.spyOn(MeshBatches.prototype, "fillCore").mockImplementation(function (this: MeshBatches, ...args: Parameters<MeshBatches["fillCore"]>) {
      fill.apply(this, args);
      if (walkThrows && ++fills === 2) {
        filledBefore++;
        throw new Error("a fill that broke");
      }
    });
    const meddle = (f: number): Rig["meddle"] => {
      walkThrows = f === 40 || f === 41;
      fills = 0;
      rig!.afterPlan =
        f === 50 || f === 51
          ? () => {
              throw new Error("an apply that broke");
            }
          : null;
      return f === 20 || f === 21
        ? () => {
            throw new Error("a prepare that broke");
          }
        : null;
    };
    const off = await play(false, 60);
    off.rig.dispose();
    rig = null;
    const on = await play(true, 60, meddle);
    const tally = tallyOf();
    for (let f = 0; f < 60; f++) compare(`frame ${f + 1}`, off.shots[f]!, on.shots[f]!, tally);
    expect(tally.different.slice(0, 5)).toEqual([]);
    expect(filledBefore, "both walks threw after a source was filled").toBe(2);
    // The feature lists the frames that threw itself, and the core's lists draw again the frame after. After the throws
    // in `prepare` the core planned neither frame, so, as after refused frames, the first frame listed again and the
    // first drawn from the core again are the named difference; the core planned frames 41, 42, 51 and 52 (they threw
    // after `plan`), so frames 43 and 53 have their motion from the core's rows, and 41 and 51 the same as with the
    // switch off. (Frame 52 gives the engine every source again too: the batch feed filled them all from the core's
    // lists before the test's feed threw, and they are emptied for the feature's lists, as in frame 51.)
    expect(handovers(on.shots)).toEqual([1, 3, 21, 23, 41, 43, 51, 52, 53]);
    expect([...tally.relisted]).toEqual(["frame 21", "frame 23"]);
    expect(on.rig.early).toBe(58);
    // said once a feed that threw (the test's own feed threw twice over), in the engine's style
    expect(error.mock.calls.map(([message]) => String(message).slice(0, 6))).toEqual(["[myco]", "[myco]"]);
    expect(error.mock.calls.map((call) => String(call[call.length - 1]))).toEqual(["Error: a prepare that broke", "Error: a fill that broke"]);
  }, 120_000);

  it("gives a shadow map the casters the core listed as it is given the feature's: by cascade, the still ones and the moving ones apart", async () => {
    // What the shadow passes ask of the casters each frame: those inside a slab of the scene, all of them, the ones
    // standing still and the ones moving.
    const reach = slab(-2.5, 1.5);
    type Asked = Record<Casters, ReturnType<Rig["cascade"]>>;
    const watch = async (on: boolean): Promise<Asked[]> => {
      const asked: Asked[] = [];
      const played = await play(on, 60, () => null, (made) => asked.push({ all: made.cascade(1, 0, "all", reach), still: made.cascade(1, 1, "still", reach), moving: made.cascade(1, 2, "moving", reach) }));
      played.rig.dispose();
      rig = null;
      return asked;
    };
    const off = await watch(false), on = await watch(true);
    const flat = (asked: ReturnType<Rig["cascade"]>): string[] => [...asked.batches].flatMap(([id, listed]) => listed.map((world) => `${id} at ${world}`)).sort();
    let all = 0, still = 0, moving = 0;
    for (let f = 0; f < 60; f++) {
      const what = `frame ${f + 1}`;
      // every batch's casters source is the expander's, never a mesh a shadow map would draw whole
      expect([what, ...on[f]!.all.unclaimed]).toEqual([what]);
      expect([what, ...off[f]!.all.unclaimed]).toEqual([what]);
      // the same casters reach the slab, batch by batch
      expect(flat(on[f]!.all), `${what}: the casters inside the slab`).toEqual(flat(off[f]!.all));
      // and each is still or moving, never both or neither
      expect([...flat(on[f]!.still), ...flat(on[f]!.moving)].sort(), `${what}: still and moving casters are the casters`).toEqual(flat(on[f]!.all));
      all += flat(on[f]!.all).length;
      still += flat(on[f]!.still).length;
      moving += flat(on[f]!.moving).length;
    }
    expect(all).toBeGreaterThan(600);
    expect(moving).toBeGreaterThan(30);
    expect(still).toBeGreaterThan(moving);
    // Once the lists have been the core's for longer than a caster takes to settle, the two runs sort them alike, but
    // for one case, as R53's: an instance a moving renderer's new level brings is new to the feature's lists, which
    // sort it as still until it moves again; the core's row knows it moves.
    let sooner = 0, sorted = 0;
    for (let f = 30; f < 60; f++) {
      const ours = flat(on[f]!.moving), theirs = flat(off[f]!.moving), theirStill = flat(off[f]!.still);
      for (const caster of theirs) expect(ours, `frame ${f + 1}: a caster the feature sorts as moving`).toContain(caster);
      for (const caster of ours) {
        sorted++;
        if (theirs.includes(caster)) continue;
        sooner++;
        expect(theirStill, `frame ${f + 1}: a caster only the core's lists sort as moving`).toContain(caster);
      }
    }
    expect(sorted).toBeGreaterThan(30);
    expect(sooner).toBeLessThan(sorted / 5);
    expect(warnings).toEqual([]);
  }, 120_000);

  it("draws, in a pass the GPU culls, the meshes the feature draws there: none for a batch its view sees nothing of", async () => {
    // Cubes ahead of the view and rocks behind it. The GPU culls the view's pass, so the core lists the rocks there
    // too (unseen); the feature draws no mesh for them until the view turns, and none again once it has turned back.
    const turned = (key: string): VisibilityView =>
      makeView({ key, kind: "camera", position: [0, 0, 0], right: [-1, 0, 0], up: [0, 1, 0], forward: [0, 0, -1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion: false });
    const watch = async (on: boolean): Promise<{ frames: string[][]; early: number }> => {
      const made = (rig = await Rig.make(on, null, true));
      for (let i = 0; i < 6; i++) {
        const cube = GameObject.create(`cube-${i}`);
        cube.transform!.position.set(i - 3, 0, 6);
        cube.addBehavior(MeshRenderer, { mesh: CUBE, material: GREEN });
      }
      for (let i = 0; i < 5; i++) {
        const rock = GameObject.create(`rock-${i}`);
        rock.transform!.position.set(i - 2, 0, -8);
        rock.addBehavior(MeshRenderer, { mesh: ROCK, material: RED });
      }
      const eye = new TargetCamera("eye", Vector3.Zero(), made.scene);
      const frames: string[][] = [];
      const run = async (visibility: VisibilityView, count: number): Promise<void> => {
        const shots: Shot[] = [{ visibility, camera: eye }];
        const views: FeatureView[] = [{ view: viewFor(eye), camera: eye, visibility, result: null }];
        for (let f = 0; f < count; f++) {
          await made.step(views, shots);
          // and what a cascade over the whole scene is given, the rocks behind the view too: each batch's source there
          const cascade = made.cascade(1, 0, "all", slab(-10, 10));
          frames.push([...made.drawn(shots), ...[...cascade.batches].map(([id, listed]) => `a cascade's ${id}: ${listed.join(" ")}`).sort(), ...cascade.unclaimed.map((name) => `unclaimed ${name}`)]);
        }
      };
      await run(viewAt("a/camera", 0, 0), 2);
      await made.settleGpu();
      await run(viewAt("a/camera", 0, 0), 8); // frames 3 to 10: ahead
      await run(turned("a/camera"), 4); // 11 to 14: the rocks
      await run(viewAt("a/camera", 0, 0), 4); // 15 to 18: ahead again
      await run(viewAt("a/camera", 0, 0), 220); // past the seconds a source that draws nothing is kept
      await run(turned("a/camera"), 3); // 239 to 241
      const early = made.early;
      made.dispose();
      rig = null;
      return { frames, early };
    };
    const off = await watch(false), on = await watch(true);
    // (from the third frame: when the GPU's culling becomes ready in the first two is the event loop's to say)
    for (let f = 2; f < off.frames.length; f++) expect([f + 1, ...on.frames[f]!]).toEqual([f + 1, ...off.frames[f]!]);
    // What the scene covered: the GPU culls the pass (a source there is one instance to Babylon, whatever it draws),
    // the rocks' batch draws only while the view is turned to them, and the lists were the core's.
    const of = (frame: readonly string[], what: string): string[] => frame.filter((name) => name.includes(what));
    expect(of(on.frames[9]!, "a/camera material:materials/green")).toEqual(["batch:cube:a/camera material:materials/green.material.json ×1"]);
    expect([10, 12, 14, 16, 238, 240].map((f) => of(on.frames[f - 1]!, "batch:Rock").length)).toEqual([0, 1, 1, 0, 0, 1]);
    // the rocks cast all along, through a cascade's source the GPU culls
    expect(of(on.frames[9]!, "a cascade's Rock")).toEqual([expect.stringContaining("red.material.json: on the GPU")]);
    expect(on.frames.flat().filter((name) => name.startsWith("unclaimed"))).toEqual([]);
    expect(on.early).toBeGreaterThan(230);
    expect(warnings).toEqual([]);
  }, 120_000);

  it("gives the GPU's cull, with the switch on, the records it is given with it off: every culled draw of the seeded scene, 80 frames", async () => {
    type Culled = ReturnType<Rig["culledDraws"]>;
    let hidden: number[] = [];
    const watch = async (on: boolean): Promise<Culled[]> => {
      const seen: Culled[] = [];
      const played = await play(on, 80, () => null, (made) => seen.push(made.culledDraws()), true);
      const layered = GameObject.findObjectsOfType(MeshRenderer).filter((r) => r.node.layer === 3);
      expect(layered.length).toBe(1);
      const at = layered[0]!.node.transform!.position;
      hidden = [Math.fround(at.x), Math.fround(at.y), Math.fround(at.z)];
      played.rig.dispose();
      rig = null;
      return seen;
    };
    const off = await watch(false), on = await watch(true);
    let records = 0, moving = 0, noMotion = 0, fading = 0;
    // from the third frame: the GPU culls from there (`play`), and the lists are the core's
    for (let f = 2; f < 80; f++) {
      // One difference, which the picture does not show: the renderer on a layer the second view's camera does not
      // draw is among the feature's items there (Babylon leaves its source out of that camera), never the core's. It
      // is left out of both runs' draws (the engine's buffers compare it, in the test of every pass and batch).
      const shown = (draws: Culled): Culled => draws.map((draw) => draw.filter((r) => !(r.world[12] === hidden[0] && r.world[13] === hidden[1] && r.world[14] === hidden[2]))).filter((draw) => draw.length > 0);
      const what = `frame ${f + 1}`, ours = shown(on[f]!), theirs = shown(off[f]!);
      // the same draws, each of the same instances: matrices, scale-offsets, fades, boxes and occlusion
      expect([what, ...ours.map((draw) => draw.map((r) => r.key))]).toEqual([what, ...theirs.map((draw) => draw.map((r) => r.key))]);
      for (let d = 0; d < ours.length; d++)
        for (let i = 0; i < ours[d]!.length; i++) {
          const a = ours[d]![i]!, b = theirs[d]![i]!;
          records++;
          if (!b.previous.every((v, c) => v === b.world[c])) moving++;
          if (a.fade !== 0) fading++;
          if (a.previous.every((v, c) => v === b.previous[c])) continue;
          // R53, as the engine's own buffers have it: an instance new to the feature's lists has no motion there
          expect(b.previous, `${what}: a previous matrix only the switch-off run gives no motion`).toEqual(b.world);
          noMotion++;
        }
    }
    // What the scene covered: culled draws of the core's instances, moving ones and crossfading ones among them.
    expect(records).toBeGreaterThan(3000);
    expect(moving).toBeGreaterThan(300);
    expect(fading).toBeGreaterThan(300);
    expect(noMotion).toBeLessThan(moving / 10);
    expect(warnings).toEqual([]);
  }, 180_000);

  it("writes nothing to the GPU's cull in a frame where nothing changed, and one record for one instance that moved", async () => {
    const made = (rig = await Rig.make(true, null, true));
    made.submitting = true;
    const cubes: MeshRenderer[] = [];
    for (let i = 0; i < 40; i++) {
      const cube = GameObject.create(`cube-${i}`);
      cube.transform!.position.set((i % 8) - 4, 0, 4 + (i >> 3));
      cubes.push(cube.addBehavior(MeshRenderer, { mesh: CUBE, material: GREEN }));
    }
    const eye = new TargetCamera("eye", Vector3.Zero(), made.scene);
    const shots: Shot[] = [{ visibility: viewAt("a/camera", 0, 0), camera: eye }];
    const views: FeatureView[] = [{ view: viewFor(eye), camera: eye, visibility: shots[0]!.visibility, result: null }];
    for (let f = 0; f < 2; f++) await made.step(views, shots);
    await made.settleGpu();
    for (let f = 0; f < 6; f++) await made.step(views, shots);
    const instances = (): number[] => made.gpuWrites.filter((w) => w.label === "culling instances").map((w) => w.bytes);
    const items = (): number => made.gpuWrites.filter((w) => w.label === "culling items").length;
    expect(made.culledDraws().flat().length, "the cubes (and the yard's two) are culled on the GPU").toBe(42);

    // Nothing changes: nothing of the cull is written.
    made.gpuWrites.length = 0;
    for (let f = 0; f < 10; f++) made.frame(views, shots);
    expect([instances(), items()], "the cull's instances and items written in ten frames where nothing changed").toEqual([[], 0]);

    // One cube moves, in the middle of the range: the core's entry for it has its record written, no other, and no
    // item; the frame after, it stands still (its previous matrix is its matrix), once more; then nothing. (Each time
    // the feature's own record of the renderer is written too, one record apart from the core's: it is kept for a
    // frame the feature lists itself.)
    const record = 44 * 4;
    cubes[19]!.node.transform!.position.set(-1, 0.5, 6);
    made.gpuWrites.length = 0;
    made.frame(views, shots);
    expect([instances(), items()], "the frame it moved").toEqual([[record, record], 0]);
    made.gpuWrites.length = 0;
    made.frame(views, shots);
    expect([instances(), items()], "the frame after").toEqual([[record, record], 0]);
    made.gpuWrites.length = 0;
    made.frame(views, shots);
    expect([instances(), items()], "two frames after").toEqual([[], 0]);
    expect(made.early).toBeGreaterThan(10);
    expect(warnings).toEqual([]);
  }, 120_000);

  it("runs one core frame in every drawn frame, paused or running, through every combination of the switches, the host dropped and made again", async () => {
    // Each combination of the three switches, reached from all off and from another combination, drawn with the World
    // paused (an edit's redraw: frames with one number) and running; the host follows the switches as the renderer's
    // does (`follows`), or is kept while all are off, as in an engine that shares its device with the core. A drawn
    // frame runs exactly one `CoreHost.frame` while there is a host and a switch is on, whoever runs it, and none
    // otherwise. (The caster and cascade switches have no feed here: the host says once that they are not built.)
    const ran = vi.spyOn(CoreHost.prototype, "frame");
    const combos = [1, 0, 1, 3, 0, 3, 2, 0, 2, 6, 0, 6, 4, 0, 4, 5, 0, 5, 7, 0, 7, 3, 1, 5, 4, 6, 2, 7, 0];
    const set = (c: number): void => {
      Graphics.renderCore.extraction = (c & 1) !== 0;
      Graphics.renderCore.casterFeed = (c & 2) !== 0;
      Graphics.renderCore.cascades = (c & 4) !== 0;
    };
    for (const shared of [false, true]) {
      const made = (rig = await Rig.make(false));
      made.follows = true;
      made.shared = shared;
      for (let i = 0; i < 6; i++) {
        const cube = GameObject.create(`cube-${i}`);
        cube.transform!.position.set(i - 3, 0, 6);
        cube.addBehavior(MeshRenderer, { mesh: CUBE, material: i < 4 ? GREEN : RED });
      }
      const shots: Shot[] = [{ visibility: viewAt("a/camera", 0, 0), camera: null }];
      const views: FeatureView[] = [{ view: viewFor(null), camera: null, visibility: shots[0]!.visibility, result: null }];
      const wrong: string[] = [];
      let drawn = 0;
      for (const c of combos) {
        set(c);
        // paused, running, paused: the first paused frames have the number of the last frames of the combination before
        for (const paused of [true, true, true, false, true, true]) {
          made.paused = paused;
          const want = anySwitch() && made.host !== null ? 1 : 0;
          const before = ran.mock.calls.length;
          await made.step(views, shots);
          drawn++;
          const got = ran.mock.calls.length - before;
          if (got !== want) wrong.push(`${shared ? "shared" : "own"} device, switches ${c}, frame ${drawn} (${paused ? "paused" : "running"}): ${got} core frames, not ${want}`);
        }
      }
      expect(wrong.slice(0, 5)).toEqual([]);
      expect(made.early, "the mesh feature ran the core's frames of the frames it listed from the core's lists").toBeGreaterThan(40);
      made.dispose();
      rig = null;
    }
  }, 120_000);

  it("offers nothing to draw from with the switch off: no host, no core source, and the feature's own lists", async () => {
    const off = await play(false, 12);
    expect(off.rig.host).toBeNull();
    expect(off.shots.every((shot) => shot.sources.size > 0)).toBe(true);
    expect(handovers(off.shots)).toEqual([1]);
    // the feature offered no batch feed for its scene, and ran no frame of the core
    expect(coreFeedsOf(off.rig.scene).some((feed) => feed.part === "extraction")).toBe(false);
    expect(coreFramePlannedAt(off.rig.scene)).toBe(-1);
    expect(warnings).toEqual([]);
  }, 60_000);
});
