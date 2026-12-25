// ADR 0827, task B3 (`api-and-models.md` §11.1, "Parity list"): the render core's drawable rows hold what the
// TypeScript mesh code (`meshes.ts`, `meshBatches.ts`) does today, item by item. One `it` an item of the list, named
// for it, and the drawable columns layout revision 7 added (`occlusion_role`, `occluder`, `BOUNDS_PENDING`). A
// `BabylonMeshes` feature on Babylon's NullEngine, driven as the renderer drives it (`sync`, `prepareViews`), and a
// core host made with its scene's feeds, on the committed module; what a frame wrote is read where a later feed reads
// it: the host's tables and the drawable log before `plan` empties it.
//
// Items the list names whose test is elsewhere: per-pass compaction through `expand` and the per-pass thin sources
// (`batchOracle.test.ts`: the core's lists equal `MeshBatches`' in each pass and batch); the write window and a
// moved renderer's `prev_world` at the sync (`coreRows.test.ts`).
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { _startWorldService } from "../../core/worldServices";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../index";
import { memoryLodCache, setLodHost } from "../../models/lod/cache";
import { generateLods } from "../../models/lod/generate";
import { DEFAULT_LOD_SETTINGS } from "../../scene/lod/types";
import { loadMeshes } from "../../scene/models";
import { Camera, LODGroup, MeshRenderer } from "../components";
import {
  BATCH,
  BATCH_FLAGS,
  DRAWABLE,
  DRAWABLE_FLAGS,
  OCCLUSION_ROLE_AUTO,
  OCCLUSION_ROLE_NONE,
  OCCLUSION_ROLE_OCCLUDEE,
  OCCLUSION_ROLE_OCCLUDER,
} from "../core/abi";
import { CoreHost } from "../core/CoreHost";
import type { SceneVisibilityTools } from "../renderPolicy";
import type { LightmapDebugSettings } from "../lightmaps/debugView";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import type { VisibilityView } from "../visibility/types";
import { makeView } from "../visibility/views";
import { coreFeedsOf, coreMeshRowsOf, offerCoreFeed } from "./coreFeeds";
import type { CoreMeshRows } from "./coreMeshRows";
import type { FeatureView } from "./feature";
import { viewFor } from "./featureIds.testSupport";
import { canFade } from "./lodFade";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { sameDraw } from "./meshBatches";
import { BabylonMeshes, POOL_FRAMES } from "./meshes";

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
const LATE = "asset:models/late.obj";
const CUBE = "builtin:cube";
const GREEN = "asset:materials/green.material.json";
const THIN = "asset:materials/thin.material.json";
const AUTO = "asset:materials/auto.material.json";
const OFF = "asset:materials/off.material.json";

const NO_TOOLS: SceneVisibilityTools = { occlusion: false, freeze: false, validator: false, debug: "none", colors: { levels: [0xff0000, 0x00ff00, 0x0000ff], occluded: 0xff00ff, occluder: 0xffff00 } };

/** A view at z looking along +Z (`back`: along -Z) with a 90° field of view, 1080 pixels square. */
const viewAt = (key: string, z: number, back = false, kind: "camera" | "sceneView" = "camera"): VisibilityView =>
  makeView({ key, kind, position: [0, 0, z], right: [back ? -1 : 1, 0, 0], up: [0, 1, 0], forward: [0, 0, back ? -1 : 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion: false });

describe("the parity list on the drawable writer (ADR 0827, task B3)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;
  let host: CoreHost;
  let rows: CoreMeshRows;
  let service: VisibilityService;
  let frames = 0;
  /** What the library and the feature read from the editor: its picking, and the scene view's tools. */
  let picking = false;
  let tools: SceneVisibilityTools = NO_TOOLS;
  /** Per frame (from `watch`), the drawable rows written and each one's dirty groups, read before `plan`. */
  let logged: { row: number; dirty: number }[][] = [];
  let stopWatching: (() => void) | null = null;

  beforeEach(async () => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "models/rock.obj": `data:text/plain;base64,${Buffer.from(bumpyObj()).toString("base64")}`,
        "models/rock.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS },
        "models/late.obj": `data:text/plain;base64,${Buffer.from(bumpyObj(6, 8)).toString("base64")}`,
        "materials/green.material.json": { format: "myco.material@1", color: "#00ff00" },
        "materials/thin.material.json": { format: "myco.material@1", color: "#0000ff", instancing: "thin" },
        "materials/auto.material.json": { format: "myco.material@1", color: "#00ffff", instancing: "auto" },
        "materials/off.material.json": { format: "myco.material@1", color: "#ff0000", instancing: "off" },
      }),
    );
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    await loadMeshes(ROCK);
    await loadMeshes(CUBE);
    picking = false;
    tools = NO_TOOLS;
    nullEngine = new NullEngine();
    scene = new BabylonScene(nullEngine);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => picking });
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null }, sceneVisibility: () => tools });
    host = await CoreHost.create(coreFeedsOf(scene));
    rows = coreMeshRowsOf(scene)!;
    service = (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    GameObject.create("eye").addComponent(Camera).projection = "perspective";
    frames = 0;
    logged = [];
    stopWatching = null;
  });
  afterEach(() => {
    stopWatching?.();
    host.dispose();
    Material._resetShared();
    feature.dispose();
    lib.dispose();
    scene.dispose();
    nullEngine.dispose();
    engine.dispose();
    setLodHost(null);
    Assets.clearSources();
  });

  /** A group of size 1 at z with three levels (level 1 from 2 away, level 2 from 4, culled past 10), and its renderers. */
  const group = (name: string, z: number, meshes: readonly { mesh: string; material?: string }[] = [{ mesh: ROCK }], fade: "none" | "crossfade" = "none"): MeshRenderer[] => {
    const node = GameObject.create(name);
    node.transform!.position.set(0, 0, z);
    const g = node.addComponent(LODGroup);
    g.levels = [0.5, 0.2, 0.05];
    g.size = 1;
    g.fade = fade;
    return meshes.map((m, i) => GameObject.create(`${name}-${i}`, { parent: node }).addBehavior(MeshRenderer, m));
  };

  /** One frame as the renderer runs it: the World stepped and synced, the views selected and listed, the core's frame. */
  const frame = (views: readonly VisibilityView[] = [viewAt("a/camera", 0)]): void => {
    engine.step(1 / 60);
    feature.sync(engine.world);
    const listed: FeatureView[] = views.map((visibility) => ({ view: viewFor(null), camera: null, visibility, result: service.select(visibility) }));
    feature.prepareViews(listed, listed[0]?.result ?? null);
    frames++;
    expect(host.frame({ frame: frames, dt: 1 / 60, time: frames / 60, origin: [0, 0, 0] }).refused).toBe(false);
  };

  /** From now on, each frame's written drawable rows go into `logged`, with their dirty groups. */
  const watch = (): void => {
    stopWatching = offerCoreFeed(scene, {
      part: null,
      prepare() {},
      write(h) {
        const log = h.memory.log(DRAWABLE.id);
        const dirty = h.table(DRAWABLE).dirty;
        logged.push([...log.subarray(1, 1 + log[0]!)].map((row) => ({ row, dirty: dirty[row]! })));
      },
      apply() {},
      detach() {},
    });
  };

  /** The live drawable rows a renderer owns. */
  const rowsOf = (r: MeshRenderer): number[] => {
    const d = host.table(DRAWABLE);
    const out: number[] = [];
    for (let row = 1; row < d.owner.length; row++) if (d.owner[row] === r.node.entity && d.flags[row]! & DRAWABLE_FLAGS.LIVE) out.push(row);
    return out;
  };
  const levelsOf = (row: number): number[] => [...host.table(DRAWABLE).levelBatch.subarray(row * 8, row * 8 + 8)];
  const castersOf = (row: number): number[] => [...host.table(DRAWABLE).casterBatch.subarray(row * 8, row * 8 + 8)];
  const flagsOf = (row: number): number => host.table(DRAWABLE).flags[row]!;
  const paramsOf = (row: number): number[] => [...host.table(DRAWABLE).params.subarray(row * 16, row * 16 + 16)];
  const written = (k: number): number[] => logged[k]!.map((w) => w.row).sort((a, b) => a - b);

  it("Synced: a renderer that did not change writes nothing; a change of what it draws writes its rows once, in the groups it changed", () => {
    const [r] = group("g", 3, [{ mesh: ROCK }]) as [MeshRenderer];
    const [other] = group("o", 5, [{ mesh: CUBE }]) as [MeshRenderer];
    frame();
    frame();
    watch();
    const [row] = rowsOf(r);
    const levels = levelsOf(row!);
    frame();
    expect(logged[0]).toEqual([]);

    // castShadows is part of what it was synced from (`Synced.castShadows`) and of its draw (ADR 0544)
    r.castShadows = false;
    frame();
    expect(written(1)).toEqual([row]);
    expect(logged[1]![0]!.dirty & DRAWABLE.groups.TRANSFORM).toBe(0); // it did not move
    expect(logged[1]![0]!.dirty & (DRAWABLE.groups.MESH | DRAWABLE.groups.FLAGS)).toBe(DRAWABLE.groups.MESH | DRAWABLE.groups.FLAGS);
    expect(flagsOf(row!) & DRAWABLE_FLAGS.CAST_SHADOW).toBe(0);
    expect(levelsOf(row!)).not.toEqual(levels);
    frame();
    expect(logged[2]).toEqual([]);
    expect(rowsOf(other).length).toBe(1);
    expect(host.diagnostics().staleWrites).toBe(0);
  });

  it(`POOL_FRAMES: a row lives as long as its renderer, not ${POOL_FRAMES} frames past the last view that drew it, so leaving every view and coming back writes nothing`, () => {
    const [r] = group("g", 3, [{ mesh: CUBE }]) as [MeshRenderer];
    frame();
    frame();
    watch();
    const [row] = rowsOf(r);
    const handleRow = row;
    // every view looks away for far longer than the TypeScript path keeps a drawable no view drew
    const away = [viewAt("a/camera", 0, true)];
    for (let i = 0; i < POOL_FRAMES * 4; i++) frame(away);
    expect(rowsOf(r)).toEqual([handleRow]);
    frame();
    frame();
    expect(rowsOf(r)).toEqual([handleRow]);
    expect(logged.every((l) => l.length === 0)).toBe(true);
    expect(flagsOf(row!) & DRAWABLE_FLAGS.VISIBLE).toBe(DRAWABLE_FLAGS.VISIBLE); // visible is the renderer's, not a view's
  });

  it("crossfade batches and the fade buffers: a renderer of a crossfading group names its batches' fading twins (the same draw with fade); the fade value stays the views' and no row is written as it fades", () => {
    const [r] = group("g", 3, [{ mesh: ROCK }], "crossfade") as [MeshRenderer];
    frame();
    frame();
    const [row] = rowsOf(r);
    const b = host.table(BATCH);
    const levels = levelsOf(row!);
    const key = rows.batchKey(levels[0]!)!;
    // whether a renderer mesh can crossfade is its draw's material's, as the mesh feature has it (`canFade`)
    expect(canFade(key.material)).toBe(true);
    expect(flagsOf(row!) & DRAWABLE_FLAGS.FADE).toBe(DRAWABLE_FLAGS.FADE);
    for (let k = 0; k < 3; k++) {
      const twin = b.fadeBatch[levels[k]!]!;
      expect(twin, `level ${k}`).not.toBe(0);
      const fade = rows.batchKey(twin)!;
      expect(fade.fade).toBe(true);
      expect(sameDraw({ ...fade, fade: false }, rows.batchKey(levels[k]!)!), `level ${k}'s twin draws what it draws`).toBe(true);
      expect(b.flags[twin]! & (BATCH_FLAGS.FADE | BATCH_FLAGS.THIN)).toBe(BATCH_FLAGS.FADE | BATCH_FLAGS.THIN);
      expect(b.fadeBatch[twin]).toBe(0);
    }
    // a non-crossfading renderer of the same draw names no twin: it shares no batch row with the fading one
    const [still] = group("s", 4, [{ mesh: ROCK }]) as [MeshRenderer];
    frame();
    const [stillRow] = rowsOf(still);
    expect(flagsOf(stillRow!) & DRAWABLE_FLAGS.FADE).toBe(DRAWABLE_FLAGS.FADE); // its material can fade too
    watch();
    // the view walks through the group's levels: each change crossfades in the view, and writes no drawable row
    for (let z = 0; z > -6; z -= 0.5) frame([viewAt("a/camera", z)]);
    expect(logged.every((l) => l.length === 0)).toBe(true);
    // the fade vector of `params` is a view's (the view inputs carry it), never the row's
    expect(paramsOf(row!).slice(8, 12)).toEqual([0, 0, 0, 0]);
  });

  it("the three drawing modes and the editor's per-object policy: thin and auto draw in batches outside the editor's picking, off per object; inside it auto and thin draw per object", () => {
    const cases = (name: string): Record<string, MeshRenderer> => {
      const [thin] = group(`${name}-thin`, 3, [{ mesh: CUBE, material: THIN }]);
      const [auto] = group(`${name}-auto`, 4, [{ mesh: CUBE, material: AUTO }]);
      const [off] = group(`${name}-off`, 5, [{ mesh: CUBE, material: OFF }]);
      return { thin: thin!, auto: auto!, off: off! };
    };
    const perObject = (r: MeshRenderer): boolean => (flagsOf(rowsOf(r)[0]!) & DRAWABLE_FLAGS.PER_OBJECT) !== 0;
    const batched = (r: MeshRenderer): boolean => levelsOf(rowsOf(r)[0]!).every((b) => b !== 0) && castersOf(rowsOf(r)[0]!).every((b) => b !== 0);
    const none = (r: MeshRenderer): boolean => levelsOf(rowsOf(r)[0]!).every((b) => b === 0) && castersOf(rowsOf(r)[0]!).every((b) => b === 0);

    const game = cases("game");
    frame();
    frame();
    // the library's rule (`instancingFor`), with levels applied per view
    expect([lib.instancing(THIN, true), lib.instancing(AUTO, true), lib.instancing(OFF, true)]).toEqual(["thin", "thin", "off"]);
    expect([perObject(game.thin!), perObject(game.auto!), perObject(game.off!)]).toEqual([false, false, true]);
    expect([batched(game.thin!), batched(game.auto!), none(game.off!)]).toEqual([true, true, true]);

    // the editor's picking: a Babylon object per renderer (R17: these keep Babylon objects until stage d)
    picking = true;
    const editor = cases("editor");
    frame();
    frame();
    expect([lib.instancing(THIN, true), lib.instancing(AUTO, true), lib.instancing(OFF, true)]).toEqual(["auto", "auto", "off"]);
    expect([perObject(editor.thin!), perObject(editor.auto!), perObject(editor.off!)]).toEqual([true, true, true]);
    expect([none(editor.thin!), none(editor.auto!), none(editor.off!)]).toEqual([true, true, true]);
    // every row is live and visible: the core knows where a per-object renderer is, and lists it nowhere
    for (const r of [...Object.values(game), ...Object.values(editor)]) expect(flagsOf(rowsOf(r)[0]!) & (DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE)).toBe(DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE);
  });

  it("scene-view tints: the debug tints are the scene view's alone, so no tint reaches a row and a frame with a tinted view writes nothing", () => {
    const [near] = group("near", 3, [{ mesh: ROCK }]) as [MeshRenderer];
    const [far] = group("far", 6, [{ mesh: CUBE }]) as [MeshRenderer];
    const views = [viewAt("a/camera", 0), viewAt("scene/view", 0, false, "sceneView")];
    frame(views);
    frame(views);
    watch();
    tools = { ...NO_TOOLS, debug: "lodLevels" };
    for (let i = 0; i < 3; i++) frame(views);
    tools = { ...NO_TOOLS, validator: true };
    frame(views);
    tools = NO_TOOLS;
    frame(views);
    expect(logged.every((l) => l.length === 0)).toBe(true);
    for (const r of [near, far]) {
      const [row] = rowsOf(r);
      expect(flagsOf(row!) & (DRAWABLE_FLAGS.TINT | DRAWABLE_FLAGS.LIGHTMAP_DEBUG)).toBe(0);
      expect(paramsOf(row!).slice(4, 8)).toEqual([0, 0, 0, 0]);
    }
  });

  it("casting as part of the batch key (ADR 0544): renderers of one mesh and material that cast and that don't draw in batches of their own, and only the casting batch casts", () => {
    const [casts, plain] = group("g", 3, [{ mesh: CUBE, material: GREEN }, { mesh: CUBE, material: GREEN }]) as [MeshRenderer, MeshRenderer];
    plain.castShadows = false;
    frame();
    frame();
    const [a] = rowsOf(casts), [b] = rowsOf(plain);
    const t = host.table(BATCH);
    expect(levelsOf(a!)[0]).not.toBe(levelsOf(b!)[0]);
    expect(rows.batchKey(levelsOf(a!)[0]!)!.castShadows).toBe(true);
    expect(rows.batchKey(levelsOf(b!)[0]!)!.castShadows).toBe(false);
    expect(t.flags[levelsOf(a!)[0]!]! & BATCH_FLAGS.CAST_SHADOW).toBe(BATCH_FLAGS.CAST_SHADOW);
    expect(t.flags[levelsOf(b!)[0]!]! & BATCH_FLAGS.CAST_SHADOW).toBe(0);
    expect(flagsOf(a!) & DRAWABLE_FLAGS.CAST_SHADOW).toBe(DRAWABLE_FLAGS.CAST_SHADOW);
    expect(flagsOf(b!) & DRAWABLE_FLAGS.CAST_SHADOW).toBe(0); // the core's casters pass lists only CAST_SHADOW rows
    // a caster casts in the batch it draws in (no impostor here)
    expect(castersOf(a!)).toEqual(levelsOf(a!));
    // the same mesh and material in both: only casting splits them
    expect(sameDraw({ ...rows.batchKey(levelsOf(a!)[0]!)!, castShadows: false }, rows.batchKey(levelsOf(b!)[0]!)!)).toBe(true);
  });

  it("per-view levels and Chosen: a view choosing another level writes no row; slots numbered anew write the rows whose slot changed, with the service's slot", () => {
    const [r] = group("g", 3, [{ mesh: ROCK }]) as [MeshRenderer];
    frame();
    frame();
    watch();
    const [row] = rowsOf(r);
    // the view moves through every level and past the cull distance and back: the row names every level's batch already
    for (const z of [0, -1, -2, -4, -8, -20, 0]) frame([viewAt("a/camera", z)]);
    expect(logged.every((l) => l.length === 0)).toBe(true);
    expect(host.table(DRAWABLE).visSlot[row!]).toBe(service.slotOf(r));

    // members join: the service numbers its slots anew
    const membership = service.membership;
    const joined = group("h", 4, [{ mesh: CUBE }, { mesh: ROCK }]);
    const before = new Map([r].map((m) => [m, host.table(DRAWABLE).visSlot[rowsOf(m)[0]!]!]));
    logged = [];
    frame();
    expect(service.membership).not.toBe(membership);
    for (const m of [r, ...joined]) expect(host.table(DRAWABLE).visSlot[rowsOf(m)[0]!], m.node.name).toBe(service.slotOf(m));
    const moved = [r].filter((m) => before.get(m) !== service.slotOf(m)).map((m) => rowsOf(m)[0]!);
    const made = joined.map((m) => rowsOf(m)[0]!);
    expect(written(0)).toEqual([...moved, ...made].sort((x, y) => x - y));
    frame();
    expect(logged[1]).toEqual([]);
  });

  it("motion-vector previous matrices (ADR 0737): prev_world is the matrix of the frame before, a row made has no motion, and a renderer that stops has none a frame later", () => {
    const [r] = group("g", 3, [{ mesh: CUBE }]) as [MeshRenderer];
    frame();
    const [row] = rowsOf(r);
    const z = (m: "world" | "prevWorld"): number => host.table(DRAWABLE)[m][row! * 16 + 14]!;
    expect([z("world"), z("prevWorld")]).toEqual([3, 3]); // made this frame: no motion
    const path = [4, 6, 6, 9];
    let was = 3;
    for (const at of path) {
      r.node.parent!.transform!.position.set(0, 0, at);
      frame();
      expect([z("world"), z("prevWorld")], `moved to ${at}`).toEqual([at, was]);
      was = at;
    }
    frame();
    expect([z("world"), z("prevWorld")]).toEqual([9, 9]); // stopped: no motion from the frame after
    expect([...host.table(DRAWABLE).prevWorld.subarray(row! * 16, row! * 16 + 16)]).toEqual([...host.table(DRAWABLE).world.subarray(row! * 16, row! * 16 + 16)]);
  });

  it("occlusion_role and occluder (layout revision 7): each row carries its renderer's occlusion role, written again when only the role changes, and no occluder until one is declared", () => {
    const roles = ["auto", "occluder", "occludee", "none"] as const;
    const renderers = roles.map((role, i) => {
      const [r] = group(`g${i}`, 3 + i, [{ mesh: ROCK }, { mesh: CUBE }]) as [MeshRenderer, MeshRenderer];
      r.occlusion = role;
      return r;
    });
    frame();
    frame();
    const d = host.table(DRAWABLE);
    const want = [OCCLUSION_ROLE_AUTO, OCCLUSION_ROLE_OCCLUDER, OCCLUSION_ROLE_OCCLUDEE, OCCLUSION_ROLE_NONE];
    renderers.forEach((r, i) => {
      const [row] = rowsOf(r);
      expect(d.occlusionRole[row!], roles[i]).toBe(want[i]);
      expect(d.occluder[row!]).toBe(0);
      expect(flagsOf(row!) & DRAWABLE_FLAGS.OCCLUDABLE).toBe(roles[i] === "none" ? 0 : DRAWABLE_FLAGS.OCCLUDABLE);
    });
    watch();
    frame();
    expect(logged[0]).toEqual([]);
    // auto to occluder: OCCLUDABLE stays as it was, only the role says otherwise
    const r = renderers[0]!;
    r.occlusion = "occluder";
    frame();
    const [row] = rowsOf(r);
    expect(written(1)).toEqual([row]);
    expect(logged[1]![0]!.dirty).toBe(DRAWABLE.groups.FLAGS);
    expect(host.table(DRAWABLE).occlusionRole[row!]).toBe(OCCLUSION_ROLE_OCCLUDER);
    frame();
    expect(logged[2]).toEqual([]);
    r.occlusion = "none";
    frame();
    expect(host.table(DRAWABLE).occlusionRole[row!]).toBe(OCCLUSION_ROLE_NONE);
    expect(flagsOf(row!) & DRAWABLE_FLAGS.OCCLUDABLE).toBe(0);
  });

  it("BOUNDS_PENDING (layout revision 7): a renderer has no row while its model loads (the TypeScript path neither occludes with it nor tests it), and its row, made once the bounds are known, has the bit clear", async () => {
    const [r] = group("g", 3, [{ mesh: LATE }]) as [MeshRenderer];
    frame();
    expect(rowsOf(r)).toEqual([]);
    await loadMeshes(LATE);
    for (let i = 0; i < 3 && rowsOf(r).length === 0; i++) {
      await Promise.resolve();
      frame();
    }
    const [row] = rowsOf(r);
    expect(row).toBeDefined();
    expect(flagsOf(row!) & DRAWABLE_FLAGS.BOUNDS_PENDING).toBe(0);
  });
});

const node = (id: string, components: object[]) => ({ id, name: id, components: [{ type: "engine.Transform", data: {} }, ...components] });
const ROOM = {
  format: "myco.scene@5",
  nodes: [
    node("wall", [{ type: "engine.MeshRenderer", data: { mesh: "builtin:cube", contributeGI: true } }]),
    node("floor", [{ type: "engine.MeshRenderer", data: { mesh: "builtin:cube", contributeGI: true, lightmapScale: 2 } }]),
    node("prop", [{ type: "engine.MeshRenderer", data: { mesh: "builtin:cube" } }]),
  ],
};
const BAKE = {
  format: "myco.lightmaps@1",
  settings: {},
  inputHash: "0123456789abcdef",
  atlases: [{ width: 64, height: 64, light: "light-0.png" }],
  renderers: { wall: { atlas: 0, scaleOffset: [0.5, 0.25, 0.5, 0] } },
};
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("the parity list on the drawable writer: lightmaps (ADR 0827, task B3; ADR 0690 §7, §8)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;
  let host: CoreHost;
  let rows: CoreMeshRows;
  let service: VisibilityService;
  let debug: LightmapDebugSettings | null = null;
  let frames = 0;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "scenes/room.scene.json": ROOM, "scenes/room.lightmaps/lightmaps.json": BAKE, "scenes/room.lightmaps/light-0.png": PNG }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("scenes/room.scene.json");
    nullEngine = new NullEngine();
    scene = new BabylonScene(nullEngine);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
    debug = null;
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null }, lightmapDebug: () => debug });
    host = await CoreHost.create(coreFeedsOf(scene));
    rows = coreMeshRowsOf(scene)!;
    service = (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    GameObject.create("eye").addComponent(Camera).projection = "perspective";
    frames = 0;
  });
  afterEach(() => {
    host.dispose();
    Material._resetShared();
    feature.dispose();
    lib.dispose();
    scene.dispose();
    nullEngine.dispose();
    engine.dispose();
    Assets.clearSources();
  });

  const frame = (): void => {
    engine.step(1 / 60);
    feature.sync(engine.world);
    const visibility = viewAt("a/camera", -5);
    const listed: FeatureView[] = [{ view: viewFor(null), camera: null, visibility, result: service.select(visibility) }];
    feature.prepareViews(listed, listed[0]!.result);
    frames++;
    expect(host.frame({ frame: frames, dt: 1 / 60, time: frames / 60, origin: [0, 0, 0] }).refused).toBe(false);
  };
  const renderer = (name: string): MeshRenderer => engine.world._componentsOfType(MeshRenderer).find((r) => r.node.name === name)!;
  const rowOf = (name: string): number => {
    const d = host.table(DRAWABLE), owner = renderer(name).node.entity;
    for (let row = 1; row < d.owner.length; row++) if (d.owner[row] === owner && d.flags[row]! & DRAWABLE_FLAGS.LIVE) return row;
    return 0;
  };
  const batchOf = (name: string): number => host.table(DRAWABLE).levelBatch[rowOf(name) * 8]!;
  const lightmapST = (name: string): number[] => [...host.table(DRAWABLE).params.subarray(rowOf(name) * 16, rowOf(name) * 16 + 4)];

  it("lightmapped batches: a baked renderer draws in a lightmapped batch with its scale and offset; an unbaked one, or one without Contribute GI, in a plain batch with none", () => {
    frame();
    frame();
    const t = host.table(BATCH);
    expect(rowOf("wall")).not.toBe(0);
    expect(t.flags[batchOf("wall")]! & (BATCH_FLAGS.LIGHTMAP | BATCH_FLAGS.THIN)).toBe(BATCH_FLAGS.LIGHTMAP | BATCH_FLAGS.THIN);
    expect(rows.batchKey(batchOf("wall"))!.lightmap).toBeTruthy();
    expect(lightmapST("wall")).toEqual(BAKE.renderers.wall.scaleOffset);
    for (const name of ["floor", "prop"]) {
      expect(t.flags[batchOf(name)]! & BATCH_FLAGS.LIGHTMAP, name).toBe(0);
      expect(lightmapST(name), name).toEqual([1, 1, 0, 0]);
    }
    expect(batchOf("wall")).not.toBe(batchOf("prop"));
  });

  it("the lightmap debug views: turning a view on moves every renderer to the batch of the material it draws as, once; off, back to its own draw", () => {
    frame();
    frame();
    const own = new Map(["wall", "floor", "prop"].map((name) => [name, { ...rows.batchKey(batchOf(name))! }]));
    debug = { mode: "density", texelsPerUnit: 20 };
    frame();
    frame();
    for (const name of ["wall", "floor", "prop"]) {
      const key = rows.batchKey(batchOf(name))!;
      expect(key.material, name).not.toBe(own.get(name)!.material);
      expect(key.src === own.get(name)!.src, name).toBe(true);
    }
    // the density view doesn't sample the lightmap; the baked view does
    expect(rows.batchKey(batchOf("wall"))!.lightmap ?? null).toBeNull();
    debug = { mode: "baked", texelsPerUnit: 20 };
    frame();
    expect(host.table(BATCH).flags[batchOf("wall")]! & BATCH_FLAGS.LIGHTMAP).toBe(BATCH_FLAGS.LIGHTMAP);
    expect(lightmapST("wall")).toEqual(BAKE.renderers.wall.scaleOffset);
    debug = null;
    frame();
    frame();
    for (const name of ["wall", "floor", "prop"]) expect(sameDraw(rows.batchKey(batchOf(name))!, own.get(name)!), name).toBe(true);
  });
});
