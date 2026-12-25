// The occlusion stage's oracle (ADR 0827, task B5: "equals `native/visibility` output"). Drives the real visibility
// service (`src/engine/render/visibility/service.ts`) and its occlusion pass (`occlusion/pass.ts`, which drives
// `native/visibility`'s module) in a headless World over seeded scenes, and writes what each view's selection gave
// occlusion and what occlusion hid as vectors (`occlusion.vectors.txt`, beside this file);
// `native/render/crates/render-core/tests/occlusion_vectors.rs` writes the same scenes into the core and holds the
// stage's occluded sets, occluder counts and triangle sums against them.
//
//   npx vitest run --config native/render/testdata/occlusion/vitest.config.mts             (checks the committed vectors)
//   MYCO_WRITE_VECTORS=1 npx vitest run --config native/render/testdata/occlusion/vitest.config.mts   (writes them)
//
// **What is the pass's and what is this file's.** The pass chooses the views that run (the tier's views a frame, the
// scene view's reservation, the back-off), the occluders (role, geometry, opaque material, the width test, the size
// order, the triangle budget), the occludees (each group drawn, with its bounds) and calls the rasteriser; all of that
// is in the vectors as its result. This file only builds the scenes, selects each view (`VisibilityService.select`,
// as a renderer does each frame) and reads back what the public API says: the inputs the selection made (`levels`,
// `hidden` with occlusion's 2 put back to 0), the occlusion statistics (`occlusionStats`) and the slots occlusion hid.
//
// **Choices that make the two comparable:** no camera (every view is selected here, in order); the render origin at
// the world origin (a renderer's matrix is `World.worldMatrix`); each view keyed by a number of its own (the core's `key_hash`);
// no two candidate occluders of one view the same size on screen (the core breaks ties by row, the pass by member
// order); the first frame the core loads on is not written (the core has no lazy load).
//
// The file's format, one record a line (numbers in decimal; a 32-bit float as its bits in hex, a 64-bit one as its 16
// hex digits):
//   scene NAME BUFFER BUDGET VIEWS SLOTS   a scene: buffer 0 off, 1 256×128, 2 320×180; the tier's triangle budget and
//                                          views a frame; the visibility slots
//   geometry ID DIAGONAL64 VERTICES TRIANGLES   an occluder geometry (`occluderGeometry`), then its lines:
//   pos X0 Y0 Z0 ...                       positions (f32)
//   idx I0 ...                             triangles' indices
//   err E0 ...                             triangles' errors (f32)
//   nbr N0 ...                             triangles' edge neighbours (4294967295: none)
//   renderer ID SLOT GROUP ROLE OPAQUE MIN0 MIN1 MIN2 MAX0 MAX1 MAX2 GEOMETRIES...
//                                          a renderer as drawable row ID: its visibility slot, its LODGroup (1 and up;
//                                          0: none), role (0 auto, 1 occluder, 2 occludee, 3 none), opaque (1/0), the
//                                          model-space box of its meshes (f32), the geometry ids of its meshes
//   frame N VIEWS                          a frame and its views
//   world ID M0..M15                       a renderer's matrix (f32, column-major)
//   view ROW KEY KIND OCCLUDE EYE0 EYE1 EYE2 NEAR FAR SX SY VP0..VP15 P0..P23
//                                          view row ROW: key, kind (0 camera, 2 scene view, 4 probe), whether it asks for
//                                          occlusion; eye, near, far, sx, sy (f64); its matrix and planes (f32)
//   input VIEW SLOT LEVEL HIDDEN           the selection's answer for a slot (HIDDEN 1: off screen)
//   ran VIEW OCCLUDERS TRIANGLES CULLED    the view ran occlusion: its occluders, their triangles, the groups it hid
//   skip VIEW                              the view did not run occlusion
//   hid VIEW SLOT...                       the slots occlusion hid in the view
//   end                                    the frame is complete
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { _startWorldService } from "../../../../src/engine/core/worldServices";
import { defaultGraphics, parseGraphics } from "../../../../src/engine/core/graphics";
import { Assets, Engine, GameObject, Graphics, Quaternion } from "../../../../src/engine/index";
import type { ModelMesh } from "../../../../src/engine/scene/models";
import { LODGroup, MeshRenderer } from "../../../../src/engine/render/components";
import { VISIBILITY_SERVICE_ID, type VisibilityService } from "../../../../src/engine/render/visibility/service";
import { makeView } from "../../../../src/engine/render/visibility/views";
import type { VisibilityView } from "../../../../src/engine/render/visibility/types";
import { RendererBounds } from "../../../../src/engine/render/visibility/bounds";
import { loadOcclusionCore } from "../../../../src/engine/render/visibility/occlusion/core";
import { occluderGeometry, opaqueMaterial, type OccluderGeometry } from "../../../../src/engine/render/visibility/occlusion/occluders";

const OUT = fileURLToPath(new URL("./occlusion.vectors.txt", import.meta.url));

const ROLES = { auto: 0, occluder: 1, occludee: 2, none: 3 } as const;
const KINDS: Record<string, number> = { camera: 0, texture: 1, sceneView: 2, preview: 3, probe: 4 };
const BUFFERS: Record<string, number> = { off: 0, low: 1, high: 2 };

/** The Park-Miller sequence the core's seeded tests use. */
class Sequence {
  constructor(private seed: number) {}
  next(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }
  between(lo: number, hi: number): number {
    return lo + (hi - lo) * this.next();
  }
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
const hex32 = (x: number): string => {
  f32[0] = x;
  return u32[0]!.toString(16);
};
const f64 = new DataView(new ArrayBuffer(8));
const hex64 = (x: number): string => {
  f64.setFloat64(0, x);
  return f64.getBigUint64(0).toString(16).padStart(16, "0");
};

/** One view a frame selects: where it is and which way it looks (a yaw about +Y from +Z, a pitch). */
interface ViewAt {
  /** Its key (`v/ID`), and the core's `key_hash`. */
  id: number;
  kind: "camera" | "sceneView" | "probe";
  at: [number, number, number];
  yaw: number;
  pitch: number;
  occlusion: boolean;
}

/** A scene: its World, its renderers in row order, and what it has written. */
class Scene {
  readonly lines: string[] = [];
  readonly renderers: MeshRenderer[] = [];
  private readonly geometries = new Map<OccluderGeometry, number>();
  private readonly groups = new Map<LODGroup, number>();
  private frames = 0;
  private constructor(
    readonly engine: Engine,
    readonly service: VisibilityService,
  ) {}

  static async create(tier: { buffer: "off" | "low" | "high"; budget: number; views: number }): Promise<Scene> {
    const { graphics, problems } = parseGraphics({ defaultTier: "Vectors", tiers: [{ name: "Vectors", occlusionBuffer: tier.buffer, occluderBudget: tier.budget, occlusionViews: tier.views }] });
    expect(problems).toEqual([]);
    const engine = await Engine.create({ headless: true });
    // (after the engine: creating one configures the default tiers)
    Graphics._configure(graphics);
    expect(Graphics.tier.occluderBudget).toBe(tier.budget);
    const service = (await _startWorldService(engine.world, VISIBILITY_SERVICE_ID)) as VisibilityService;
    return new Scene(engine, service);
  }

  /** A renderer of built-in `mesh` at `at`, scaled and turned about +Y, with `role`, under `group` when given. */
  add(mesh: string, at: [number, number, number], scale: [number, number, number], yaw = 0, role: keyof typeof ROLES = "auto", group?: LODGroup, material = ""): MeshRenderer {
    const node = GameObject.create(group ? `lod${this.renderers.length % 2}` : "r", group ? { parent: group.node } : undefined);
    const r = node.addComponent(MeshRenderer);
    r.mesh = `builtin:${mesh}`;
    r.material = material;
    r.occlusion = role;
    const t = node.transform!;
    t.position.set(at[0], at[1], at[2]);
    t.scale.set(scale[0], scale[1], scale[2]);
    if (yaw) t.rotation = Quaternion.euler(0, yaw, 0);
    this.renderers.push(r);
    return r;
  }

  group(at: [number, number, number], levels: number[]): LODGroup {
    const g = GameObject.create("group").addComponent(LODGroup);
    g.levels = levels;
    g.size = 1;
    g.node.transform!.position.set(at[0], at[1], at[2]);
    this.groups.set(g, this.groups.size + 1);
    return g;
  }

  /** The scene's header, geometries and renderers: after the first step, once every slot is assigned. */
  private header(name: string, tier: { buffer: string; budget: number; views: number }): void {
    const L = this.lines;
    L.push(`scene ${name} ${BUFFERS[tier.buffer]} ${tier.budget} ${tier.views} ${this.service.slots}`);
    const rows: string[] = [];
    this.renderers.forEach((r, k) => {
      const meshes = r.lodMeshes() as readonly ModelMesh[];
      const bounds = new RendererBounds();
      bounds.update(meshes, new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), 0);
      const ids: number[] = [];
      for (const mesh of meshes) {
        const g = occluderGeometry(mesh);
        if (!g) continue;
        let id = this.geometries.get(g);
        if (id === undefined) {
          id = this.geometries.size + 1;
          this.geometries.set(g, id);
          L.push(`geometry ${id} ${hex64(g.diagonal)} ${g.positions.length / 3} ${g.errors.length}`);
          L.push(`pos ${[...g.positions].map(hex32).join(" ")}`);
          L.push(`idx ${[...g.indices].join(" ")}`);
          L.push(`err ${[...g.errors].map(hex32).join(" ")}`);
          L.push(`nbr ${[...g.neighbors].join(" ")}`);
        }
        ids.push(id);
      }
      const parent = r.node.parent?.getComponent(LODGroup) ?? null;
      const group = parent ? this.groups.get(parent)! : 0;
      const opaque = opaqueMaterial(r.materials[0] || r.material, meshes) ? 1 : 0;
      rows.push(`renderer ${k + 1} ${this.service.slotOf(r)} ${group} ${ROLES[r.occlusion as keyof typeof ROLES]} ${opaque} ${[...bounds.local].map(hex32).join(" ")} ${ids.join(" ")}`.trimEnd());
    });
    L.push(...rows);
  }

  private view(v: ViewAt): VisibilityView {
    const [cy, sy, cp, sp] = [Math.cos(v.yaw), Math.sin(v.yaw), Math.cos(v.pitch), Math.sin(v.pitch)];
    const forward: [number, number, number] = [sy * cp, sp, cy * cp];
    const right: [number, number, number] = [cy, 0, -sy];
    const up: [number, number, number] = [forward[1] * right[2] - forward[2] * right[1], forward[2] * right[0] - forward[0] * right[2], forward[0] * right[1] - forward[1] * right[0]];
    return makeView({ key: `v/${v.id}`, kind: v.kind, position: v.at, right, up, forward, projection: "perspective", fovY: Math.PI / 3, orthoHalfHeight: 0, near: 0.1, far: 200, widthPx: 1280, heightPx: 720, persistent: true, occlusion: v.occlusion });
  }

  /** Steps the World (the frame's gather), then selects `views` in order; `write` false for the loading frame. */
  frame(views: ViewAt[], write = true): void {
    this.engine.step(1 / 60);
    const L = this.lines;
    if (write) {
      L.push(`frame ${++this.frames} ${views.length}`);
      const world = this.engine.world;
      this.renderers.forEach((r, k) => {
        const e = r.gameObject.entity;
        L.push(`world ${k + 1} ${[...world.worldMatrix(e).subarray(e * 16, e * 16 + 16)].map(hex32).join(" ")}`);
      });
    }
    const slots = this.service.slots;
    views.forEach((at, k) => {
      const view = this.view(at);
      const result = this.service.select(view);
      if (!write) return;
      const v = result.view;
      const eye = v.position;
      L.push(`view ${k} ${at.id} ${KINDS[v.kind]} ${v.occlusion && v.projection === "perspective" ? 1 : 0} ${[eye[0], eye[1], eye[2], v.near, v.far, v.sx, v.sy].map(hex64).join(" ")} ${[...v.viewProjection].map(hex32).join(" ")} ${[...v.planes].map(hex32).join(" ")}`);
      const hid: number[] = [];
      for (let s = 0; s < slots; s++) {
        const hidden = result.hidden[s]!;
        if (hidden === 2) hid.push(s);
        L.push(`input ${k} ${s} ${result.levels[s]} ${hidden === 2 ? 0 : hidden}`);
      }
      const stats = this.service.occlusionStats(view.key);
      L.push(stats ? `ran ${k} ${stats.occluders} ${stats.triangles} ${stats.culled}` : `skip ${k}`);
      L.push(`hid ${k} ${hid.join(" ")}`.trimEnd());
    });
    if (write) L.push("end");
  }

  /** Steps once for the slots selecting `views`, writes the header, and loads the occlusion core (that frame is not written). */
  async start(name: string, tier: { buffer: "off" | "low" | "high"; budget: number; views: number }, views: ViewAt[]): Promise<void> {
    this.frame(views, false);
    const high = tier.buffer === "high";
    await loadOcclusionCore(high ? 320 : 256, high ? 180 : 128);
    await Promise.resolve();
    this.header(name, tier);
  }

  dispose(): void {
    this.engine.dispose();
  }
}

const camera = (id: number, at: [number, number, number], yaw = 0, pitch = 0, kind: ViewAt["kind"] = "camera", occlusion = true): ViewAt => ({ id, kind, at, yaw, pitch, occlusion });

/**
 * Walls, and things behind, inside, beside and in front of them, seen by three views of which the tier runs two:
 * occluders in front of and behind what they hide, partly covered boxes, a box inside a wall, one at a view's near
 * plane, a see-through wall, a narrow `auto` wall and a narrow `occluder` one, a sphere too detailed to occlude, every
 * role, an LODGroup of two renderers (its box their union) and one culled by its levels, more occluder triangles than
 * the budget (it takes the next that fits), and a view with no occluder in front of it.
 */
async function walls(seed: number): Promise<string[]> {
  const tier = { buffer: "low" as const, budget: 40, views: 2 };
  const s = await Scene.create(tier);
  try {
    const r = new Sequence(seed);
    Assets.addSource(Assets.fromObject({ "glass.material.json": { format: "myco.material@1", color: "#ffffff80" } }));
    s.add("cube", [0, 0, 6], [14, 9, 0.5]); // the big wall
    s.add("cube", [-9, 1, 9], [5.3, 7.1, 0.4], 0.2); // a second, turned
    s.add("cube", [8, -1, 12], [4.1, 6.3, 0.6], -0.3, "occluder");
    s.add("cube", [0, 0, 6], [1, 1, 0.3]); // inside the big wall
    s.add("cube", [0.3, 0.1, 0.25], [0.2, 0.2, 0.2]); // at the first view's near plane
    s.add("cube", [3, 6, 16], [9, 4, 0.5], 0, "auto", undefined, "glass.material.json"); // see-through
    s.add("cube", [-2, -5, 4], [7, 3, 0.001]); // narrow, auto: never an occluder
    s.add("cube", [5, 5, 3], [3, 3, 0.001], 0, "occluder"); // narrow, an occluder all the same
    s.add("sphere", [-4, 0, 3.5], [2.2, 2.2, 2.2]); // too many triangles to occlude
    s.add("cube", [1, -2, 5], [3.7, 2.2, 0.5], 0, "occludee"); // a wall that hides nothing
    s.add("quad", [-6, -3, 7], [6.5, 6.5, 1], 0, "occluder"); // two triangles: fits what the budget has left
    s.add("cube", [0.5, 0.4, 14], [1.3, 1.1, 1.2], 0, "none"); // behind, never hidden
    const near = s.group([0.4, -0.3, 11], [0.02, 0.01]);
    s.add("cube", [0.7, 0, 0], [0.8, 0.8, 0.8], 0, "auto", near);
    s.add("cube", [-1.5, 0.5, 0.4], [0.6, 0.9, 0.6], 0, "auto", near);
    const far = s.group([1, 1, 150], [0.5, 0.2]); // culled by its levels
    s.add("cube", [0, 0, 0], [1, 1, 1], 0, "auto", far);
    s.add("cube", [12, 2, 10], [2, 2, 2]); // partly behind the third wall
    for (let k = 0; k < 18; k++) {
      const at: [number, number, number] = [r.between(-11, 11), r.between(-6, 6), r.between(7, 28)];
      const size = r.between(0.3, 2.4);
      s.add("cube", at, [size, size * r.between(0.6, 1.4), size * r.between(0.6, 1.4)], r.between(-1, 1));
    }
    const views = (k: number): ViewAt[] => [
      camera(0, [0.3 + 0.05 * k, 0.1, 0], 0.01 * k, 0),
      camera(1, [r.between(-3, 3), r.between(-1, 1), r.between(-2, 1)], r.between(-0.25, 0.25), r.between(-0.1, 0.1)),
      camera(2, [r.between(-1, 1), 0, r.between(-2, 0)], r.between(-0.2, 0.2), 0), // the tier runs two: not this one…
      camera(3, [0, 0, 20], Math.PI, 0), // …nor this one, looking back from behind everything
    ];
    await s.start(`walls-${seed}`, tier, views(0));
    for (let k = 0; k < 5; k++) {
      if (k === 3) s.renderers[0]!.node.transform!.position.set(0.5, 0.2, 7);
      const v = views(k);
      if (k === 2) v[0]!.yaw = Math.PI; // the first view turned away from every wall: no occluder
      if (k === 4) v[1]!.occlusion = false; // the second does not ask: the third runs
      s.frame(v);
    }
    return s.lines;
  } finally {
    s.dispose();
  }
}

/** The scene view keeps one of the tier's views for itself, and a view backs off after sixty frames of hiding little. */
async function reservedAndBackoff(): Promise<string[]> {
  const tier = { buffer: "high" as const, budget: 100, views: 2 };
  const s = await Scene.create(tier);
  try {
    s.add("cube", [0, 0, 5], [12, 8, 0.5]);
    s.add("cube", [0, 0, 9], [1, 1, 1]); // hidden from the views in front of the wall
    s.add("cube", [10, 0, 7], [0.5, 0.5, 0.5]); // beside it, where no wall covers it
    const views: ViewAt[] = [camera(0, [0, 0, 0]), camera(1, [0.5, 0, -1], 0.05), camera(2, [-0.5, 0.2, 0], -0.02, 0, "sceneView"), camera(3, [0, 0, 15], Math.PI, 0, "probe")];
    // (loading without the scene view: the reservation is the selection's state, and the loading frame is not written)
    await s.start("reserved", tier, views.slice(0, 2));
    // The first frame both cameras run: the scene view reserves its view only once it is reached, after them. From the
    // next, the first camera runs (its limit one, the scene view reserving the other), the second does not, the scene
    // view does; the probe never does.
    for (let k = 0; k < 3; k++) s.frame(views);
    // The scene view is not drawn: it still reserves its view (until it expires), so the second camera still does not run.
    const cameras = views.slice(0, 2);
    s.frame(cameras);
    // The scene view drawn without occlusion gives its view back: both cameras run, ahead of it.
    s.frame([views[2]!, ...cameras].map((v) => (v.kind === "sceneView" ? { ...v, occlusion: false } : v)));
    s.frame(cameras);
    // The probe alone, sixty-odd frames: the wall and the box in front hide nothing; it pauses after sixty, for sixty.
    const probe = [views[3]!];
    for (let k = 0; k < 64; k++) s.frame(probe);
    return s.lines;
  } finally {
    s.dispose();
  }
}

const results: string[] = [];
afterAll(() => Graphics._configure(defaultGraphics()));

describe("the occlusion stage's vectors, from the visibility service (ADR 0827, task B5)", () => {
  it("are what the occlusion pass decides for the seeded scenes", async () => {
    results.push(...(await walls(7)), ...(await walls(1234)), ...(await reservedAndBackoff()));
    const text = results.join("\n") + "\n";
    if (process.env.MYCO_WRITE_VECTORS === "1" || !existsSync(OUT)) {
      writeFileSync(OUT, text);
      return;
    }
    // (compared whole: a difference means the pass or this file changed, and the vectors are to be written again)
    // A checkout may hold the file with Windows line endings (git's autocrlf): the lines are compared, not the endings.
    expect(readFileSync(OUT, "utf8").replace(/\r\n/g, "\n") === text, "the committed vectors are not what the occlusion pass decides now").toBe(true);
  });
});
