// ADR 0827, ADR 0829 (the proof's task P4b): the render core's batch lists against `MeshBatches`'. A `BabylonMeshes`
// feature on Babylon's NullEngine, driven as the renderer drives it (`sync`, `prepareViews`), and a core host made
// with the feeds of its scene, on the committed module. Each frame, for every view's pass and the casters', the
// instances `MeshBatches` lists in each batch, with the values it uploads, must be the core's range for the pass row
// the view feed matched, with the streams' values. Two differences were found, and the end of the test says what
// each is and holds it to that: the order inside a batch, and the previous matrix of an instance made while moving.
// Not covered here, for NullEngine has neither: passes the GPU culls (rows not seen are then listed) and views that
// draw clusters; the core's own tests have those clauses.
//
// **Both sides are read where the product reads them.** `MeshBatches`' side: the meshes `prepareViews`' drawing
// gives each view and the feature's `casters` (what the renderer lists), each thin source's instance count, and the
// bytes it gave the engine for each instance buffer (the engine's own buffer calls, which is what the GPU would
// hold). The core's side: the host's `batchRanges()` and `instanceStreams()` after `plan`, inside a feed's `apply`.
// A pass source is matched with a batch row by what both show of the draw: the model mesh, the material, the
// crossfade and lightmap buffers, whether it receives shadows, and the layer.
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
import { loadMeshes, type ModelMesh } from "../../scene/models";
import { Camera, LODGroup, MeshRenderer } from "../components";
import { DRAWABLE } from "../core/abi";
import { CoreHost } from "../core/CoreHost";
import type { CoreFeed } from "../core/feeds";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import type { VisibilityView } from "../visibility/types";
import { makeView } from "../visibility/views";
import { coreFeedsOf, coreMeshRowsOf, coreViewRowsOf, offerCoreFeed } from "./coreFeeds";
import type { CoreMeshRows } from "./coreMeshRows";
import type { CoreViewRows } from "./coreViewRows";
import type { FeatureView } from "./feature";
import { LIGHTMAP_ST_ATTRIBUTE } from "./lightmapPlugin";
import { LOD_FADE_ATTRIBUTE } from "./lodFade";
import { BabylonMaterialLibrary } from "./materialLibrary";
import type { DrawKey } from "./meshBatches";
import { BabylonMeshes } from "./meshes";
import { meshesInto, viewFor } from "./featureIds.testSupport";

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

/** One instance as either side has it. `previous` only where `MeshBatches` keeps previous matrices; `fade` and `st` only where the batch has them. */
interface Instance {
  world: number[];
  previous: number[] | null;
  fade: number | null;
  st: number[] | null;
}

/** One batch of one pass on one side. */
interface Listed {
  instances: Instance[];
  /** The core's side: each instance's `sort_id` and drawable row. */
  order?: { sortId: number; row: number }[];
}

/** What a comparison found, by kind. */
interface Tally {
  frames: number;
  passes: number;
  batches: number;
  instances: number;
  /** Instances compared in each batch, by its signature: what the scene covered. */
  covered: Map<string, number>;
  /** Instances whose crossfade value, lightmap rectangle and previous matrix were compared. */
  fades: number;
  partFades: number;
  rects: number;
  previousCompared: number;
  /** Instances whose previous matrix is not their matrix, on `MeshBatches`' side. */
  moving: number;
  /** Batches whose instances and values are the same and whose order is not. */
  reordered: string[];
  /** Instances equal in everything but the previous matrix. */
  previous: string[];
  /** Anything else. */
  different: string[];
}

describe("the render core's batch lists against MeshBatches' (ADR 0827, the proof's task P4b)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;
  let host: CoreHost;
  let rows: CoreMeshRows;
  let viewRows: CoreViewRows;
  let service: VisibilityService;
  let frames = 0;
  let rock: ModelMesh | undefined;
  let tree: ModelMesh | undefined;
  /** The floats last given to the engine for each of its buffers. */
  let uploads = new Map<unknown, Float32Array>();
  /** The core's lists as the last frame's feed read them, by pass row, then by the batch's signature. */
  let core = new Map<number, Map<string, Listed>>();
  let warnings: string[] = [];

  /** Keeps what the engine is given for each vertex buffer: what the GPU would hold. */
  const watchUploads = (): void => {
    const keep = (buffer: unknown, data: unknown, byteOffset = 0, byteLength?: number): void => {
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
  };

  beforeEach(async () => {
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
      }),
    );
    engine = await Engine.create({ headless: true });
    await SceneManager.load("scenes/yard.scene.json");
    // the models are loaded before the first frame: every renderer draws from frame 1
    [rock] = await loadMeshes(ROCK);
    [tree] = await loadMeshes(TREE);
    await loadMeshes(CUBE);
    nullEngine = new NullEngine();
    uploads = new Map();
    watchUploads();
    scene = new BabylonScene(nullEngine);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null } });
    // as the renderer does: the host runs the feeds its scene's features offered, then this one, which reads the lists
    core = new Map();
    // (the batch feed's part, as the adapter's own will be: it runs while the extraction switch is on)
    Graphics.renderCore.extraction = true;
    const reader: CoreFeed = { part: "extraction", prepare() {}, write() {}, apply: (host) => readCore(host), detach() {} };
    offerCoreFeed(scene, reader);
    // Without the adapter's own batch feed (task P5, `coreBatchFeed.ts`), which would have the batches draw from the
    // core's lists: here `MeshBatches` lists every frame itself, and the core's lists are held against its.
    host = await CoreHost.create(coreFeedsOf(scene).filter((feed) => feed.part !== "extraction" || feed === reader));
    rows = coreMeshRowsOf(scene)!;
    viewRows = coreViewRowsOf(scene)!;
    service = (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    GameObject.create("eye").addComponent(Camera).projection = "perspective";
    frames = 0;
  });
  afterEach(() => {
    host.dispose();
    Graphics.renderCore.extraction = false;
    Material._resetShared();
    feature.dispose();
    lib.dispose();
    scene.dispose();
    nullEngine.dispose();
    engine.dispose();
    setLodHost(null);
    Assets.clearSources();
    vi.restoreAllMocks();
  });

  const materialIds = new Map<unknown, number>();
  const materialId = (material: unknown): number => materialIds.get(material) ?? materialIds.set(material, materialIds.size + 1).get(material)!;
  /** What a draw shows of itself on both sides: enough to tell every batch of these scenes from every other. */
  const signature = (name: string, vertices: number, indices: number, material: unknown, fades: boolean, lightmapped: boolean, receives: boolean, layerMask: number): string =>
    `${name}/${vertices}v/${indices / 3}t material ${materialId(material)}${fades ? " fading" : ""}${lightmapped ? " lightmapped" : ""}${receives ? "" : " no-receive"} layers ${layerMask.toString(2)}`;
  const signatureOfKey = (key: DrawKey): string =>
    signature(key.src.name, key.src.data.positions.length / 3, key.src.data.indices.length, key.material, !!key.fade, !!key.lightmap, key.receiveShadows, (1 << (key.layer ?? 0)) >>> 0);
  const signatureOfSource = (mesh: Mesh): string =>
    signature(mesh.name.slice("batch:".length, mesh.name.lastIndexOf(":")), mesh.getTotalVertices(), mesh.getTotalIndices(), mesh.material, !!mesh.getVertexBuffer(LOD_FADE_ATTRIBUTE), !!mesh.getVertexBuffer(LIGHTMAP_ST_ATTRIBUTE), mesh.receiveShadows, mesh.layerMask >>> 0);

  /** The core's lists, read where the adapter will: after `plan`, from the host. */
  const readCore = (host: CoreHost): void => {
    core = new Map();
    const ranges = host.batchRanges(), streams = host.instanceStreams(), sortIds = host.table(DRAWABLE).sortId;
    const { instWorld, instPrev, instFade, instSt, instRow } = streams.columns;
    for (let r = 0; r < ranges.count; r++) {
      const pass = ranges.columns.pass[r]!, batch = ranges.columns.batch[r]!, first = ranges.columns.first[r]!, count = ranges.columns.count[r]!;
      expect(first + count, "a range inside the streams").toBeLessThanOrEqual(streams.count);
      const key = rows.batchKey(batch);
      expect(key, `batch row ${batch} of a range is a batch of the mesh feed's`).not.toBeNull();
      const listed: Listed = { instances: [], order: [] };
      for (let i = first; i < first + count; i++) {
        listed.instances.push({
          world: [...instWorld.subarray(i * 16, i * 16 + 16)],
          previous: [...instPrev.subarray(i * 16, i * 16 + 16)],
          fade: key!.fade ? instFade[i]! : null,
          st: key!.lightmap ? [...instSt.subarray(i * 4, i * 4 + 4)] : null,
        });
        listed.order!.push({ sortId: sortIds[instRow[i]!]!, row: instRow[i]! });
      }
      let of = core.get(pass);
      if (!of) core.set(pass, (of = new Map()));
      const id = signatureOfKey(key!);
      expect(of.has(id), `pass ${pass}: two batch rows that look the same (${id})`).toBe(false);
      of.set(id, listed);
    }
  };

  /** What the engine holds of a source's instance buffer, or null when it has none of that kind. */
  const uploaded = (mesh: Mesh, kind: string): Float32Array | null => {
    const buffer = mesh.getVertexBuffer(kind);
    return buffer ? (uploads.get(buffer.getBuffer()) ?? null) : null;
  };

  /** What `MeshBatches` lists for one pass: each thin source that draws, by signature. */
  const readPass = (meshes: readonly AbstractMesh[], layerMask: number | null, what: string): Map<string, Listed> => {
    const out = new Map<string, Listed>();
    for (const drawn of meshes) {
      const mesh = drawn as Mesh;
      const count = mesh.thinInstanceCount;
      // a mesh that is not a thin batch's source draws itself: the core's rows have no batch for it, and list nothing
      if (!mesh.hasThinInstances || !mesh.name.startsWith("batch:")) continue;
      // Babylon draws a mesh in a camera's view when their layers meet (the pass row's mask, `coreViewRows.ts`)
      if (layerMask !== null && (mesh.layerMask & layerMask) === 0) continue;
      if (count === 0) continue;
      const world = uploaded(mesh, "world0"), previous = uploaded(mesh, "previousWorld0"), fades = uploaded(mesh, LOD_FADE_ATTRIBUTE), sts = uploaded(mesh, LIGHTMAP_ST_ATTRIBUTE);
      expect(world, `${what}: ${mesh.name} gave the engine its matrices`).not.toBeNull();
      const listed: Listed = { instances: [] };
      for (let i = 0; i < count; i++) {
        listed.instances.push({
          world: [...world!.subarray(i * 16, i * 16 + 16)],
          previous: previous ? [...previous.subarray(i * 16, i * 16 + 16)] : null,
          fade: fades ? fades[i]! : null,
          st: sts ? [...sts.subarray(i * 4, i * 4 + 4)] : null,
        });
      }
      const id = signatureOfSource(mesh);
      expect(out.has(id), `${what}: two sources that look the same (${id})`).toBe(false);
      out.set(id, listed);
    }
    return out;
  };

  const same = (a: readonly number[] | null, b: readonly number[] | null): boolean => a === null || b === null || (a.length === b.length && a.every((x, i) => x === b[i]));
  /** Everything of an instance but its previous matrix. */
  const sameBut = (a: Instance, b: Instance): boolean => same(a.world, b.world) && a.fade === b.fade && (a.st === null) === (b.st === null) && same(a.st, b.st);
  const text = (i: Instance): string => `${i.world.join(",")}|${i.fade}|${i.st?.join(",")}`;

  /** One pass on both sides. */
  const comparePass = (what: string, theirs: Map<string, Listed>, ours: Map<string, Listed> | undefined, tally: Tally): void => {
    tally.passes++;
    const mine = ours ?? new Map<string, Listed>();
    for (const id of mine.keys()) if (!theirs.has(id)) tally.different.push(`${what}: the core lists ${mine.get(id)!.instances.length} in ${id}, MeshBatches none`);
    for (const [id, listed] of theirs) {
      const got = mine.get(id);
      if (!got) {
        tally.different.push(`${what}: MeshBatches lists ${listed.instances.length} in ${id}, the core none`);
        continue;
      }
      tally.batches++;
      tally.instances += listed.instances.length;
      const kind = what.includes("casters") ? `casters: ${id}` : id;
      tally.covered.set(kind, (tally.covered.get(kind) ?? 0) + listed.instances.length);
      for (const instance of listed.instances) {
        if (instance.fade !== null) tally.fades++;
        if (instance.fade !== null && instance.fade !== 0) tally.partFades++;
        if (instance.st !== null) tally.rects++;
        if (instance.previous !== null) tally.previousCompared++;
        if (instance.previous !== null && !same(instance.previous, instance.world)) tally.moving++;
      }
      // the core's own order: ascending `sort_id`, then row
      const order = got.order!;
      for (let i = 1; i < order.length; i++) {
        const a = order[i - 1]!, b = order[i]!;
        expect(a.sortId < b.sortId || (a.sortId === b.sortId && a.row <= b.row), `${what}, ${id}: the core's order is ascending sort_id`).toBe(true);
      }
      if (got.instances.length !== listed.instances.length) {
        tally.different.push(`${what}, ${id}: MeshBatches lists ${listed.instances.length}, the core ${got.instances.length}`);
        continue;
      }
      let ordered = got.instances;
      if (!listed.instances.every((instance, i) => sameBut(instance, got.instances[i]!))) {
        // the same instances in another order?
        const left = [...got.instances];
        const matched: Instance[] = [];
        for (const instance of listed.instances) {
          const at = left.findIndex((other) => sameBut(instance, other));
          if (at < 0) break;
          matched.push(left.splice(at, 1)[0]!);
        }
        if (matched.length !== listed.instances.length) {
          tally.different.push(`${what}, ${id}: the instances differ\n  MeshBatches: ${listed.instances.map(text).join("\n               ")}\n  the core:    ${got.instances.map(text).join("\n               ")}`);
          continue;
        }
        tally.reordered.push(`${what}, ${id}: ${listed.instances.length} instances`);
        ordered = matched;
      }
      listed.instances.forEach((instance, i) => {
        if (same(instance.previous, ordered[i]!.previous)) return;
        const line = `${what}, ${id}, instance ${i}: previous ${instance.previous!.slice(12, 15)} in MeshBatches, ${ordered[i]!.previous!.slice(12, 15)} in the core (now ${instance.world.slice(12, 15)})`;
        // Finding 2 is only this: `MeshBatches` gives the instance no motion (its previous matrix is its matrix)
        if (same(instance.previous, instance.world)) tally.previous.push(line);
        else tally.different.push(line);
      });
    }
  };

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
  /** A view at (x, 0, z) looking along +Z with a 90° field of view, 1080 pixels square. */
  const viewAt = (key: string, x: number, z: number): VisibilityView =>
    makeView({ key, kind: "camera", position: [x, 0, z], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion: false });

  /** One frame as the renderer runs it, then both sides of every pass compared. */
  const frame = (views: readonly { visibility: VisibilityView; camera: TargetCamera | null }[], tally: Tally): void => {
    engine.step(1 / 60);
    feature.sync(engine.world);
    const listed: FeatureView[] = views.map((v) => ({ view: viewFor(v.camera), camera: v.camera, visibility: v.visibility, result: service.select(v.visibility) }));
    const drawing = feature.prepareViews(listed, listed[0]!.result)!;
    expect(drawing).not.toBeNull();
    frames++;
    const summary = host.frame({ frame: frames, dt: 1 / 60, time: frames / 60, origin: [0, 0, 0] });
    expect(summary.refused, "the core ran the frame").toBe(false);
    tally.frames++;
    const seen = new Set<number>();
    views.forEach((v, k) => {
      const meshes: AbstractMesh[] = [];
      drawing.meshes(k, meshesInto(meshes));
      const pass = viewRows.passRowOf(v.visibility.key);
      expect(pass, `view ${v.visibility.key} has a pass row`).toBeGreaterThanOrEqual(0);
      seen.add(pass);
      const what = `frame ${frames}, view ${v.visibility.key}`;
      comparePass(what, readPass(meshes, v.camera ? v.camera.layerMask >>> 0 : null, what), core.get(pass), tally);
    });
    const casters: AbstractMesh[] = [];
    feature.casters(meshesInto(casters));
    const pass = viewRows.castersPass;
    expect(pass, "the casters have a pass row").toBeGreaterThanOrEqual(0);
    seen.add(pass);
    comparePass(`frame ${frames}, casters`, readPass(casters, null, `frame ${frames}, casters`), core.get(pass), tally);
    for (const other of core.keys()) expect(seen.has(other), `the core's ranges of pass ${other} are a pass of this frame`).toBe(true);
  };

  const tallyOf = (): Tally => ({ frames: 0, passes: 0, batches: 0, instances: 0, covered: new Map(), fades: 0, partFades: 0, rects: 0, previousCompared: 0, moving: 0, reordered: [], previous: [], different: [] });

  it("lists what MeshBatches lists, in each pass and batch, with the values it uploads, as the views move through a seeded scene", () => {
    // Previous matrices are kept only while something needs them (TAA, motion blur): on, so they are compared.
    scene.needsPreviousWorldMatrices = true;
    let seed = 7;
    const next = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;

    // Instanced meshes sharing batches: rocks, trees (with an impostor level) and cubes (fewer levels than their
    // group) in level-of-detail groups at seeded places; plain cubes outside any group; some do not cast, in their
    // own material; one layer the second view does not draw.
    const members: MeshRenderer[] = [];
    for (let g = 0; g < 14; g++) {
      const x = (next() - 0.5) * 8, z = 1 + next() * 14;
      const kind = g % 4;
      // a tree's group has a level for each of its meshes' and one more, which is its impostor's
      const levels = kind === 1 || kind === 2 ? [0.5, 0.25, 0.12, 0.06, 0.03].slice(0, tree!.lods!.impostor!.level + 1) : [0.5, 0.2, 0.05];
      members.push(
        ...group(
          `group-${g}`,
          x,
          z,
          levels,
          kind === 0 ? [{ mesh: ROCK }, { mesh: CUBE, material: GREEN }] : kind === 1 ? [{ mesh: TREE }] : kind === 2 ? [{ mesh: ROCK }, { mesh: TREE }] : [{ mesh: ROCK, material: RED, castShadows: false }],
        ),
      );
    }
    // a rock has more levels than the groups of three (its last are never drawn there), a cube fewer (one, drawn at all)
    expect(rock!.lods!.levels.length).toBeGreaterThan(3);
    expect(tree!.lods!.impostor!.level).toBe(tree!.lods!.levels.length);
    const loose: MeshRenderer[] = [];
    for (let i = 0; i < 6; i++) {
      const cube = GameObject.create(`loose-${i}`);
      cube.transform!.position.set((next() - 0.5) * 10, 0, 2 + next() * 10);
      if (i === 4) cube.layer = 3;
      loose.push(cube.addBehavior(MeshRenderer, { mesh: CUBE, material: i < 4 ? GREEN : undefined }));
    }
    const wanderer = loose[1]!.node;
    // a group that moves every frame, through its levels: its members change level, and crossfade, while they move
    const runners = group("runner", -1, 3, [0.5, 0.25, 0.12, 0.06, 0.03], [{ mesh: ROCK }, { mesh: TREE }]);
    const runner = runners[0]!.node.parent!;

    // Two views: the first walks into the scene and back, so groups change level and crossfade; the second sways
    // to one side, so it crossfades the same rows at other times, and its camera does not draw layer 3.
    const side = new TargetCamera("side", new Vector3(3, 0, -2), scene);
    side.layerMask = 0x0fffffff & ~(1 << 3);
    const tally = tallyOf();
    for (let f = 0; f < 80; f++) {
      const z = f < 40 ? -3 + f * 0.2 : 5 - (f - 40) * 0.25;
      // some renderers move every frame; one is disabled for a while; one is destroyed and one made late
      wanderer.transform!.position.set(Math.sin(f * 0.3) * 3, 0, 6);
      runner.transform!.position.set(-1, 0, 6 + 5 * Math.sin(f * 0.17));
      if (f === 20) members[3]!.enabled = false;
      if (f === 45) members[3]!.enabled = true;
      if (f === 30) {
        GameObject.destroy(loose[2]!.node);
        feature.release(loose[2]!); // as the renderer's feature set does for a destroyed component
      }
      if (f === 50) {
        const late = GameObject.create("late");
        late.transform!.position.set(1, 0, 7);
        late.addBehavior(MeshRenderer, { mesh: CUBE, material: GREEN });
      }
      frame(
        [
          { visibility: viewAt("a/camera", 0, z), camera: null },
          { visibility: viewAt("b/camera", 3, -2 + 3 * Math.sin(f * 0.11)), camera: side },
        ],
        tally,
      );
    }
    // Every pass and batch held the same instances with the same values on both sides.
    expect(tally.different.slice(0, 5)).toEqual([]);
    expect(warnings).toEqual([]);
    expect(host.diagnostics().staleWrites).toBe(0);
    expect(host.diagnostics().createRefused).toBe(0);

    // What the scene covered: every frame's two view passes and the casters', and each thing it was seeded with.
    expect(tally.frames).toBe(80);
    expect(tally.passes).toBe(240);
    expect(tally.instances).toBeGreaterThan(6000);
    expect(tally.partFades, "crossfades in progress").toBeGreaterThan(2000);
    expect(tally.rects, "lightmap rectangles").toBe(480);
    expect(tally.moving, "instances that moved").toBeGreaterThan(700);
    const covered = [...tally.covered.keys()];
    for (const needed of ["Rock/", "Tree/", "cube/", "Impostor/", " fading", " lightmapped", "layers 1000", "casters: Rock/", "casters: Tree/", "casters: cube/"])
      expect(covered.some((id) => id.includes(needed)), `a batch of ${needed} was compared`).toBe(true);
    // an impostor never casts: the casters draw the model's last mesh level in its place
    expect(covered.some((id) => id.startsWith("casters: Impostor/"))).toBe(false);

    // The two differences found (the build report names them; neither is in the instances or their own values):
    // 1. The order inside a batch. `MeshBatches` lists a batch's instances in the order its drawables were made (one a
    //    renderer mesh and level, made when that level is first drawn, and one a view for each side of a crossfade);
    //    the core lists them by the row's `sort_id` (the design's section 3.2), which the mesh feed numbers in the order
    //    the rows were made. Where the two orders differ the instances are still the same ones (compared above, each
    //    against its own), and the core's are in ascending `sort_id` (checked for every range).
    expect(tally.reordered.length, "batches whose order is MeshBatches' drawables' and not the rows'").toBeGreaterThan(0);
    // 2. The previous matrix of an instance `MeshBatches` made this frame for a renderer that is moving (a level it
    //    had not drawn, or a crossfade's side): `MeshBatches` gives it its matrix, so it has no motion for one frame;
    //    the core gives the row's matrix of the last frame. Nothing else differs in a previous matrix.
    expect(tally.previous.length, "instances MeshBatches gives no motion in the frame it makes them").toBeGreaterThan(0);
    expect(tally.previous.length).toBeLessThan(tally.moving / 10);
  });
});
