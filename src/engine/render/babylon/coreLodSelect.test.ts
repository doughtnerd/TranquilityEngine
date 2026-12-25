// Task B23: the core's LOD selection feeds its lists. A `BabylonMeshes` feature on Babylon's NullEngine, driven as the
// renderer drives it, and a core host made with the feeds of its scene, on the committed module, as `batchOracle.test.ts`
// does. The view rows' writer gives the core the visibility service's groups (table 19) and the views' parameters
// (table 20) and asks for `LOD_SELECT`; the mesh rows name each drawable's group. A feed written after the scene's
// overwrites the levels, crossfades and caster levels the view feed gave the core (`ViewInputs`) with culled and
// unfaded ones, so the lists can only be right if the core selected the levels itself: each frame of a seeded walk,
// for every view's pass and the casters', the instances `MeshBatches` lists (from `VisibilityService`'s selection)
// must be the core's, with the same crossfade values. The walk has hysteresis (views walk in and back out), crossfades,
// a view that keeps nothing from frame to frame, one that takes its main view's levels one level coarser, and groups
// changed while it runs (their levels, size, forced level, place), which must be selected anew the frame they change.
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
import { DRAWABLE, LOD_GROUP, LOD_GROUP_FLAGS, VIEW_INPUTS, VIEW_PARAMS } from "../core/abi";
import { CoreHost } from "../core/CoreHost";
import type { CoreFeed } from "../core/feeds";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import { LOD_CULLED, type VisibilityResult, type VisibilityView } from "../visibility/types";
import { makeView } from "../visibility/views";
import { coreFeedsOf, coreMeshRowsOf, coreViewRowsOf, offerCoreFeed } from "./coreFeeds";
import type { CoreMeshRows } from "./coreMeshRows";
import type { CoreViewRows } from "./coreViewRows";
import type { FeatureView } from "./feature";
import { meshesInto, viewFor } from "./featureIds.testSupport";
import { LOD_FADE_ATTRIBUTE } from "./lodFade";
import { BabylonMaterialLibrary } from "./materialLibrary";
import type { DrawKey } from "./meshBatches";
import { BabylonMeshes } from "./meshes";

/** A bumpy sphere as an OBJ: a model the import pipeline gives levels. */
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
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const IMPOSTOR = { layout: "hemisphere", frames: 16, resolution: 2048 };
const EMPTY = { format: "myco.scene@5", nodes: [] };

/** A pass as either side lists it: by batch signature, each instance's matrix and crossfade value, sorted. */
type Listed = Map<string, string[]>;

describe("the core's LOD selection feeds the lists (task B23)", () => {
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
  let tree: ModelMesh | undefined;
  let uploads = new Map<unknown, Float32Array>();
  let core = new Map<number, Listed>();
  let warnings: string[] = [];
  /** Whether the feed after the scene's spoils the view inputs' levels, and what the last frame's apply saw. */
  let spoil = true;
  /** Whether the feed after the scene's throws as the frame is prepared (the core then runs no frame). */
  let throwing = false;
  let seen = { lodGroups: 0, groupRows: 0, params: [] as { fovY: number; lodParent: number; layerMask: number }[] };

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

  const materialIds = new Map<unknown, number>();
  const materialId = (material: unknown): number => materialIds.get(material) ?? materialIds.set(material, materialIds.size + 1).get(material)!;
  const signature = (name: string, vertices: number, indices: number, material: unknown, fades: boolean, layerMask: number): string =>
    `${name}/${vertices}v/${indices / 3}t material ${materialId(material)}${fades ? " fading" : ""} layers ${layerMask.toString(2)}`;
  const signatureOfKey = (key: DrawKey): string => signature(key.src.name, key.src.data.positions.length / 3, key.src.data.indices.length, key.material, !!key.fade, (1 << (key.layer ?? 0)) >>> 0);
  const signatureOfSource = (mesh: Mesh): string =>
    signature(mesh.name.slice("batch:".length, mesh.name.lastIndexOf(":")), mesh.getTotalVertices(), mesh.getTotalIndices(), mesh.material, !!mesh.getVertexBuffer(LOD_FADE_ATTRIBUTE), mesh.layerMask >>> 0);
  const instance = (world: Float32Array, fade: number | null): string => `${[...world].join(",")}|${fade}`;
  const add = (listed: Listed, id: string, entry: string): void => {
    const of = listed.get(id);
    if (of) of.push(entry);
    else listed.set(id, [entry]);
  };

  /** The feed written after the scene's: spoils the levels the view feed gave, and reads the lists after `plan`. */
  const reader: CoreFeed = {
    part: "extraction",
    prepare() {
      if (throwing) throw new Error("a prepare that broke");
    },
    write(host) {
      if (!spoil) return;
      const inputs = host.table(VIEW_INPUTS);
      inputs.levels.fill(LOD_CULLED);
      inputs.fadeLevels.fill(LOD_CULLED);
      inputs.casterLevels.fill(LOD_CULLED);
      inputs.fade.fill(0);
    },
    apply(host) {
      core = new Map();
      const ranges = host.batchRanges(), streams = host.instanceStreams();
      const { instWorld, instFade } = streams.columns;
      for (let r = 0; r < ranges.count; r++) {
        const pass = ranges.columns.pass[r]!, batch = ranges.columns.batch[r]!, first = ranges.columns.first[r]!, count = ranges.columns.count[r]!;
        const key = rows.batchKey(batch);
        expect(key, `batch row ${batch} of a range is a batch of the mesh feed's`).not.toBeNull();
        let of = core.get(pass);
        if (!of) core.set(pass, (of = new Map()));
        for (let i = first; i < first + count; i++) add(of, signatureOfKey(key!), instance(instWorld.subarray(i * 16, i * 16 + 16), key!.fade ? instFade[i]! : null));
      }
      const groups = host.table(LOD_GROUP), params = host.table(VIEW_PARAMS);
      seen = { lodGroups: 0, groupRows: 0, params: [] };
      for (let row = 1; row < groups.flags.length; row++) if (groups.flags[row]! & LOD_GROUP_FLAGS.LIVE) seen.groupRows++;
      const drawables = host.table(DRAWABLE).lodGroup;
      for (let row = 1; row < drawables.length; row++) if (drawables[row]! !== 0) seen.lodGroups++;
      for (let row = 0; row < 4; row++) seen.params.push({ fovY: params.fovY[row]!, lodParent: params.lodParent[row]!, layerMask: params.layerMask[row]! });
    },
    detach() {},
  };

  beforeEach(async () => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    Assets.clearSources();
    warnings = [];
    vi.spyOn(console, "warn").mockImplementation((...args) => void warnings.push(args.join(" ")));
    Assets.addSource(
      Assets.fromObject({
        "scenes/empty.scene.json": EMPTY,
        "models/rock.obj": `data:text/plain;base64,${Buffer.from(bumpyObj()).toString("base64")}`,
        "models/rock.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS },
        "models/tree.obj": `data:text/plain;base64,${Buffer.from(bumpyObj(12, 16).replace("o Rock", "o Tree")).toString("base64")}`,
        "models/tree.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS, impostor: IMPOSTOR },
        "models/tree.obj.impostor.json": { ...IMPOSTOR, center: [0, 0, 0], radius: 0.6, roughness: 0.7, metallic: 0, key: "" },
        "models/tree.obj.impostor.color.png": PNG,
        "models/tree.obj.impostor.normal.png": PNG,
        "materials/green.material.json": { format: "myco.material@1", color: "#00ff00" },
      }),
    );
    engine = await Engine.create({ headless: true });
    await SceneManager.load("scenes/empty.scene.json");
    await loadMeshes(ROCK);
    [tree] = await loadMeshes(TREE);
    await loadMeshes(CUBE);
    nullEngine = new NullEngine();
    uploads = new Map();
    watchUploads();
    scene = new BabylonScene(nullEngine);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null } });
    core = new Map();
    spoil = true;
    throwing = false;
    Graphics.renderCore.extraction = true;
    offerCoreFeed(scene, reader);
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

  /** What `MeshBatches` lists for one pass: each thin source that draws, by signature. */
  const readPass = (meshes: readonly AbstractMesh[], layerMask: number | null): Listed => {
    const out: Listed = new Map();
    for (const drawn of meshes) {
      const mesh = drawn as Mesh;
      const count = mesh.thinInstanceCount;
      if (!mesh.hasThinInstances || !mesh.name.startsWith("batch:") || count === 0) continue;
      if (layerMask !== null && (mesh.layerMask & layerMask) === 0) continue;
      const world = uploads.get(mesh.getVertexBuffer("world0")!.getBuffer())!;
      const fadeBuffer = mesh.getVertexBuffer(LOD_FADE_ATTRIBUTE);
      const fades = fadeBuffer ? uploads.get(fadeBuffer.getBuffer())! : null;
      for (let i = 0; i < count; i++) add(out, signatureOfSource(mesh), instance(world.subarray(i * 16, i * 16 + 16), fades ? fades[i]! : null));
    }
    return out;
  };

  /** Differences between one pass's two sides (order inside a batch aside: `batchOracle.test.ts` holds that). */
  const differences = (what: string, theirs: Listed, ours: Listed | undefined): string[] => {
    const out: string[] = [];
    const mine = ours ?? new Map<string, string[]>();
    for (const id of new Set([...theirs.keys(), ...mine.keys()])) {
      const a = [...(theirs.get(id) ?? [])].sort(), b = [...(mine.get(id) ?? [])].sort();
      if (a.length !== b.length || a.some((x, i) => x !== b[i]!)) out.push(`${what}, ${id}: MeshBatches lists ${a.length}, the core ${b.length}${a.length === b.length ? " (other values)" : ""}`);
    }
    return out;
  };

  interface Tally {
    frames: number;
    instances: number;
    fading: number;
    different: string[];
  }
  const tallyOf = (): Tally => ({ frames: 0, instances: 0, fading: 0, different: [] });

  interface Listing {
    visibility: VisibilityView;
    camera: TargetCamera | null;
    /** Index of an earlier listing whose result is this view's parent (`levelsFrom: "parent"`). */
    parent?: number;
  }

  /** One frame as the renderer runs it, then both sides of every pass compared. */
  const frame = (views: readonly Listing[], tally: Tally): void => {
    engine.step(1 / 60);
    feature.sync(engine.world);
    const results: VisibilityResult[] = [];
    const listed: FeatureView[] = views.map((v) => {
      const result = service.select(v.visibility, v.parent === undefined ? null : results[v.parent]!);
      results.push(result);
      return { view: viewFor(v.camera), camera: v.camera, visibility: v.visibility, result };
    });
    const drawing = feature.prepareViews(listed, listed[0]!.result)!;
    frames++;
    const summary = host.frame({ frame: frames, dt: 1 / 60, time: frames / 60, origin: [0, 0, 0] });
    if (throwing) {
      // the frame is drawn without the core: nothing of its to compare
      expect(summary.refused).toBe(true);
      return;
    }
    expect(summary.refused, "the core ran the frame").toBe(false);
    tally.frames++;
    const compare = (what: string, theirs: Listed, pass: number): void => {
      expect(pass, `${what} has a pass row`).toBeGreaterThanOrEqual(0);
      for (const list of theirs.values()) {
        tally.instances += list.length;
        tally.fading += list.filter((entry) => !entry.endsWith("|null") && !entry.endsWith("|0")).length;
      }
      tally.different.push(...differences(what, theirs, core.get(pass)));
    };
    views.forEach((v, k) => {
      const meshes: AbstractMesh[] = [];
      drawing.meshes(k, meshesInto(meshes));
      compare(`frame ${frames}, view ${v.visibility.key}`, readPass(meshes, v.camera ? v.camera.layerMask >>> 0 : null), viewRows.passRowOf(v.visibility.key));
    });
    const casters: AbstractMesh[] = [];
    feature.casters(meshesInto(casters));
    compare(`frame ${frames}, casters`, readPass(casters, null), viewRows.castersPass);
  };

  /** A group at (x, 0, z) whose levels stop at the screen heights `levels`, and its renderers. */
  const group = (name: string, x: number, z: number, levels: readonly number[], meshes: readonly { mesh: string; material?: string }[]): LODGroup => {
    const parent = GameObject.create(name);
    parent.transform!.position.set(x, 0, z);
    const g = parent.addComponent(LODGroup);
    g.levels = [...levels];
    g.size = 1;
    meshes.forEach((m, i) => {
      const child = GameObject.create(`${name}-${i}`, { parent });
      child.transform!.position.set(i * 0.25, 0, 0);
      child.addBehavior(MeshRenderer, m);
    });
    return g;
  };
  /** A view at (x, 0, z) looking along +Z with a 90° field of view, 1080 pixels square; `follows` takes its parent's levels, one coarser. */
  const viewAt = (key: string, x: number, z: number, more: Partial<Parameters<typeof makeView>[0]> = {}, follows = false): VisibilityView => {
    const v = makeView({ key, kind: "camera", position: [x, 0, z], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion: false, ...more });
    return follows ? { ...v, levelsFrom: "parent", levelOffset: 1 } : v;
  };

  /** A seeded scene of LOD groups and loose cubes: the groups, and the one that runs back and forth. */
  const seed = (): { groups: LODGroup[]; runner: LODGroup } => {
    let s = 11;
    const next = (): number => (s = (s * 16807) % 2147483647) / 2147483647;
    const groups: LODGroup[] = [];
    const treeLevels = [0.5, 0.25, 0.12, 0.06, 0.03].slice(0, tree!.lods!.impostor!.level + 1);
    for (let g = 0; g < 12; g++) {
      const kind = g % 3;
      groups.push(group(`group-${g}`, (next() - 0.5) * 8, 1 + next() * 14, kind === 1 ? treeLevels : [0.5, 0.2, 0.05], kind === 0 ? [{ mesh: ROCK }, { mesh: CUBE, material: GREEN }] : kind === 1 ? [{ mesh: TREE }] : [{ mesh: ROCK }]));
    }
    for (let i = 0; i < 4; i++) {
      const cube = GameObject.create(`loose-${i}`);
      cube.transform!.position.set((next() - 0.5) * 10, 0, 2 + next() * 10);
      cube.addBehavior(MeshRenderer, { mesh: CUBE, material: GREEN });
    }
    const runner = group("runner", -1, 3, treeLevels, [{ mesh: ROCK }, { mesh: TREE }]);
    return { groups, runner };
  };

  it("lists the levels and crossfades VisibilityService selects for every view, the core selecting them itself, a changed group anew the frame it changes", () => {
    const { groups, runner } = seed();
    const side = new TargetCamera("side", new Vector3(3, 0, -2), scene);
    const tally = tallyOf();
    /** Frames at which the lists differ only after a group changed (none may). */
    const changedAt: number[] = [];
    for (let f = 0; f < 90; f++) {
      // a view walks in and back out (hysteresis on the way back); the runner moves through its levels, crossfading
      const z = f < 45 ? -3 + f * 0.2 : 6 - (f - 45) * 0.25;
      runner.node.transform!.position.set(-1, 0, 6 + 5 * Math.sin(f * 0.17));
      // groups changed while the walk runs: each must be selected anew the frame it changes
      if (f === 20) groups[0]!.levels = [0.9, 0.6, 0.3];
      if (f === 30) groups[1]!.forceLevel = 2;
      if (f === 40) groups[1]!.forceLevel = -1;
      if (f === 50) groups[2]!.size = 4;
      if (f === 60) groups[3]!.node.transform!.position.set(0, 0, 30);
      if (f === 70) groups[4]!.fadeDuration = 0;
      const before = tally.different.length;
      frame(
        [
          { visibility: viewAt("a/camera", 0, z), camera: null },
          { visibility: viewAt("b/camera", 3, -2 + 3 * Math.sin(f * 0.11)), camera: side },
          // a view that keeps no hysteresis and no fade (a probe's face, a thumbnail)
          { visibility: viewAt("c/probe", 1, z + 2, { kind: "probe", persistent: false }), camera: null },
          // a mirrored view that takes the main view's levels one coarser (ADR 0801, a planar reflection's)
          { visibility: viewAt("d/mirror", 0, -z, { persistent: false }, true), camera: null, parent: 0 },
        ],
        tally,
      );
      if (tally.different.length > before && [20, 30, 40, 50, 60, 70].includes(f)) changedAt.push(f);
    }
    expect(tally.different.slice(0, 5)).toEqual([]);
    expect(changedAt).toEqual([]);
    expect(warnings).toEqual([]);
    expect(host.diagnostics().staleWrites).toBe(0);
    expect(tally.frames).toBe(90);
    expect(tally.instances).toBeGreaterThan(4000);
    expect(tally.fading, "crossfades in progress").toBeGreaterThan(500);
    // every group has a row, every drawable of a group names it; the views' parameters, the mirror following row 0
    expect(seen.groupRows).toBe(13);
    expect(seen.lodGroups).toBeGreaterThan(13);
    expect(seen.params.map((p) => p.lodParent)).toEqual([0, 0, 0, 1]);
    expect(seen.params[1]!.layerMask).toBe(side.layerMask >>> 0);
    expect(seen.params[0]!.fovY).toBeCloseTo(Math.PI / 2, 6);
  });

  it("stops asking the core to select once it missed a frame the service selected, so the lists keep the service's levels", () => {
    // Frames 21 to 25 the core runs no frame (a feed throws as it is prepared) while the service selects as the view
    // walks on, groups changing level and starting crossfades the core never sees. Its hysteresis and fades are then
    // behind the service's for good: from frame 26 it is not asked, and the lists take the view inputs' levels (which
    // the spoiling feed now leaves alone), the service's. Asked to select again, the core lists other levels.
    const { runner } = seed();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const tally = tallyOf();
    for (let f = 0; f < 50; f++) {
      throwing = f >= 20 && f < 25;
      spoil = f < 20;
      runner.node.transform!.position.set(-1, 0, 4 + 6 * Math.sin(f * 0.2));
      frame([{ visibility: viewAt("a/camera", 0, -3 + f * 0.3), camera: null }], tally);
    }
    expect(tally.frames).toBe(45);
    expect(tally.fading, "crossfades in progress").toBeGreaterThan(50);
    expect(tally.different.slice(0, 5)).toEqual([]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(warnings).toEqual([]);
  });

  it("a group removed gives its row back, and a group made takes one, in step with the lists", () => {
    const { groups } = seed();
    const tally = tallyOf();
    for (let f = 0; f < 30; f++) {
      if (f === 10) GameObject.destroy(groups[5]!.node);
      if (f === 15) group("late", 1, 4, [0.5, 0.2, 0.05], [{ mesh: ROCK }]);
      frame([{ visibility: viewAt("a/camera", 0, -2 + f * 0.3), camera: null }], tally);
    }
    expect(tally.different.slice(0, 5)).toEqual([]);
    expect(warnings).toEqual([]);
    // twelve seeded, a runner, one destroyed, one made
    expect(seen.groupRows).toBe(13);
  });
});
