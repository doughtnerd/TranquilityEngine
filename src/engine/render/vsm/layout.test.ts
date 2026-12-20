// ADR 0782 §1–§4: the virtual shadow maps' records, their word constants and the WGSL generated from them agree. The
// WGSL is laid out here with WGSL's own rules (storage address space), independently of the generator, and each field's
// byte offset is compared with its word constant.
import { describe, expect, it } from "vitest";
import { MAX_POOL_PAGES, RECORDS, vsmWgsl, BIN, BUCKET, CASTER, CLUSTER_PAIR_PARAMS, CLUSTER_PAIRS, CASTER_FLAGS, COUNTERS, DIRTY, DRAW_ARGS, ENTRY_FLAGS, ITEM, LIGHT, LIST, LISTS, MAP, NO_PAGE, PAGE_ENTRY, PAGE_MASK, PAIR, PARAMS, PHYSICAL, QUAD_ARGS } from "./layout";

/** WGSL size and alignment (bytes) of the types the structs use. */
const LAYOUT: Record<string, readonly [size: number, align: number]> = {
  f32: [4, 4],
  u32: [4, 4],
  i32: [4, 4],
  "atomic<u32>": [4, 4],
  vec3f: [12, 16],
  vec4f: [16, 16],
  vec4u: [16, 16],
  mat4x4f: [64, 16],
};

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
      const array = /^array<(\w+), (\d+)>$/.exec(f[2]!);
      const element = array ? LAYOUT[array[1]!] : undefined;
      const known = element ? ([Math.ceil(element[0] / element[1]) * element[1] * Number(array![2]), element[1]] as const) : LAYOUT[f[2]!];
      if (!known) throw new Error(`unknown type ${f[2]}`);
      const [size, align] = known;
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

/** Each record's word constants by struct name, with the field each constant stands for. */
const CONSTANTS: Record<string, { words: number; fields: Record<string, number> }> = {
  VsmClusterPairs: {
    words: CLUSTER_PAIRS.WORDS,
    fields: {
      stillFirst: CLUSTER_PAIRS.STILL_FIRST,
      stillCount: CLUSTER_PAIRS.STILL_COUNT,
      movingFirst: CLUSTER_PAIRS.MOVING_FIRST,
      movingCount: CLUSTER_PAIRS.MOVING_COUNT,
      rendered: CLUSTER_PAIRS.RENDERED,
      composed: CLUSTER_PAIRS.COMPOSED,
      staticPairs: CLUSTER_PAIRS.STATIC,
      compositePairs: CLUSTER_PAIRS.COMPOSITE,
      dropped: CLUSTER_PAIRS.DROPPED,
      capacity: CLUSTER_PAIRS.CAPACITY,
      pad0: CLUSTER_PAIRS.PAD0,
      pad1: CLUSTER_PAIRS.PAD1,
    },
  },
  VsmClusterPairParams: {
    words: CLUSTER_PAIR_PARAMS.WORDS,
    fields: { stillArgs: CLUSTER_PAIR_PARAMS.STILL_ARGS, movingArgs: CLUSTER_PAIR_PARAMS.MOVING_ARGS, capacity: CLUSTER_PAIR_PARAMS.CAPACITY, pad: CLUSTER_PAIR_PARAMS.PAD },
  },
  VsmPageEntry: { words: PAGE_ENTRY.WORDS, fields: { staticPage: PAGE_ENTRY.STATIC, composite: PAGE_ENTRY.COMPOSITE } },
  VsmMap: {
    words: MAP.WORDS,
    fields: {
      toLight: MAP.TO_LIGHT,
      kind: MAP.KIND,
      level: MAP.LEVEL,
      table: MAP.TABLE,
      flags: MAP.FLAGS,
      originX: MAP.ORIGIN_X,
      originY: MAP.ORIGIN_Y,
      previousX: MAP.PREVIOUS_X,
      previousY: MAP.PREVIOUS_Y,
      texel: MAP.TEXEL,
      light: MAP.LIGHT,
      mips: MAP.MIPS,
      rankBase: MAP.RANK_BASE,
      depthNear: MAP.DEPTH_NEAR,
      depthFar: MAP.DEPTH_FAR,
      castersNear: MAP.CASTERS_NEAR,
      pad1: MAP.PAD1,
    },
  },
  VsmLight: {
    words: LIGHT.WORDS,
    fields: { position: LIGHT.POSITION, range: LIGHT.RANGE, rect: LIGHT.RECT, depthMin: LIGHT.DEPTH_MIN, depthMax: LIGHT.DEPTH_MAX, firstMap: LIGHT.FIRST_MAP, kind: LIGHT.KIND, softness: LIGHT.SOFTNESS, normalBias: LIGHT.NORMAL_BIAS, pad0: LIGHT.PAD0, pad1: LIGHT.PAD1 },
  },
  VsmCaster: {
    words: CASTER.WORDS,
    fields: { world: CASTER.WORLD, boxMin: CASTER.BOX_MIN, bin: CASTER.BIN, boxMax: CASTER.BOX_MAX, flags: CASTER.FLAGS, geometry: CASTER.GEOMETRY, material: CASTER.MATERIAL, version: CASTER.VERSION, minLevel: CASTER.MIN_LEVEL },
  },
  VsmDirty: { words: DIRTY.WORDS, fields: { boxMin: DIRTY.BOX_MIN, kind: DIRTY.KIND, boxMax: DIRTY.BOX_MAX, pad: DIRTY.PAD } },
  VsmPhysical: { words: PHYSICAL.WORDS, fields: { owner: PHYSICAL.OWNER, used: PHYSICAL.USED } },
  VsmList: {
    words: LIST.WORDS,
    fields: { count: LIST.COUNT, dispatchX: LIST.DISPATCH_X, dispatchY: LIST.DISPATCH_Y, dispatchZ: LIST.DISPATCH_Z, capacity: LIST.CAPACITY, dropped: LIST.DROPPED, first: LIST.FIRST, pad: LIST.PAD },
  },
  VsmItem: { words: ITEM.WORDS, fields: { entry: ITEM.ENTRY, map: ITEM.MAP } },
  VsmBucket: { words: BUCKET.WORDS, fields: { count: BUCKET.COUNT, start: BUCKET.START, cursor: BUCKET.CURSOR, pad: BUCKET.PAD } },
  VsmPair: { words: PAIR.WORDS, fields: { caster: PAIR.CASTER, entry: PAIR.ENTRY, map: PAIR.MAP, pool: PAIR.POOL } },
  VsmBin: {
    words: BIN.WORDS,
    fields: { count: BIN.COUNT, start: BIN.START, cursor: BIN.CURSOR, indexCount: BIN.INDEX_COUNT, firstIndex: BIN.FIRST_INDEX, baseVertex: BIN.BASE_VERTEX, pad0: BIN.PAD0, pad1: BIN.PAD1 },
  },
  VsmDrawArgs: {
    words: DRAW_ARGS.WORDS,
    fields: { indexCount: DRAW_ARGS.INDEX_COUNT, instanceCount: DRAW_ARGS.INSTANCE_COUNT, firstIndex: DRAW_ARGS.FIRST_INDEX, baseVertex: DRAW_ARGS.BASE_VERTEX, firstInstance: DRAW_ARGS.FIRST_INSTANCE },
  },
  VsmQuadArgs: { words: QUAD_ARGS.WORDS, fields: { vertexCount: QUAD_ARGS.VERTEX_COUNT, instanceCount: QUAD_ARGS.INSTANCE_COUNT, firstVertex: QUAD_ARGS.FIRST_VERTEX, firstInstance: QUAD_ARGS.FIRST_INSTANCE } },
  VsmCounters: {
    words: COUNTERS.WORDS,
    fields: {
      requested: COUNTERS.REQUESTED,
      resident: COUNTERS.RESIDENT,
      allocated: COUNTERS.ALLOCATED,
      drawn: COUNTERS.DRAWN,
      composed: COUNTERS.COMPOSED,
      invalidated: COUNTERS.INVALIDATED,
      evicted: COUNTERS.EVICTED,
      failures: COUNTERS.FAILURES,
      pairs: COUNTERS.PAIRS,
      pairsDropped: COUNTERS.PAIRS_DROPPED,
      pending: COUNTERS.PENDING,
      lodBias: COUNTERS.LOD_BIAS,
    },
  },
  VsmParams: {
    words: PARAMS.WORDS,
    fields: {
      toWorld: PARAMS.TO_WORLD,
      rayX: PARAMS.RAY_X,
      rayY: PARAMS.RAY_Y,
      eye: PARAMS.EYE,
      viewport: PARAMS.VIEWPORT,
      depthWidth: PARAMS.DEPTH_WIDTH,
      depthHeight: PARAMS.DEPTH_HEIGHT,
      footprint: PARAMS.FOOTPRINT,
      footprintBase: PARAMS.FOOTPRINT_BASE,
      far: PARAMS.FAR,
      sunBias: PARAMS.SUN_BIAS,
      localBias: PARAMS.LOCAL_BIAS,
      frame: PARAMS.FRAME,
      stride: PARAMS.STRIDE,
      view: PARAMS.VIEW,
      sunMap: PARAMS.SUN_MAP,
      sunLevels: PARAMS.SUN_LEVELS,
      coarseLevel: PARAMS.COARSE_LEVEL,
      maps: PARAMS.MAPS,
      entries: PARAMS.ENTRIES,
      lights: PARAMS.LIGHTS,
      firstLight: PARAMS.FIRST_LIGHT,
      tilesX: PARAMS.TILES_X,
      tilesY: PARAMS.TILES_Y,
      pagesPerFrame: PARAMS.PAGES_PER_FRAME,
      staticPages: PARAMS.STATIC_PAGES,
      compositePages: PARAMS.COMPOSITE_PAGES,
      evictFrames: PARAMS.EVICT_FRAMES,
      casters: PARAMS.CASTERS,
      dirty: PARAMS.DIRTY,
      bins: PARAMS.BINS,
      pairCapacity: PARAMS.PAIR_CAPACITY,
      minSize: PARAMS.MIN_SIZE,
      rowEntries: PARAMS.ROW_ENTRIES,
      pressureBias: PARAMS.PRESSURE_BIAS,
      movers: PARAMS.MOVERS,
      pad2: PARAMS.PAD2,
      froxelColumns: PARAMS.FROXEL_COLUMNS,
      froxelRows: PARAMS.FROXEL_ROWS,
      froxelSlices: PARAMS.FROXEL_SLICES,
      froxelStart: PARAMS.FROXEL_START,
      froxelEnd: PARAMS.FROXEL_END,
      froxelDistribution: PARAMS.FROXEL_DISTRIBUTION,
      pad3: PARAMS.PAD3,
      pad4: PARAMS.PAD4,
      padRest: PARAMS.PAD_REST,
    },
  },
};

describe("virtual shadow GPU records (ADR 0782)", () => {
  const wgsl = vsmWgsl();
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
      const atomic = parsed.get(`${name}Atomic`);
      if (atomic) expect(atomic).toEqual(struct);
    });
  }

  it("names every word of each record once (no constant left without a field)", () => {
    const tables = { PAGE_ENTRY, MAP, LIGHT, CASTER, DIRTY, PHYSICAL, LIST, ITEM, BUCKET, PAIR, BIN, DRAW_ARGS, QUAD_ARGS, COUNTERS, PARAMS };
    const byStruct: Record<string, keyof typeof tables> = {
      VsmPageEntry: "PAGE_ENTRY",
      VsmMap: "MAP",
      VsmLight: "LIGHT",
      VsmCaster: "CASTER",
      VsmDirty: "DIRTY",
      VsmPhysical: "PHYSICAL",
      VsmList: "LIST",
      VsmItem: "ITEM",
      VsmBucket: "BUCKET",
      VsmPair: "PAIR",
      VsmBin: "BIN",
      VsmDrawArgs: "DRAW_ARGS",
      VsmQuadArgs: "QUAD_ARGS",
      VsmCounters: "COUNTERS",
      VsmParams: "PARAMS",
    };
    for (const [struct, table] of Object.entries(byStruct)) {
      const words = Object.entries(tables[table])
        .filter(([key]) => key !== "WORDS" && key !== "SLOT_BYTES")
        .map(([, word]) => word)
        .sort((a, b) => a - b);
      expect(words, struct).toEqual(Object.values(CONSTANTS[struct]!.fields).sort((a, b) => a - b));
    }
  });

  it("emits word constants and flags into the WGSL, matching the TypeScript ones", () => {
    expect(constants.get("VSM_PAGE_ENTRY_WORDS")).toBe(PAGE_ENTRY.WORDS);
    expect(constants.get("VSM_MAP_TABLE")).toBe(MAP.TABLE);
    expect(constants.get("VSM_CASTER_FLAGS")).toBe(CASTER.FLAGS);
    expect(constants.get("VSM_PARAMS_ROW_ENTRIES")).toBe(PARAMS.ROW_ENTRIES);
    expect(constants.get("VSM_NONE")).toBe(0xffffffff);
    expect(constants.get("VSM_VALID")).toBe(ENTRY_FLAGS.VALID);
    expect(constants.get("VSM_CASTER_MOVER")).toBe(CASTER_FLAGS.MOVER);
    expect(constants.get("VSM_LIST_FREE")).toBe(LISTS.FREE);
    expect(constants.get("VSM_LISTS")).toBe(LISTS.COUNT);
  });

  it("declares no WGSL name twice", () => {
    const names = [...wgsl.matchAll(/^(?:const|struct) (\w+)/gm)].map((m) => m[1]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("names no field with a word WGSL reserves (the parser refuses the whole module)", () => {
    // WGSL §15.2's reserved words a record field could plausibly take (`target` was one).
    const reserved = new Set("target filter sample type handle module self set static use pass move from match mod ref".split(" "));
    for (const r of RECORDS) for (const f of r.fields) expect(reserved.has(f.name), `${r.name}.${f.name}`).toBe(false);
  });

  it("makes atomic forms of the records kernels update atomically, with atomic<u32> exactly there", () => {
    const atomic = RECORDS.filter((r) => r.fields.some((f) => f.atomic)).map((r) => r.name).sort();
    expect(atomic).toEqual(["VsmBin", "VsmBucket", "VsmClusterPairs", "VsmCounters", "VsmList", "VsmPageEntry"]);
    expect(wgsl).toContain("struct VsmClusterPairsAtomic {\n  stillFirst: u32,\n  stillCount: u32,\n  movingFirst: u32,\n  movingCount: u32,\n  rendered: u32,\n  composed: u32,\n  staticPairs: atomic<u32>,\n  compositePairs: atomic<u32>,\n  dropped: atomic<u32>,");
    expect(wgsl).toContain("struct VsmPageEntryAtomic {\n  staticPage: atomic<u32>,\n  composite: u32,\n}");
    expect(wgsl).toContain("struct VsmCountersAtomic {\n  requested: atomic<u32>,");
    expect(wgsl).toContain("  lodBias: f32,\n}");
  });

  it("keeps flags clear of the page bits and of each other, and the params in one 256-byte uniform slot", () => {
    const flags = Object.values(ENTRY_FLAGS);
    for (const f of flags) expect(f & PAGE_MASK).toBe(0);
    expect(flags.reduce((a, b) => a | b, 0)).toBe(flags.reduce((a, b) => a + b, 0));
    expect(Object.values(CASTER_FLAGS).reduce((a, b) => a | b, 0)).toBe(Object.values(CASTER_FLAGS).reduce((a, b) => a + b, 0));
    expect(NO_PAGE).toBe(PAGE_MASK);
    expect(MAX_POOL_PAGES).toBeGreaterThanOrEqual(2048);
    expect(PARAMS.WORDS * 4).toBe(PARAMS.SLOT_BYTES);
    // Indirect arguments sit at byte offsets WebGPU accepts (multiples of 4) and lists' dispatch at byte 4.
    expect(LIST.DISPATCH_X * 4).toBe(4);
  });
});
