// ADR 0781 §3: the cluster records' word constants and the WGSL generated from them agree. The WGSL is laid out here
// with WGSL's own rules (storage address space), independently of the generator, and each field's byte offset is
// compared with its word constant.
import { describe, expect, it } from "vitest";
import {
  BIN,
  BIN_MAP,
  CLUSTER,
  CLUSTER_DRAW_VERTICES,
  COUNTERS,
  DRAW_ARGS,
  GROUP,
  INSTANCE,
  MAX_VISIBLE_SLOTS,
  MESH,
  NODE_SLOT,
  QUEUE,
  RECORDS,
  VERTEX,
  VIEW,
  VISIBLE,
  WORK_ITEM,
  clusterWgsl,
  wgslStruct,
  type GpuRecord,
} from "./layout";

/** WGSL size and alignment (bytes) of the types the structs use. */
const LAYOUT: Record<string, readonly [size: number, align: number]> = {
  f32: [4, 4],
  u32: [4, 4],
  i32: [4, 4],
  "atomic<u32>": [4, 4],
  vec2f: [8, 8],
  vec2u: [8, 8],
  vec3f: [12, 16],
  vec3u: [12, 16],
  vec4f: [16, 16],
  vec4u: [16, 16],
  mat4x4f: [64, 16],
};

function sizeAlign(type: string): readonly [number, number] {
  const array = /^array<(\w+), (\d+)>$/.exec(type);
  if (array) {
    const [size, align] = sizeAlign(array[1]!);
    return [Math.ceil(size / align) * align * Number(array[2]), align];
  }
  const known = LAYOUT[type];
  if (!known) throw new Error(`unknown type ${type}`);
  return known;
}

/** Every struct in `wgsl`: its fields' byte offsets by name, and its size. */
function structs(wgsl: string): Map<string, { offsets: Map<string, number>; size: number }> {
  const out = new Map<string, { offsets: Map<string, number>; size: number }>();
  for (const m of wgsl.matchAll(/struct (\w+) \{\n([\s\S]*?)\n\}/g)) {
    const offsets = new Map<string, number>();
    let end = 0;
    let structAlign = 4;
    for (const line of m[2]!.split("\n")) {
      const f = /^\s*(\w+): (.+),$/.exec(line);
      if (!f) throw new Error(`unparsed field line: ${line}`);
      const [size, align] = sizeAlign(f[2]!);
      const at = Math.ceil(end / align) * align;
      offsets.set(f[1]!, at);
      end = at + size;
      structAlign = Math.max(structAlign, align);
    }
    out.set(m[1]!, { offsets, size: Math.ceil(end / structAlign) * structAlign });
  }
  return out;
}

/** WGSL `const NAME: u32 = …u;` values. */
function u32Constants(wgsl: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of wgsl.matchAll(/^const (\w+): u32 = (0x[0-9a-f]+|\d+)u;$/gm)) out.set(m[1]!, Number(m[2]));
  return out;
}

/** Each record's word constants, by struct name, with the field name each constant key stands for. */
const CONSTANTS: Record<string, { words: number; fields: Record<string, number> }> = {
  ClusterVertex: { words: VERTEX.WORDS, fields: { position: VERTEX.POSITION, normal: VERTEX.NORMAL, uv: VERTEX.UV, tangent: VERTEX.TANGENT, lightmapUv: VERTEX.LIGHTMAP_UV } },
  ClusterMeshRecord: {
    words: MESH.WORDS,
    fields: { firstNode: MESH.FIRST_NODE, firstGroup: MESH.FIRST_GROUP, firstCluster: MESH.FIRST_CLUSTER, firstPage: MESH.FIRST_PAGE, nodes: MESH.NODES, groups: MESH.GROUPS, clusters: MESH.CLUSTERS, surfaces: MESH.SURFACES },
  },
  ClusterNodeSlot: { words: NODE_SLOT.WORDS, fields: { sphere: NODE_SLOT.SPHERE, boxMin: NODE_SLOT.BOX_MIN, error: NODE_SLOT.ERROR, boxMax: NODE_SLOT.BOX_MAX, child: NODE_SLOT.CHILD } },
  ClusterGroup: { words: GROUP.WORDS, fields: { firstCluster: GROUP.FIRST_CLUSTER, clusters: GROUP.CLUSTERS, page: GROUP.PAGE, flags: GROUP.FLAGS } },
  Cluster: {
    words: CLUSTER.WORDS,
    fields: { sphere: CLUSTER.SPHERE, boxMin: CLUSTER.BOX_MIN, error: CLUSTER.ERROR, boxMax: CLUSTER.BOX_MAX, packed: CLUSTER.PACKED, vertex: CLUSTER.VERTEX, index: CLUSTER.INDEX, color: CLUSTER.COLOR, refined: CLUSTER.REFINED },
  },
  ClusterInstance: {
    words: INSTANCE.WORDS,
    fields: {
      world: INSTANCE.WORLD,
      previous: INSTANCE.PREVIOUS,
      scaleOffset: INSTANCE.SCALE_OFFSET,
      boxMin: INSTANCE.BOX_MIN,
      errorScale: INSTANCE.ERROR_SCALE,
      boxMax: INSTANCE.BOX_MAX,
      mesh: INSTANCE.MESH,
      firstBin: INSTANCE.FIRST_BIN,
      flags: INSTANCE.FLAGS,
      layers: INSTANCE.LAYERS,
      pad: INSTANCE.PAD,
    },
  },
  ClusterBinMap: { words: BIN_MAP.WORDS, fields: { camera: BIN_MAP.CAMERA, shadow: BIN_MAP.SHADOW } },
  ClusterView: {
    words: VIEW.WORDS,
    fields: {
      planes: VIEW.PLANES,
      clip: VIEW.CLIP,
      pyramidClip: VIEW.PYRAMID_CLIP,
      eye: VIEW.EYE,
      pixelScale: VIEW.PIXEL_SCALE,
      pixelError: VIEW.PIXEL_ERROR,
      near: VIEW.NEAR,
      minSize: VIEW.MIN_SIZE,
      planeCount: VIEW.PLANE_COUNT,
      flags: VIEW.FLAGS,
      binSet: VIEW.BIN_SET,
      layers: VIEW.LAYERS,
      visibleFirst: VIEW.VISIBLE_FIRST,
      visibleCapacity: VIEW.VISIBLE_CAPACITY,
      firstArgs: VIEW.FIRST_ARGS,
      firstQueue: VIEW.FIRST_QUEUE,
    },
  },
  ClusterQueue: {
    words: QUEUE.WORDS,
    fields: { count: QUEUE.COUNT, dispatchX: QUEUE.DISPATCH_X, dispatchY: QUEUE.DISPATCH_Y, dispatchZ: QUEUE.DISPATCH_Z, first: QUEUE.FIRST, capacity: QUEUE.CAPACITY, dropped: QUEUE.DROPPED, pad: QUEUE.PAD },
  },
  ClusterWorkItem: { words: WORK_ITEM.WORDS, fields: { instance: WORK_ITEM.INSTANCE, index: WORK_ITEM.INDEX } },
  ClusterVisible: { words: VISIBLE.WORDS, fields: { instance: VISIBLE.INSTANCE, cluster: VISIBLE.CLUSTER } },
  ClusterBin: { words: BIN.WORDS, fields: { count: BIN.COUNT, start: BIN.START, cursor: BIN.CURSOR, pad: BIN.PAD } },
  ClusterDrawArgs: { words: DRAW_ARGS.WORDS, fields: { vertexCount: DRAW_ARGS.VERTEX_COUNT, instanceCount: DRAW_ARGS.INSTANCE_COUNT, firstVertex: DRAW_ARGS.FIRST_VERTEX, firstInstance: DRAW_ARGS.FIRST_INSTANCE } },
  ClusterCounters: {
    words: COUNTERS.WORDS,
    fields: {
      visibleInstances: COUNTERS.VISIBLE_INSTANCES,
      visibleClusters: COUNTERS.VISIBLE_CLUSTERS,
      triangles: COUNTERS.TRIANGLES,
      testedClusters: COUNTERS.TESTED_CLUSTERS,
      droppedNodes: COUNTERS.DROPPED_NODES,
      droppedClusters: COUNTERS.DROPPED_CLUSTERS,
      droppedVisible: COUNTERS.DROPPED_VISIBLE,
      pad: COUNTERS.PAD,
    },
  },
};

describe("cluster GPU records (ADR 0781 §3)", () => {
  const wgsl = clusterWgsl();
  const parsed = structs(wgsl);
  const constants = u32Constants(wgsl);

  it("generates a struct for every record, and every record has its word constants here", () => {
    expect([...parsed.keys()].filter((n) => !n.endsWith("Atomic")).sort()).toEqual(Object.keys(CONSTANTS).sort());
  });

  for (const [name, { words, fields }] of Object.entries(CONSTANTS)) {
    it(`${name}: WGSL puts every field at its word constant and the struct is WORDS long`, () => {
      const struct = parsed.get(name)!;
      expect(struct.size).toBe(words * 4);
      expect(Object.fromEntries([...struct.offsets].map(([field, bytes]) => [field, bytes / 4]))).toEqual(fields);
      // The atomic form, where there is one, has the same layout.
      const atomic = parsed.get(`${name}Atomic`);
      if (atomic) expect(atomic).toEqual(struct);
    });
  }

  it("emits each record's word constants into the WGSL, matching the TypeScript ones", () => {
    expect(constants.get("CLUSTER_WORDS")).toBe(CLUSTER.WORDS);
    expect(constants.get("CLUSTER_VERTEX")).toBe(CLUSTER.VERTEX);
    expect(constants.get("CLUSTER_VERTEX_WORDS")).toBe(VERTEX.WORDS);
    expect(constants.get("CLUSTER_VERTEX_LIGHTMAP_UV")).toBe(VERTEX.LIGHTMAP_UV);
    expect(constants.get("CLUSTER_VIEW_FIRST_QUEUE")).toBe(VIEW.FIRST_QUEUE);
    expect(constants.get("CLUSTER_INSTANCE_FIRST_BIN")).toBe(INSTANCE.FIRST_BIN);
    expect(constants.get("CLUSTER_NODE_SLOT_CHILD")).toBe(NODE_SLOT.CHILD);
    expect(constants.get("CLUSTER_DRAW_VERTICES")).toBe(CLUSTER_DRAW_VERTICES);
    expect(constants.get("CLUSTER_NONE")).toBe(0xffffffff);
    expect(constants.get("CLUSTER_FINER_RESIDENT")).toBe(0x80000000);
  });

  it("declares no WGSL name twice", () => {
    const names = [...wgsl.matchAll(/^(?:const|struct) (\w+)/gm)].map((m) => m[1]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("makes atomic forms only of records with atomic fields, with atomic<u32> exactly there", () => {
    const atomicNames = RECORDS.filter((r) => r.fields.some((f) => f.atomic)).map((r) => `${r.name}Atomic`);
    expect([...parsed.keys()].filter((n) => n.endsWith("Atomic")).sort()).toEqual(atomicNames.sort());
    expect(wgslStruct(RECORDS.find((r) => r.name === "ClusterBin")!, true)).toContain("count: atomic<u32>,\n  start: u32,\n  cursor: atomic<u32>,");
  });

  it("keeps a draw's vertices and the visible slots within their bit budgets", () => {
    expect(CLUSTER_DRAW_VERTICES).toBe(384);
    expect(MAX_VISIBLE_SLOTS).toBe(1 << 25);
  });

  it("refuses a record WGSL would lay out differently", () => {
    const misaligned: GpuRecord = { name: "Bad", words: 8, fields: [{ name: "a", word: 0, type: "u32" }, { name: "b", word: 1, type: "vec4f" }] };
    expect(() => wgslStruct(misaligned)).toThrow(/Bad\.b/);
    const gap: GpuRecord = { name: "Gap", words: 4, fields: [{ name: "a", word: 0, type: "u32" }, { name: "b", word: 2, type: "u32" }] };
    expect(() => wgslStruct(gap)).toThrow(/Gap\.b/);
    const short: GpuRecord = { name: "Short", words: 4, fields: [{ name: "a", word: 0, type: "vec3f" }] };
    expect(() => wgslStruct(short)).not.toThrow();
    const long: GpuRecord = { name: "Long", words: 2, fields: [{ name: "a", word: 0, type: "vec3f" }] };
    expect(() => wgslStruct(long)).toThrow(/Long is 16 bytes/);
    const atomicFloat: GpuRecord = { name: "AtomicFloat", words: 1, fields: [{ name: "a", word: 0, type: "f32", atomic: true }] };
    expect(() => wgslStruct(atomicFloat)).toThrow(/atomic but not u32/);
  });
});
