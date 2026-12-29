// The World's LODGroups as rows of the render core's LOD group table (ADR 0834, task F3), over the core's null-device
// build: each frame is `rows.sync(world)` and one core frame whose only feed is the rows' `prepare` and `write`, and
// the table is read back from the host the way the core's LOD stage reads it.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { Component } from "../../../core/Component";
import { component } from "../../../core/registry";
import { World } from "../../../core/World";
import type { ModelMesh } from "../../../scene/models";
import { LODGroup, MeshRenderer } from "../../meshRenderer";
import { registerLodMemberType } from "../../visibility/lodMember";
import type { LodMember, OcclusionRole } from "../../visibility/types";
import { LOD_GROUP, LOD_GROUP_FLAGS } from "../abi";
import { CoreHost } from "../CoreHost";
import type { CoreFeed } from "../feeds";
import { LodRows } from "./lodRows";

const world = (): World => World.require();
let host: CoreHost | null = null;
let rows: LodRows;
let frameNo = 0;
let engine: Engine;

async function makeHost(): Promise<void> {
  const holder: { rows: LodRows | null } = { rows: null };
  const feed: CoreFeed = {
    part: null,
    prepare: (_h, c, s) => holder.rows?.prepare(c, s),
    write: () => holder.rows?.write(),
    apply() {},
    detach() {},
  };
  host = await CoreHost.create([feed], { device: "null", wholeFrame: true });
  host.attachNullDevice();
  rows = new LodRows(host);
  holder.rows = rows;
}

function frame(world: World, count = 1): void {
  for (let i = 0; i < count; i++) {
    rows.sync(world);
    host!.frame({ frame: ++frameNo, dt: 1 / 60, time: frameNo / 60, origin: [0, 0, 0] });
  }
}

beforeEach(async () => {
  frameNo = 0;
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  engine = await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  await makeHost();
});

afterEach(() => {
  host?.dispose();
  host = null;
  Assets.clearSources();
});

/** A node with an `LODGroup` (three levels, size 2) holding `n` renderers of the unit cube. */
function groupOf(n: number): { node: GameObject; group: LODGroup; renderers: MeshRenderer[] } {
  const node = GameObject.create("group");
  const group = node.addBehavior(LODGroup, { levels: [0.5, 0.2, 0.05], size: 2 }) as LODGroup;
  const renderers: MeshRenderer[] = [];
  for (let i = 0; i < n; i++) {
    const child = GameObject.create(`m${i}`, { parent: node });
    renderers.push(child.addBehavior(MeshRenderer, { mesh: "builtin:cube" }) as MeshRenderer);
  }
  return { node, group, renderers };
}

/** A member kind a plugin would register (as the animation plugin's skinned mesh): no MeshRenderer. */
@component("test.LodRowProbe")
class RowProbe extends Component implements LodMember {
  readonly occlusion: OcclusionRole = "auto";
  readonly castShadows = true;
  lodMeshes(): readonly ModelMesh[] | null {
    return PROBE_MESHES;
  }
}
const PROBE_MESHES = [{ name: "probe", materials: [], surfaces: [], data: { positions: new Float32Array([-0.5, -0.5, -0.5, 0.5, 0.5, 0.5]), normals: null, uvs: null, indices: new Uint32Array(0), groups: [] } } as ModelMesh];
registerLodMemberType(RowProbe);

describe("LodRows", () => {
  it("costs nothing for a World with no LODGroup", () => {
    GameObject.create("cube").addBehavior(MeshRenderer, { mesh: "builtin:cube" });
    const lone = GameObject.create("cube2").addBehavior(MeshRenderer, { mesh: "builtin:cube" }) as MeshRenderer;
    frame(world());
    const v = rows.version;
    frame(world(), 10);
    expect(rows.groupRowOf(lone)).toBe(0);
    expect(host!.sent.lodGroups).toBe(0);
    expect(rows.version).toBe(v);
  });

  it("gives a group's members one live row holding the group's selection input", () => {
    const { node, renderers } = groupOf(2);
    node.transform!.position.set(1, 2, 3);
    const loose = GameObject.create("loose").addBehavior(MeshRenderer, { mesh: "builtin:cube" }) as MeshRenderer;
    frame(world());
    const [a, b] = renderers.map((r) => rows.groupRowOf(r));
    expect(a).toBeGreaterThan(0);
    expect(b).toBe(a);
    expect(rows.groupRowOf(loose)).toBe(0); // a lone member draws group 0
    const t = host!.table(LOD_GROUP);
    expect(t.flags[a!]! & LOD_GROUP_FLAGS.LIVE).toBe(LOD_GROUP_FLAGS.LIVE);
    expect(t.size[a!]).toBe(2);
    expect(t.count[a!]).toBe(3);
    expect(t.forceLevel[a!]).toBe(-1);
    expect(Array.from(t.heights.subarray(a! * 8, a! * 8 + 3))).toEqual([0.5, 0.2, 0.05].map(Math.fround));
    // The unit cubes sit at the group's node: the sphere is centred on it and encloses a unit cube.
    expect(t.sphere[a! * 4]).toBeCloseTo(1, 4);
    expect(t.sphere[a! * 4 + 1]).toBeCloseTo(2, 4);
    expect(t.sphere[a! * 4 + 2]).toBeCloseTo(3, 4);
    expect(t.sphere[a! * 4 + 3]).toBeGreaterThanOrEqual(0.5);
    expect(host!.sent.lodGroups).toBeGreaterThanOrEqual(1);
  });

  it("answers for a member of any registered kind, as it does for a MeshRenderer", () => {
    // (what a skinned mesh's drawer asks: `skinDrawer.ts`' `groupRowOf` is given the member the plugin made it with)
    const { node, renderers } = groupOf(1);
    const inside = GameObject.create("probe", { parent: node }).addBehavior(RowProbe) as RowProbe;
    const outside = GameObject.create("probe alone").addBehavior(RowProbe) as RowProbe;
    frame(world());
    const row = rows.groupRowOf(renderers[0]!);
    expect(row).toBeGreaterThan(0);
    const member: LodMember = inside;
    expect(rows.groupRowOf(member)).toBe(row);
    expect(rows.groupRowOf(outside)).toBe(0);
  });

  it("writes a still group once and follows a changed setting", () => {
    const { group, renderers } = groupOf(1);
    frame(world());
    const row = rows.groupRowOf(renderers[0]!);
    const v = rows.version;
    frame(world(), 5);
    expect(rows.version).toBe(v);
    expect(rows.groupRowOf(renderers[0]!)).toBe(row);
    // A value planted in a column survives frames in which nothing changed (the row is not written again) ...
    const t = host!.table(LOD_GROUP);
    t.fadeDuration[row] = 7;
    frame(world(), 2);
    expect(t.fadeDuration[row]).toBe(7);
    // ... and a changed setting is written into the row.
    group.forceLevel = 2;
    frame(world());
    expect(t.forceLevel[row]).toBe(2);
    group.size = 4;
    frame(world());
    expect(t.size[row]).toBe(4);
    expect(t.fadeDuration[row]).toBe(Math.fround(group.fadeDuration)); // the whole row is written, with the group's own fade
    expect(rows.groupRowOf(renderers[0]!)).toBe(row);
  });

  it("gives a destroyed group's row back", () => {
    const { node, renderers } = groupOf(2);
    frame(world());
    const row = rows.groupRowOf(renderers[0]!);
    expect(row).toBeGreaterThan(0);
    const before = rows.version;
    GameObject.destroy(node);
    engine.step(1 / 60); // the node goes at the end of the frame
    frame(world(), 3);
    expect(rows.groupRowOf(renderers[0]!)).toBe(0);
    expect(rows.groupRowOf(renderers[1]!)).toBe(0);
    expect(rows.version).toBeGreaterThan(before);
    expect(host!.table(LOD_GROUP).flags[row]! & LOD_GROUP_FLAGS.LIVE).toBe(0);
  });

  it("starts clean for another World after release, and forgets without throwing once the host is gone", async () => {
    const { renderers } = groupOf(1);
    const first = world();
    frame(first);
    const row = rows.groupRowOf(renderers[0]!);
    expect(row).toBeGreaterThan(0);
    rows.release();
    expect(rows.groupRowOf(renderers[0]!)).toBe(0);
    frame(first, 3);
    expect(host!.table(LOD_GROUP).flags[row]! & LOD_GROUP_FLAGS.LIVE).toBe(0);
    // Another World, the engine's own, with its own group.
    await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    const second = groupOf(1);
    frame(world());
    const next = rows.groupRowOf(second.renderers[0]!);
    expect(next).toBeGreaterThan(0);
    expect(host!.table(LOD_GROUP).flags[next]! & LOD_GROUP_FLAGS.LIVE).toBe(LOD_GROUP_FLAGS.LIVE);
    host!.dispose();
    expect(() => rows.forget()).not.toThrow();
    expect(rows.groupRowOf(second.renderers[0]!)).toBe(0);
  });
});
