// ADR 0827 (task B2): the rows the mesh feature's drawable writer leaves in the render core equal, column for column,
// the rows the proof's `coreMeshRows.ts` wrote for the same scene before B2 moved its drawable writes onto
// `DrawableWriter`. The scene (LOD levels, a crossfading group, a renderer drawn per object, one disabled, one moved,
// one destroyed, another layer, a sorting offset, one never occluded) is played on Babylon's NullEngine as the renderer
// plays it, with a core host on the committed module, and every column of the five row tables is read back at two
// frames. `coreRowsOracle.json` holds what the proof's writer left: it was written by this file at the base commit
// (`f4393b04d`) with `MYCO_WRITE_ROWS_ORACLE=1`, before the writer changed.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene as BabylonScene } from "@babylonjs/core/scene.js";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { _startWorldService } from "../../core/worldServices";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../index";
import { memoryLodCache, setLodHost } from "../../models/lod/cache";
import { generateLods } from "../../models/lod/generate";
import { DEFAULT_LOD_SETTINGS } from "../../scene/lod/types";
import { loadMeshes } from "../../scene/models";
import { Camera, LODGroup, MeshRenderer } from "../components";
import { BATCH, DRAWABLE, MATERIAL, MESH, SUBMESH } from "../core/abi";
import { CoreHost } from "../core/CoreHost";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../visibility/service";
import type { VisibilityView } from "../visibility/types";
import { makeView } from "../visibility/views";
import { coreFeedsOf } from "./coreFeeds";
import type { FeatureView } from "./feature";
import { viewFor } from "./featureIds.testSupport";
import { BabylonMaterialLibrary } from "./materialLibrary";
import { BabylonMeshes } from "./meshes";

const ORACLE = fileURLToPath(new URL("./coreRowsOracle.json", import.meta.url));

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
const BLUE = "asset:materials/blue.material.json";
const OFF = "asset:materials/off.material.json";

type Tables = Record<string, Record<string, (number | string)[]>>;

describe("the drawable writer's rows equal the proof's (ADR 0827, task B2)", () => {
  let engine: Engine;
  let nullEngine: NullEngine;
  let scene: BabylonScene;
  let lib: BabylonMaterialLibrary;
  let feature: BabylonMeshes;
  let host: CoreHost;
  let service: VisibilityService;
  let frames = 0;

  beforeEach(async () => {
    setLodHost({ generate: generateLods, cache: memoryLodCache() });
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "models/rock.obj": `data:text/plain;base64,${Buffer.from(bumpyObj()).toString("base64")}`,
        "models/rock.obj.meta.json": { format: "myco.import@1", lod: DEFAULT_LOD_SETTINGS },
        "materials/green.material.json": { format: "myco.material@1", color: "#00ff00" },
        "materials/blue.material.json": { format: "myco.material@1", color: "#0000ff" },
        "materials/off.material.json": { format: "myco.material@1", color: "#ff0000", instancing: "off" },
      }),
    );
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    await loadMeshes(ROCK);
    await loadMeshes(CUBE);
    nullEngine = new NullEngine();
    scene = new BabylonScene(nullEngine);
    lib = new BabylonMaterialLibrary(scene, { editorPicking: () => false });
    feature = new BabylonMeshes({ scene, materials: lib, probes: { any: false, version: 0, lookup: () => null } });
    host = await CoreHost.create(coreFeedsOf(scene));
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
    setLodHost(null);
    Assets.clearSources();
  });

  const group = (name: string, z: number, fade: "none" | "crossfade", meshes: readonly { mesh: string; material?: string }[]): MeshRenderer[] => {
    const node = GameObject.create(name);
    node.transform!.position.set(0, 0, z);
    const g = node.addComponent(LODGroup);
    g.levels = [0.5, 0.2, 0.05];
    g.size = 1;
    g.fade = fade;
    return meshes.map((m, i) => GameObject.create(`${name}-${i}`, { parent: node }).addBehavior(MeshRenderer, m));
  };
  const viewAt = (key: string, z: number): VisibilityView =>
    makeView({ key, kind: "camera", position: [0, 0, z], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, 1], projection: "perspective", fovY: Math.PI / 2, orthoHalfHeight: 0, near: 0.1, far: 1000, widthPx: 1080, heightPx: 1080, persistent: true, occlusion: false });

  const frame = (): void => {
    engine.step(1 / 60);
    feature.sync(engine.world);
    const visibility = viewAt("a/camera", 0);
    const listed: FeatureView[] = [{ view: viewFor(null), camera: null, visibility, result: service.select(visibility) }];
    feature.prepareViews(listed, listed[0]!.result);
    frames++;
    expect(host.frame({ frame: frames, dt: 1 / 60, time: frames / 60, origin: [0, 0, 0] }).refused).toBe(false);
  };

  /** Every column of the five row tables, up to each table's last row that holds anything. */
  const tables = (): Tables => {
    const out: Tables = {};
    for (const table of [DRAWABLE, BATCH, MESH, SUBMESH, MATERIAL]) {
      const views = host.table(table) as unknown as Record<string, ArrayLike<number | bigint>>;
      let last = 0;
      for (const column of table.columns) {
        const values = views[column.name]!;
        for (let i = values.length - 1; i >= 0; i--) {
          if (values[i] !== 0 && values[i] !== 0n) {
            last = Math.max(last, Math.floor(i / column.lanes));
            break;
          }
        }
      }
      const columns: Record<string, (number | string)[]> = {};
      for (const column of table.columns) {
        const values = views[column.name]!;
        const row: (number | string)[] = [];
        for (let i = 0; i < (last + 1) * column.lanes; i++) {
          const v = values[i]!;
          row.push(typeof v === "bigint" ? v.toString() : v);
        }
        columns[column.name] = row;
      }
      out[table.name] = columns;
    }
    return out;
  };

  it("leaves every column of the five row tables as the proof's writer did, at the frame a renderer moves and after the rest", () => {
    group("near", 3, "crossfade", [{ mesh: ROCK }, { mesh: CUBE, material: GREEN }]);
    group("behind", -50, "none", [{ mesh: ROCK }, { mesh: CUBE }]);
    const [perObject] = group("off", 6, "none", [{ mesh: CUBE, material: OFF }]) as [MeshRenderer];
    const [disabled] = group("disabled", 8, "none", [{ mesh: CUBE, material: BLUE }]) as [MeshRenderer];
    const [mover] = group("mover", 4, "crossfade", [{ mesh: ROCK, material: GREEN }]) as [MeshRenderer];
    const [gone] = group("gone", 5, "none", [{ mesh: ROCK, material: BLUE }]) as [MeshRenderer];
    const [layered] = group("layered", 7, "none", [{ mesh: CUBE }]) as [MeshRenderer];
    layered.node.layer = 3;
    layered.sortingOffset = 2.5;
    perObject.occlusion = "none";

    frame();
    frame();
    disabled.enabled = false;
    mover.node.parent!.transform!.position.set(1.5, -2, 4);
    frame();
    const atMove = tables();
    GameObject.destroy(gone.node.parent!);
    feature.release(gone);
    frame();
    frame();
    frame();
    const after = tables();

    const got = { atMove, after, staleWrites: host.diagnostics().staleWrites, createRefused: host.diagnostics().createRefused };
    if (process.env.MYCO_WRITE_ROWS_ORACLE === "1") writeFileSync(ORACLE, `${JSON.stringify(got)}\n`);
    const want = JSON.parse(readFileSync(ORACLE, "utf8")) as typeof got;
    for (const [when, state] of [["atMove", got.atMove], ["after", got.after]] as const) {
      for (const [table, columns] of Object.entries(want[when])) {
        for (const [column, values] of Object.entries(columns)) {
          // Revision 7's `lod_group` came after the proof (task B23 writes it; `coreLodSelect.test.ts` holds it): its LOD
          // group's row for a drawable of a group, where the proof's writer left 0.
          if (table === "Drawable" && column === "lodGroup") continue;
          expect(state[table]![column], `${when}: ${table}.${column}`).toEqual(values);
        }
      }
    }
    expect([got.staleWrites, got.createRefused]).toEqual([want.staleWrites, want.createRefused]);
  });
});
