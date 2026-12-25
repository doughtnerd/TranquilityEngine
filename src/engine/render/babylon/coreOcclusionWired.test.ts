// Task B26 (gap G6): with `Graphics.renderCore.extraction` on, the mesh feature's feed asks the render core for its
// occlusion stage, with the quality tier's fields, the occluders the mesh rows declare and each view row's occlusion
// inputs, so the core leaves out of a view's lists what its own occlusion hides; and the clustered lights draw from the
// core's light lists with the view matrices the view rows write (B24's own writes are gone).
//
// A `BabylonMeshes` feature on Babylon's NullEngine, driven as the renderer drives it (as `coreBatchFeed.test.ts`'s
// 80-frame case): one seeded walk past walls in a World with LOD groups, a moving occluder, and a clustered light
// container on the same scene, played with the switch off and with it on. Each frame, what the views' passes and the
// casters hand Babylon in thin batches (each source's instances as the engine was given them), and what the light
// container hands Babylon for the side camera, must be the same in both runs.
//
// How the test knows the core occluded: in the switch-on run a feed after the scene's takes the TypeScript pass's
// occlusion out of the view inputs (each `hidden` 2 becomes 0), so a drawable it hid is left out of the lists only if
// the core's occlusion hides it too; and the core's own count of what it found occluded (`Occluders.occludedCount`,
// after `occlusion_block`) is above zero. How it knows the core's light lists drew: in the switch-on run the side
// camera's frustum planes reach everywhere (the container's own culling would keep lights beside and behind it), while
// the core's view rows hold the true view; the reference is the switch-off run's culling with the true planes.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { ClusteredLightContainer } from "@babylonjs/core/Lights/Clustered/clusteredLightContainer.js";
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
import { Camera, LODGroup, MeshRenderer } from "../components";
import { VIEW_INPUTS } from "../core/abi";
import { CoreHost } from "../core/CoreHost";
import type { CoreFeed } from "../core/feeds";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import type { VisibilityView } from "../visibility/types";
import { makeView } from "../visibility/views";
import { cullClusteredLights } from "./clusteredLightCulling";
import { coreFeedsOf, coreFrameTaken, coreMeshRowsOf, offerCoreFeed } from "./coreFeeds";
import type { FeatureView } from "./feature";
import { meshesInto, viewFor } from "./featureIds.testSupport";
import { LOD_FADE_ATTRIBUTE } from "./lodFade";
import { BabylonMaterialLibrary } from "./materialLibrary";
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
const CUBE = "builtin:cube";
const GREEN = "asset:materials/green.material.json";
const EMPTY = { format: "myco.scene@5", nodes: [] };
const FRAMES = 80;

/** The light container's internals the culling reads, as `clusteredLightCulling.test.ts`'s stand-in has them. */
const FLOATS = 20;
const SLICES = 16;
const MAX_RANGE = 16383;
type Plane = { normal: { x: number; y: number; z: number }; d: number };
/** Planes every sphere is inside of. */
const EVERYWHERE: Plane[] = [0, 1, 2, 3, 4, 5].map(() => ({ normal: { x: 0, y: 0, z: 0 }, d: 1 }));

/** A stand-in for a Babylon light, as `lights.vectors.ts` makes it: its `radius` is its index, to know it in the data. */
function lightOf(i: number, p: [number, number, number], range: number): Record<string, unknown> {
  const position = new Vector3(...p);
  return {
    computeTransformedInformation: () => false,
    position,
    transformedPosition: position,
    getScaledIntensity: () => 1,
    diffuse: { r: 1, g: 0.5, b: 0.25 },
    specular: { r: 1, g: 1, b: 1 },
    range,
    radius: i,
    _inverseSquaredRange: 1 / (range * range),
    getTypeID: () => 0,
    _currentViewDepth: 0,
  };
}

/** A stand-in for Babylon's clustered container (its internals as `clusteredLightCulling.ts` names them) on `scene`. */
function containerOf(scene: BabylonScene, lights: Record<string, unknown>[]) {
  return {
    _scene: scene,
    _camera: null as unknown,
    _sortedLights: lights,
    _lightDataRenderId: -1,
    _depthSlices: SLICES,
    _sliceScale: 0,
    _sliceBias: 0,
    _sliceRanges: new Float32Array(SLICES * 2),
    _lightDataBuffer: new Float32Array(256 * FLOATS),
    _lightDataTexture: { update() {} },
    _proxyMesh: { thinInstanceCount: 0 },
    _lastBoundLightIndex: null,
    _uniformBuffer: { updateFloat2() {}, updateFloatArray() {}, update() {} },
    _minInverseSquaredRange: 1 / (MAX_RANGE * MAX_RANGE),
    maxRange: MAX_RANGE,
    _updateLightData() {},
    _updateBatches() {
      return { render() {} };
    },
    dispose() {},
  };
}
type Container = ReturnType<typeof containerOf>;

/** What one draw of the container handed Babylon: the lights' data in order, the slices, the proxy count. */
const drawnLights = (c: Container): string => {
  const n = c._proxyMesh.thinInstanceCount;
  return JSON.stringify({ count: n, data: Array.from(c._lightDataBuffer.subarray(0, n * FLOATS)), ranges: Array.from(c._sliceRanges), scale: Math.fround(c._sliceScale), bias: Math.fround(c._sliceBias) });
};

/** One frame: each pass's thin sources that draw, by what the source shows of its draw, each instance's values sorted. */
interface Snapshot {
  passes: Map<string, Map<string, string[]>>;
  /** The meshes a pass draws that are no batch's, with their place. */
  alone: string[];
  /** What the light container handed Babylon for the side camera. */
  lights: string;
  /** Whether a core host had run this frame when it was drawn. */
  hosted: boolean;
}

/** A view at (x, 0, z) looking along +Z, 90° high, `width` × 1080 pixels; it asks for occlusion. */
const viewAt = (key: string, x: number, z: number, width = 1080): VisibilityView =>
  makeView({ key, kind: "camera", position: [x, 0, z], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: width, heightPx: 1080, persistent: true, occlusion: true });

/** A group of size 1 at (x, 0, z) whose levels stop at `levels`, and its renderers. */
const group = (name: string, x: number, z: number, levels: readonly number[], meshes: readonly { mesh: string; material?: string }[]): MeshRenderer[] => {
  const parent = GameObject.create(name);
  parent.transform!.position.set(x, 0, z);
  const g = parent.addComponent(LODGroup);
  g.levels = [...levels];
  g.size = 1;
  return meshes.map((m, i) => GameObject.create(`${name}-${i}`, { parent }).addBehavior(MeshRenderer, m)).map((r, i) => {
    r.node.transform!.position.set(i * 0.25, 0, 0);
    return r;
  });
};

/** A wall: a cube stretched to `w` × `h` × 0.4 at (x, 0, z), which always occludes. */
const wall = (name: string, x: number, z: number, w: number, h: number): GameObject => {
  const node = GameObject.create(name);
  node.transform!.position.set(x, 0, z);
  node.transform!.scale.set(w, h, 0.4);
  node.addBehavior(MeshRenderer, { mesh: CUBE }).occlusion = "occluder";
  return node;
};

/** One feature, its scene, its World and its light container, with a core host when the switch is on. */
class Rig {
  engine!: Engine;
  nullEngine!: NullEngine;
  scene!: BabylonScene;
  lib!: BabylonMaterialLibrary;
  feature!: BabylonMeshes;
  service!: VisibilityService;
  host: CoreHost | null = null;
  container!: Container;
  side!: TargetCamera;
  frames = 0;
  /** Over the run: drawables the TypeScript pass hid (its `culled`, by group) and drawables the core found occluded. */
  tsCulled = 0;
  coreOccluded = 0;
  private on = false;
  private drawing: ReturnType<BabylonMeshes["prepareViews"]> = null;
  private readonly uploads = new Map<unknown, Float32Array>();

  static async make(on: boolean): Promise<Rig> {
    const rig = new Rig();
    rig.on = on;
    Graphics.renderCore.extraction = on;
    rig.engine = await Engine.create({ headless: true });
    await SceneManager.load("scenes/empty.scene.json");
    await loadMeshes(ROCK);
    await loadMeshes(CUBE);
    // A 2:1 canvas: the side camera's projection, and its visibility view, are 2160 × 1080.
    rig.nullEngine = new NullEngine({ renderWidth: 2160, renderHeight: 1080, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
    rig.watchUploads();
    rig.scene = new BabylonScene(rig.nullEngine);
    vi.spyOn(rig.scene, "getFrameId").mockImplementation(() => rig.frames);
    rig.lib = new BabylonMaterialLibrary(rig.scene, { editorPicking: () => false });
    rig.feature = new BabylonMeshes({ scene: rig.scene, materials: rig.lib, probes: { any: false, version: 0, lookup: () => null } });
    rig.service = (await _startWorldService(rig.engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    // The World's main camera, which the service selects for after each step: it does not occlude, so the tier's one
    // occluding view is the first the walk lists, in the TypeScript pass as in the core (which sees the listed views).
    const eye = GameObject.create("eye").addComponent(Camera);
    eye.projection = "perspective";
    eye.occlusionCulling = false;
    // The TypeScript pass loads its occlusion module on its first run and occludes from the frame after it is in: the
    // same frames in both runs, before the walk, so it occludes from the walk's first frame.
    for (let i = 0; i < 50 && !rig.service.occlusionStats("warm/camera"); i++) {
      rig.engine.step(1 / 60);
      rig.service.select(viewAt("warm/camera", 0, -50));
      await new Promise((r) => setTimeout(r, 1));
    }
    expect(rig.service.occlusionStats("warm/camera"), "the TypeScript pass's occlusion module loaded").not.toBeNull();
    // The side camera: at its visibility view's place, looking along +Z, 90° high on the 2:1 canvas.
    rig.side = new TargetCamera("side", new Vector3(3, 0, -2), rig.scene);
    rig.side.setTarget(new Vector3(3, 0, 10));
    rig.side.fov = Math.PI / 2;
    rig.side.minZ = 0.1;
    rig.side.maxZ = 1000;
    if (on) {
      // The container's own culling would keep every light in reach: only the core's lists draw it right.
      const planes = rig.side as unknown as { _updateFrustumPlanes(): void; _frustumPlanes: Plane[] };
      planes._updateFrustumPlanes = () => void (planes._frustumPlanes = EVERYWHERE);
    }
    return rig;
  }

  /** The lights, in the container on this scene; and, switch on, the feed that takes the TypeScript's occlusion out. */
  furnish(lights: Record<string, unknown>[]): void {
    this.container = containerOf(this.scene, lights);
    cullClusteredLights(this.container as unknown as ClusteredLightContainer);
    if (!this.on) return;
    const feed: CoreFeed = {
      part: null,
      prepare() {},
      write(host) {
        const hidden = host.table(VIEW_INPUTS).hidden;
        for (let i = 0; i < hidden.length; i++) if (hidden[i] === 2) hidden[i] = 0;
      },
      apply: (host) => {
        const occluders = coreMeshRowsOf(this.scene)?.occluders;
        if (occluders?.read(host)) this.coreOccluded += occluders.occludedCount;
      },
      detach() {},
    };
    offerCoreFeed(this.scene, feed);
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

  private watchUploads(): void {
    const { nullEngine, uploads } = this;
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
  }

  /** One frame as the renderer runs it (`BabylonRenderer.coreFrame`), the host made after the first; then read. */
  async step(views: { visibility: VisibilityView; camera: TargetCamera | null }[]): Promise<Snapshot> {
    const { engine, feature, service } = this;
    this.frames++;
    engine.step(1 / 60);
    feature.sync(engine.world);
    const listed: FeatureView[] = views.map((v) => ({ view: viewFor(v.camera), camera: v.camera, visibility: v.visibility, result: service.select(v.visibility) }));
    for (const v of views) this.tsCulled += service.occlusionStats(v.visibility.key)?.culled ?? 0;
    this.drawing = feature.prepareViews(listed, listed[0]!.result);
    const host = this.host;
    if (host !== null && !coreFrameTaken(this.scene)) {
      const time = engine.world.time;
      expect(host.frame({ frame: time.frameCount, dt: time.deltaTime, time: time.time, origin: [0, 0, 0] }).refused, "the core ran the frame").toBe(false);
    }
    const shot = this.read(views, host !== null);
    if (this.on && this.host === null) this.host = await CoreHost.create(coreFeedsOf(this.scene));
    return shot;
  }

  private read(views: { visibility: VisibilityView; camera: TargetCamera | null }[], hosted: boolean): Snapshot {
    const snapshot: Snapshot = { passes: new Map(), alone: [], lights: "", hosted };
    views.forEach((v, k) => {
      const meshes: AbstractMesh[] = [];
      this.drawing!.meshes(k, meshesInto(meshes));
      this.readPass(v.visibility.key, meshes, v.camera ? v.camera.layerMask >>> 0 : null, snapshot);
    });
    const casters: AbstractMesh[] = [];
    this.feature.casters(meshesInto(casters));
    this.readPass("casters", casters, null, snapshot);
    // The side camera's view draws the light container's tile mask: its lights, in order, and the slices.
    this.container._camera = this.side;
    this.container._lightDataRenderId = -1;
    this.container._updateLightData();
    snapshot.lights = drawnLights(this.container);
    return snapshot;
  }

  private readPass(pass: string, meshes: readonly AbstractMesh[], layerMask: number | null, into: Snapshot): void {
    const out = new Map<string, string[]>();
    for (const drawn of meshes) {
      const mesh = drawn as Mesh;
      if (!mesh.name.startsWith("batch:")) {
        into.alone.push(`${pass}: ${mesh.name} at ${Array.from(mesh.computeWorldMatrix(true).m.slice(12, 15)).join(",")}`);
        continue;
      }
      if (!mesh.hasThinInstances || (layerMask !== null && (mesh.layerMask & layerMask) === 0)) continue;
      const count = mesh.thinInstanceCount;
      if (count === 0) continue;
      const world = this.uploads.get(mesh.getVertexBuffer("world0")!.getBuffer())!;
      const fadeBuffer = mesh.getVertexBuffer(LOD_FADE_ATTRIBUTE);
      const fades = fadeBuffer ? this.uploads.get(fadeBuffer.getBuffer())! : null;
      const id = `${mesh.name.split(":")[1]}/${mesh.getTotalVertices()}v/${mesh.getTotalIndices() / 3}t ${mesh.material?.name}${fades ? " fading" : ""}`;
      const listed = out.get(id) ?? [];
      for (let i = 0; i < count; i++) listed.push(`${world.subarray(i * 16, i * 16 + 16).join(",")}|${fades ? fades[i] : ""}`);
      out.set(id, listed.sort());
    }
    into.passes.set(pass, out);
  }
}

describe("the core's occlusion stage is asked for (task B26)", () => {
  let rig: Rig | null = null;
  let warnings: string[] = [];

  beforeEach(() => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    Assets.clearSources();
    warnings = [];
    vi.spyOn(console, "warn").mockImplementation((...args) => void warnings.push(args.join(" ")));
    Assets.addSource(
      Assets.fromObject({
        "scenes/empty.scene.json": EMPTY,
        "models/rock.obj": `data:text/plain;base64,${Buffer.from(bumpyObj()).toString("base64")}`,
        "models/rock.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS },
        "materials/green.material.json": { format: "myco.material@1", color: "#00ff00" },
      }),
    );
  });
  afterEach(() => {
    rig?.dispose();
    rig = null;
    Graphics.renderCore.extraction = false;
    setLodHost(null);
    Assets.clearSources();
    vi.restoreAllMocks();
  });

  /**
   * The seeded walk: LOD groups behind two walls and in front of them, loose cubes, a wall that slides across, 64
   * lights around the views (some behind them); the main view walks across in front of the walls, the side view
   * sways. Each frame's snapshot.
   */
  const play = async (on: boolean): Promise<{ rig: Rig; shots: Snapshot[] }> => {
    rig = await Rig.make(on);
    const made = rig;
    let seed = 5;
    const next = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    wall("wall-left", -4, 8, 7, 4);
    wall("wall-right", 5, 9, 6, 4);
    const slider = wall("slider", -6, 5, 2.5, 3);
    for (let g = 0; g < 16; g++) {
      const behind = g < 12;
      const x = (next() - 0.5) * 14, z = behind ? 10 + next() * 6 : 2 + next() * 2;
      group(`group-${g}`, x, z, [0.4, 0.15, 0.02], g % 2 === 0 ? [{ mesh: ROCK }, { mesh: CUBE, material: GREEN }] : [{ mesh: ROCK }]);
    }
    for (let i = 0; i < 6; i++) {
      const cube = GameObject.create(`loose-${i}`);
      cube.transform!.position.set((next() - 0.5) * 12, 0, 10 + next() * 5);
      cube.addBehavior(MeshRenderer, { mesh: CUBE, material: GREEN });
    }
    const lights: Record<string, unknown>[] = [];
    for (let i = 0; i < 64; i++) lights.push(lightOf(i, [(next() - 0.5) * 30, (next() - 0.5) * 4, -12 + next() * 32], 1 + next() * 3));
    made.furnish(lights);
    const shots: Snapshot[] = [];
    for (let f = 0; f < FRAMES; f++) {
      slider.transform!.position.set(-6 + f * 0.15, 0, 5);
      const sideX = 3 + 2 * Math.sin(f * 0.11);
      made.side.position.set(sideX, 0, -2);
      made.side.setTarget(new Vector3(sideX, 0, 10));
      shots.push(
        await made.step([
          { visibility: viewAt("a/camera", -8 + f * 0.2, 0), camera: null },
          { visibility: viewAt("b/camera", sideX, -2, 2160), camera: made.side },
        ]),
      );
    }
    return { rig: made, shots };
  };

  it("draws, with the switch on, the instances and lights it draws with it off, the core's occlusion hiding what the TypeScript pass hides: 80 frames", async () => {
    expect(Graphics.tier.occlusionBuffer, "the tier occludes").not.toBe("off");
    const off = await play(false);
    const offCulled = off.rig.tsCulled;
    off.rig.dispose();
    rig = null;
    const on = await play(true);
    const different: string[] = [];
    let instances = 0;
    for (let f = 0; f < FRAMES; f++) {
      const a = off.shots[f]!, b = on.shots[f]!;
      expect([...b.passes.keys()], `frame ${f + 1}: the passes`).toEqual([...a.passes.keys()]);
      expect([...b.alone].sort(), `frame ${f + 1}: the meshes no batch draws`).toEqual([...a.alone].sort());
      for (const [pass, theirs] of a.passes) {
        const ours = b.passes.get(pass)!;
        for (const id of new Set([...theirs.keys(), ...ours.keys()])) {
          const x = theirs.get(id) ?? [], y = ours.get(id) ?? [];
          instances += x.length;
          if (x.length !== y.length || x.some((v, i) => v !== y[i])) different.push(`frame ${f + 1}, ${pass}, ${id}: ${x.length} instances with the switch off, ${y.length} with it on${x.length === y.length ? " (other values)" : ""}`);
        }
      }
    }
    expect(different.slice(0, 5)).toEqual([]);
    expect(warnings).toEqual([]);
    expect(on.rig.host!.diagnostics().staleWrites).toBe(0);
    expect(instances, "instances compared").toBeGreaterThan(3000);
    // The TypeScript pass hid drawables in the walk, the same in both runs; the core found drawables occluded itself.
    expect(offCulled, "the TypeScript pass occluded").toBeGreaterThan(100);
    expect(on.rig.tsCulled).toBe(offCulled);
    expect(on.rig.coreOccluded, "the core's occlusion found drawables occluded").toBeGreaterThan(100);
    // The lights: the side camera's draw of the container equals the switch-off run's from the frame the light feed
    // first lists (its writer loads with the host's first frame); before the host, the on run's camera sees everywhere.
    const firstListed = on.shots.findIndex((s, f) => s.hosted && s.lights === off.shots[f]!.lights);
    expect(firstListed, "the core's light lists drew from the host's second frame at the latest").toBeGreaterThanOrEqual(1);
    expect(firstListed).toBeLessThanOrEqual(3);
    for (let f = firstListed; f < FRAMES; f++) expect(on.shots[f]!.lights, `frame ${f + 1}: the lights the side camera draws`).toBe(off.shots[f]!.lights);
    // ...and the container's own culling would not have drawn them so: lights lie outside the side camera's view.
    const counts = off.shots.map((s) => (JSON.parse(s.lights) as { count: number }).count);
    expect(Math.max(...counts), "the side camera's view leaves lights out").toBeLessThan(64);
    expect(Math.min(...counts), "and draws some").toBeGreaterThan(0);
  }, 180_000);
});
