// A World's part in the global distance field on the core frame (CM4 task D8c1), over the null-device build: the field
// instance table (33), what a mesh is in the field and its voxels, the frame's rules, the rows' colours. What the core
// makes of them is `native/render/crates/render-core/tests/distance_field.rs`'. The drawables are made by the test's own
// row writer, through the calls every row writer makes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets, Engine, Environment, GameObject, SceneManager } from "../../../../myco";
import { World } from "../../../core/World";
import type { MeshField } from "../../../models/distanceField/format";
import { loadMeshes, type ModelMesh } from "../../../scene/models";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { giRules } from "../../gi/giRules";
import { textureMeans } from "../../gi/textureMeans";
import { Graphics } from "../../Graphics";
import {
  DRAWABLE,
  FIELD_INSTANCE,
  FIELD_INSTANCE_FLAGS,
  FIELD_SHAPE_BOX,
  FIELD_SHAPE_MESH,
  FIELD_SHAPE_NONE,
  FIELD_SHAPE_SPHERE,
  GI_GATHER_WORLD_PROBES,
  GI_REFLECTION_RAYS_OFF,
  GLOBAL_ILLUMINATION,
  MATERIAL,
  MATERIAL_SURFACE_CUTOUT,
  MATERIAL_SURFACE_OPAQUE,
  MESH,
  MESH_FIELD,
  SHADING_MODEL_UNLIT,
  TERRAIN,
} from "../abi";
import type { CoreHost, FrameInputs } from "../CoreHost";
import type { RowTableId } from "../CoreMemory";
import { HANDLE_INDEX_MASK, type MaterialSurface } from "../MeshWriter";
import { CoreSurface } from "./CoreSurface";
import { distanceFieldRows, fieldRowsOf, type FieldRows } from "./distanceFieldRows";
import { registerRowWriter, type RowWriter } from "./hooks";

// (the writer under test is the one registered below)
vi.mock("./parts", () => ({}));

/** Just enough DOM for a surface in Node (as `terrainRows.test.ts`). */
function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 800, height: 450, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
  return { clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement;
}

const UV = [0, 0, 1, 1];
const LOOK: MaterialSurface = { baseColor: [1, 1, 1, 1], metallic: 0, roughness: 1, normalScale: 1, emissive: [0, 0, 0], baseColorTexture: 0, normalTexture: 0, metalRoughTexture: 0, emissiveTexture: 0, uvTransform: UV, sampler: 0, surfaceFlags: 0, geometryFlags: 0, reactive: 0 };

let host!: CoreHost;
let rows!: FieldRows;
let surface!: CoreSurface;
let engine!: Engine;
let offs: (() => void)[] = [];
let tier = "";
/** What the test's writer does in its next `sync`, and the frame's records as the writers left them. */
let work: (() => void) | null = null;
/** The same of its `write`, where the World's rows make their drawables. */
let late: (() => void) | null = null;
let records: DataView | null = null;
/** The blocks the core was sent, and whether it takes them. */
let sent: Uint8Array[] = [];
let takes = true;
let lost = 0;

beforeEach(async () => {
  tier = Graphics.quality;
  Graphics._apply("High");
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  engine = await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  sent = [];
  takes = true;
  records = null;
  offs = [
    registerRowWriter(() => (context): RowWriter => {
      host = context.host;
      return {
        sync() {
          work?.();
          work = null;
        },
        write() {
          late?.();
          late = null;
        },
      };
    }),
    registerRowWriter(() => distanceFieldRows),
    registerRowWriter(() => (): RowWriter => ({
      sync() {},
      prepare(_capacities, settings: FrameInputs) {
        const { data, length } = settings.records!;
        records = new DataView(data.buffer.slice(0, length));
      },
    })),
  ];
  surface = new CoreSurface(fakeDom(), World.require().settings, "runtime", { device: "null" });
  expect(await surface.started).toBe(true);
  rows = fieldRowsOf(host);
  lost = 0;
  rows.bytes = {
    get lost() {
      return lost;
    },
    send(block) {
      if (takes) sent.push(block);
      return takes;
    },
  };
  for (const table of [DRAWABLE, MESH, MATERIAL, TERRAIN]) host.reserve(table.id as RowTableId, 64);
  frame();
});

afterEach(() => {
  work = late = null;
  surface.dispose();
  for (const off of offs) off();
  Graphics._apply(tier);
  Assets.clearSources();
  engine.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function frame(does?: () => void): void {
  const world = World.require();
  work = does ?? null;
  engine.step(1 / 60);
  surface.sync(world);
  surface.render(world);
}

/** The core's live rows of table 33. */
function field() {
  const t = host.table(FIELD_INSTANCE), out = [];
  for (let row = 1; row < t.flags.length; row++) {
    if ((t.flags[row]! & FIELD_INSTANCE_FLAGS.LIVE) === 0) continue;
    out.push({
      shown: (t.flags[row]! & FIELD_INSTANCE_FLAGS.ENABLED) !== 0,
      cutout: (t.flags[row]! & FIELD_INSTANCE_FLAGS.CUTOUT) !== 0,
      drawable: t.drawable[row]!,
      terrain: t.terrain[row]!,
      heights: Array.from(t.heights.subarray(row * 2, row * 2 + 2)),
      albedo: Array.from(t.albedo.subarray(row * 4, row * 4 + 4), (v) => Math.round(v * 1e4) / 1e4),
      emission: Array.from(t.emission.subarray(row * 3, row * 3 + 3), (v) => Math.round(v * 1e4) / 1e4),
    });
  }
  return out;
}

const shapeOf = (mesh: number): number => host.table(MESH).fieldShape[mesh & HANDLE_INDEX_MASK]!;
const material = (handle: number, look: Partial<MaterialSurface> = {}, kind: number = MATERIAL_SURFACE_OPAQUE): void => {
  host.meshes.writeMaterial(handle, kind, 0, 0, 0, UV, 1);
  host.meshes.writeMaterialSurface(handle, { ...LOOK, ...look });
};

/** Two triangles a group, group 1's three times group 0's area. */
const quads = (groups = 2): ModelMesh => ({
  name: "quads",
  surfaces: [],
  data: {
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 2, 0, 0, 5, 0, 0, 5, 1, 0, 2, 1, 0]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
    groups: groups === 1 ? [] : [{ start: 0, count: 6, materialIndex: 0 }, { start: 6, count: 6, materialIndex: 1 }],
  },
}) as unknown as ModelMesh;

const voxels = (): MeshField => ({ dims: [8, 9, 10], mipDims: [4, 5, 5], min: [-1, -2, -3], voxel: 0.25, flags: 1, triangles: 2, voxels: new Uint8Array(720).fill(7), mip: new Uint8Array(100).fill(9) });
const fielded = (): ModelMesh => ({ ...quads(1), distanceField: { key: "k", field: voxels() } });

/** A drawable, a mesh row and `n` material rows, as a row writer makes them. */
function rowsFor(n = 1) {
  const out = { drawable: host.alloc(DRAWABLE.id), mesh: host.alloc(MESH.id), materials: [...host.allocRun(MATERIAL.id, n)] };
  for (const m of out.materials) material(m);
  return out;
}

describe("distanceFieldRows (CM4 task D8c1)", () => {
  it("says the frame's rules in its record, and nothing where the tier has no field or the scene keeps its bake", () => {
    const at = (name: keyof typeof GLOBAL_ILLUMINATION.fields): number => GLOBAL_ILLUMINATION.fields[name].offset;
    const of = (quality: string) => {
      Graphics._apply(quality);
      frame();
      return records!;
    };
    let fields = 0;
    for (const quality of ["Low", "Medium", "High", "Ultra"]) {
      const r = of(quality), { tier } = Graphics;
      const want = giRules(tier.globalIllumination, tier.tracedReflections, { webgpu: true, manyLights: tier.manyLights !== "off", indirectLighting: "auto" }).field;
      if (want === null) {
        expect(r.byteLength).toBe(0);
        continue;
      }
      fields++;
      expect(r.getUint16(0, true)).toBe(GLOBAL_ILLUMINATION.opcode);
      expect([r.getUint16(at("fieldSize"), true), r.getUint16(at("fieldSteps"), true), r.getUint32(at("fieldAtlasBytes"), true), r.getUint32(at("fieldInstances"), true), r.getUint16(at("fieldMeshes"), true)]).toEqual([want.fieldSize, want.steps, want.atlasBytes, want.instances, want.meshFields]);
    }
    expect(fields).toBeGreaterThan(1);
    const r = of("High");
    expect(r.getUint8(at("gather"))).toBeGreaterThanOrEqual(GI_GATHER_WORLD_PROBES);
    expect(r.getUint16(at("probeRays"), true)).toBeGreaterThan(0);
    expect(of("Low").byteLength).toBe(0);
    expect(rows.following).toBe(false);
    // many lights alone ask for the field, and for nothing of the indirect light
    Graphics._apply("High");
    const env = GameObject.create("env").addBehavior(Environment, { indirectLighting: "baked" } as never) as Environment;
    frame();
    if (Graphics.tier.manyLights === "off") expect(records!.byteLength).toBe(0);
    else {
      expect(records!.getUint16(at("fieldSize"), true)).toBeGreaterThan(0);
      expect(records!.getUint16(at("probeRays"), true)).toBe(0);
      expect(records!.getUint8(at("reflectionRays"))).toBe(GI_REFLECTION_RAYS_OFF);
    }
    env.enabled = false;
    frame();
    expect(records!.getUint16(at("probeRays"), true)).toBeGreaterThan(0);
  });

  it("writes a row a drawable, with its shape, and frees it with the drawable", () => {
    let a!: ReturnType<typeof rowsFor>, b!: ReturnType<typeof rowsFor>;
    frame(() => {
      a = rowsFor();
      b = rowsFor();
      rows.hold(a.drawable, a.mesh, quads(1), "builtin:cube", a.materials, true);
      rows.hold(b.drawable, b.mesh, quads(1), "builtin:sphere", b.materials, false);
    });
    frame(); // (the table's first rows are there from the frame after they were asked for)
    expect(field().map((r) => [r.drawable, r.terrain, r.shown])).toEqual([[a.drawable, 0, true], [b.drawable, 0, false]]);
    expect([shapeOf(a.mesh), shapeOf(b.mesh)]).toEqual([FIELD_SHAPE_BOX, FIELD_SHAPE_SPHERE]);
    frame(() => rows.show(b.drawable, true));
    expect(field().map((r) => r.shown)).toEqual([true, true]);
    frame(() => rows.drop(a.drawable));
    frame();
    frame();
    expect(field().map((r) => r.drawable)).toEqual([b.drawable]);
    expect(rows.counts).toEqual({ rows: 1, withoutField: 0 });
  });

  it("hands a mesh's voxels over once, however many draw it, and again only when the core had no room", () => {
    const mesh = fielded();
    let a!: ReturnType<typeof rowsFor>, b!: ReturnType<typeof rowsFor>;
    takes = false;
    frame(() => {
      a = rowsFor();
      b = rowsFor();
      rows.hold(a.drawable, a.mesh, mesh, "asset:m.glb", a.materials, true);
      rows.hold(b.drawable, a.mesh, mesh, "asset:m.glb", b.materials, true);
    });
    frame();
    expect(sent.length).toBe(0);
    // it waits as a mesh of voxels, which the core counts as one it does not have yet
    expect(shapeOf(a.mesh)).toBe(FIELD_SHAPE_MESH);
    takes = true;
    for (let i = 0; i < 4; i++) frame();
    expect(sent.length).toBe(1);
    const block = sent[0]!, at = new DataView(block.buffer), f = MESH_FIELD.fields, want = voxels();
    expect([at.getUint16(0, true), at.getUint16(2, true), at.getUint32(f.mesh.offset, true)]).toEqual([MESH_FIELD.opcode, MESH_FIELD.version, a.mesh]);
    expect([0, 1, 2].map((k) => at.getFloat32(f.min.offset + k * 4, true))).toEqual(want.min);
    expect([0, 1, 2].map((k) => at.getUint16(f.dims.offset + k * 2, true))).toEqual(want.dims);
    expect([at.getFloat32(f.voxel.offset, true), at.getUint16(f.flags.offset, true)]).toEqual([0.25, 1]);
    const head = MESH_FIELD.stride + 64;
    expect(block.subarray(MESH_FIELD.stride, head).every((v) => v === 0)).toBe(true);
    expect(block.length).toBe(head + 720 + 100);
    expect([block[head], block[head + 719], block[head + 720], block[block.length - 1]]).toEqual([7, 7, 9, 9]);
    // a core that has lost them (a worker started in another's place) is sent them again
    lost++;
    for (let i = 0; i < 3; i++) frame();
    expect(sent.length).toBe(2);
    expect(sent[1]).toEqual(block);
  });

  it("makes the row of a drawable made in the frame in the next, and asks the core for none it has no room for", () => {
    let a!: ReturnType<typeof rowsFor>;
    const mesh = quads(1);
    frame(() => void (a = rowsFor()));
    const refused = host.diagnostics().createRefused;
    late = () => rows.hold(a.drawable, a.mesh, mesh, "builtin:cube", a.materials, true);
    frame();
    expect([field().length, host.diagnostics().createRefused]).toEqual([0, refused]);
    frame();
    expect([field().length, host.diagnostics().createRefused]).toEqual([1, refused]);
  });

  it("counts what draws a mesh with no field, whose shape is none", () => {
    let a!: ReturnType<typeof rowsFor>;
    frame(() => {
      a = rowsFor();
      host.table(MESH).fieldShape[a.mesh & HANDLE_INDEX_MASK] = FIELD_SHAPE_BOX;
      rows.hold(a.drawable, a.mesh, quads(1), "asset:people.glb", a.materials, true);
    });
    frame();
    expect(rows.counts).toEqual({ rows: 1, withoutField: 1 });
    expect(shapeOf(a.mesh)).toBe(FIELD_SHAPE_NONE);
    expect(sent.length).toBe(0);
  });

  it("gives a mesh drawn in its node's space its model's field and the way there", async () => {
    // one triangle under a node five metres up and twice as large
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const gltf = {
      asset: { version: "2.0" },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [{ name: "Part", mesh: 0, translation: [0, 5, 0], scale: [2, 2, 2] }],
      meshes: [{ name: "Part", primitives: [{ attributes: { POSITION: 0 } }] }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }],
      bufferViews: [{ buffer: 0, byteLength: 36 }],
      buffers: [{ byteLength: 36, uri: `data:application/octet-stream;base64,${Buffer.from(positions.buffer).toString("base64")}` }],
    };
    const file = `data:model/gltf+json;base64,${Buffer.from(JSON.stringify(gltf)).toString("base64")}`;
    Assets.addSource(Assets.fromObject({ "m.gltf": file, "m.gltf.meta.json": { format: "myco.import@1", pivots: "node" } }));
    const [own] = await loadMeshes("asset:m.gltf#Part");
    const [twin] = await loadMeshes("asset:m.gltf#Part#model");
    Object.assign(twin!, { distanceField: { key: "k", field: voxels() } });
    expect(own!.data).not.toBe(twin!.data);
    frame(() => {
      const a = rowsFor();
      rows.hold(a.drawable, a.mesh, own!, "asset:m.gltf#Part", a.materials, true);
    });
    frame();
    expect(sent.length).toBe(1);
    const at = new DataView(sent[0]!.buffer), m = Array.from({ length: 16 }, (_, k) => at.getFloat32(MESH_FIELD.stride + k * 4, true));
    const pose = twin!.pose!, p = [1, 2, 3];
    // a point in the model's space is where the inverse puts it in the node's, and the pose puts it back
    const local = [0, 1, 2].map((r) => m[r]! * p[0]! + m[4 + r]! * p[1]! + m[8 + r]! * p[2]! + m[12 + r]!);
    [0, 1, 2].forEach((k) => expect(local[k]! * pose.scale[k]! + pose.position[k]!).toBeCloseTo(p[k]!, 4));
    expect(m[13]).not.toBe(0);
  });

  it("mixes a row's colours by its materials' areas, and follows them", () => {
    let a!: ReturnType<typeof rowsFor>;
    const mesh = quads();
    frame(() => {
      a = rowsFor(2);
      material(a.materials[0]!, { baseColor: [1, 0, 0, 1] });
      material(a.materials[1]!, { baseColor: [0, 1, 0, 0.5], emissive: [0, 0, 4] }, MATERIAL_SURFACE_CUTOUT);
      rows.hold(a.drawable, a.mesh, mesh, "asset:m.glb", a.materials, true);
    });
    frame();
    expect(field()[0]).toMatchObject({ albedo: [0.25, 0.75, 0, 0.625], emission: [0, 0, 3], cutout: true });
    frame(() => {
      material(a.materials[1]!, { baseColor: [0, 0, 2, 1], emissive: [9, 9, 9] });
      host.table(MATERIAL).shadingModel[a.materials[1]! & HANDLE_INDEX_MASK] = SHADING_MODEL_UNLIT;
    });
    // an unlit surface gives its colour as light and reflects nothing
    expect(field()[0]).toMatchObject({ albedo: [0.25, 0, 0, 1], emission: [0, 0, 1.5], cutout: false });
    // another texture of the same colour: the row it is drawn with is what says so
    vi.spyOn(textureMeans, "ofPath").mockImplementation((path) => (path === "asset:rust.png" ? [0.5, 1, 1, 1] : null));
    rows.textureOf = (handle, which) => (handle === a.materials[0] && which === 0 ? "asset:rust.png" : null);
    frame();
    expect(field()[0]!.albedo).toEqual([0.25, 0, 0, 1]);
    frame(() => material(a.materials[0]!, { baseColor: [1, 0, 0, 1], baseColorTexture: 0x400001 }));
    expect(field()[0]!.albedo).toEqual([0.125, 0, 0, 1]);
  });

  it("writes a terrain's row again when its heights change under it", () => {
    let ground = 0;
    const colour = [0.2, 0.3, 0.1];
    const writes = vi.spyOn(host.meshes, "markWritten");
    const written = (): number => writes.mock.calls.splice(0).filter(([table]) => table === FIELD_INSTANCE).length;
    const says = (heights: number, shown = true) => () => rows.terrain(ground, shown, heights, -2, 7, colour);
    frame(() => {
      ground = host.alloc(TERRAIN.id);
      says(1)();
    });
    frame(says(1));
    expect(field()).toEqual([{ shown: true, cutout: false, drawable: 0, terrain: ground, heights: [-2, 7], albedo: [0.2, 0.3, 0.1, 1], emission: [0, 0, 0] }]);
    written();
    frame(says(1));
    expect(written()).toBe(0);
    frame(says(2));
    expect(written()).toBe(1);
    frame(says(2, false));
    expect(field()[0]!.shown).toBe(false);
    frame(() => rows.dropTerrain(ground));
    frame();
    frame();
    expect(field()).toEqual([]);
  });

  it("holds nothing while there is no field, and asks to be told again when there is one", () => {
    let a!: ReturnType<typeof rowsFor>;
    const hold = (): void => rows.hold(a.drawable, a.mesh, quads(1), "builtin:cube", a.materials, true);
    frame(() => {
      a = rowsFor();
      hold();
    });
    frame();
    expect(field().length).toBe(1);
    const version = rows.version;
    Graphics._apply("Low");
    frame();
    frame();
    frame(hold);
    expect([field().length, rows.counts.rows, rows.version]).toEqual([0, 0, version]);
    Graphics._apply("High");
    frame();
    expect(rows.version).toBe(version + 1);
    frame(hold);
    frame();
    expect(field().map((r) => r.drawable)).toEqual([a.drawable]);
  });

  it("writes no row in a steady frame and allocates nothing", async () => {
    let first!: ReturnType<typeof rowsFor>;
    frame(() => {
      for (let i = 0; i < 20; i++) {
        const a = rowsFor(2);
        if (i === 0) first = a;
        rows.hold(a.drawable, a.mesh, quads(), "builtin:cube", a.materials, true);
      }
    });
    for (let i = 0; i < 4; i++) frame();
    expect(field().length).toBe(20);
    const writes = vi.spyOn(host.meshes, "markWritten");
    frame();
    expect(writes).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    const own = /render\/core\/frame\/(distanceFieldRows|fieldColours)\.ts/;
    const steady = () => frame();
    expect(await steadyAllocations(own, steady, { tries: 40 })).toEqual([]);
    let on = false;
    const blinks = () => rows.show(first.drawable, (on = !on));
    expect(await steadyAllocations(own, () => frame(blinks), { tries: 40 })).toEqual([]);
  }, 120_000);
});
