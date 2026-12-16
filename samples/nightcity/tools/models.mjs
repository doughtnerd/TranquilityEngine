// The night city's generated meshes (CC0): buildings and their crowns (UVs in facade cells, so windows tile at one
// size on every building), the street surfaces and the props, each prop a few parts, one mesh per material.
import { BAY_M, FACADE_CELLS, FLOOR_M } from "./textures.mjs";
import { MeshBuilder, write } from "./lib.mjs";

export const FACADE_UV = [BAY_M * FACADE_CELLS, FLOOR_M * FACADE_CELLS];
/** A roof's UV: one wall texel of the facade (row and column 1 are wall in every style). */
export const ROOF_UV = [1.5 / 1024, 1.5 / 1024];

/** The .meta.json beside a model: `lod` levels to generate (props), the occluder stand-in. */
function meta(rel, { lod, occluder } = {}) {
  const m = { format: "myco.import@1" };
  if (lod) m.lod = { levels: lod.map(([ratio, error]) => ({ ratio, error })), attributes: true, permissive: false, lockBorders: false, pixelError: 1 };
  if (occluder) m.occluder = occluder;
  write(`${rel}.meta.json`, m, "import settings");
}

const meshes = new Map();
/** Write a mesh once (by name); returns its asset reference. */
function model(name, build, note, settings) {
  const rel = `models/${name}.glb`;
  if (!meshes.has(name)) {
    const mb = build();
    write(rel, mb.glb(name), note);
    meta(rel, settings);
    meshes.set(name, mb.triangles);
  }
  return `asset:${rel}`;
}
export const meshTriangles = meshes;

/** A building body: `w` × `d` metres, `floors` floors; origin at its ground centre, its street face toward +Z. */
export const buildingMesh = (w, d, floors) =>
  model(`building_${w}x${d}x${floors}`, () => new MeshBuilder(FACADE_UV).box(0, (floors * FLOOR_M) / 2, 0, w, floors * FLOOR_M, d, { topUv: ROOF_UV }), "generated building body (box, facade UVs)", { occluder: "auto" });

/** The road surface under the whole city. */
export const roadMesh = (size) => model("ground_road", () => new MeshBuilder(8).quad([-size / 2, 0, size / 2], [size, 0, 0], [0, 0, -size], [0, 1, 0]), "generated road plane (8 m asphalt tile)", { occluder: "none" });

/** One block's sidewalk slab (its sides are the curb). */
export const sidewalkMesh = (size, height) => model("sidewalk_block", () => new MeshBuilder(3).box(0, height / 2, 0, size, height, size), "generated sidewalk slab and curb", { occluder: "none" });

/** Every lane marking and crosswalk stripe of the city in one mesh (`stripes`: [x, z, length along x, width along z]). */
export const markingsMesh = (stripes) =>
  model(
    "road_markings",
    () => {
      const mb = new MeshBuilder(1);
      for (const [x, z, sx, sz] of stripes) mb.box(x, 0.006, z, sx, 0.012, sz, { skip: ["bottom", "front", "back", "left", "right"] });
      return mb;
    },
    "generated lane markings and crosswalks",
    { occluder: "none" },
  );

// --- Props: parts by material, built around the prop's origin on the ground ------------------------------------------

/** Each prop: its parts (mesh name suffix → material, builder), its LODGroup levels, LOD generation and shadows. */
export const PROPS = {
  streetlamp: {
    parts: {
      pole: ["metal_dark", (mb) => mb.cylinder(0, 3, 0, 0.09, 6, { seg: 10 }).box(0, 0.25, 0, 0.32, 0.5, 0.32).box(0, 6.02, 0.75, 0.1, 0.1, 1.6)],
      head: ["lamp_glow", (mb) => mb.box(0, 5.92, 1.45, 0.28, 0.12, 0.6, { skip: [] })],
    },
    levels: [0.03],
  },
  car: {
    parts: {
      body: ["car_paint", (mb) => mb.box(0, 0.62, 0, 1.8, 0.66, 4.3, { skip: [] }).box(0, 0.98, -0.2, 1.62, 0.06, 2.4)],
      cabin: ["car_glass", (mb) => mb.box(0, 1.27, -0.2, 1.56, 0.52, 2.3)],
      wheels: ["rubber", (mb) => {
        for (const [x, z] of [[-0.82, 1.35], [0.82, 1.35], [-0.82, -1.35], [0.82, -1.35]]) mb.cylinder(x, 0.33, z, 0.33, 0.24, { axis: "x", seg: 14 });
        return mb;
      }],
      headlights: ["headlight", (mb) => mb.box(-0.6, 0.68, 2.16, 0.36, 0.12, 0.04, { skip: [] }).box(0.6, 0.68, 2.16, 0.36, 0.12, 0.04, { skip: [] })],
      taillights: ["taillight", (mb) => mb.box(0, 0.78, -2.16, 1.5, 0.08, 0.04, { skip: [] })],
    },
    levels: [0.05, 0.012],
    lod: [[0.5, 0.02]],
  },
  flood_pole: {
    parts: {
      pole: ["metal_dark", (mb) => mb.cylinder(0, 4.4, 0, 0.12, 8.8, { seg: 10 }).box(0, 0.3, 0, 0.4, 0.6, 0.4)],
      lamp: ["headlight", (mb) => mb.box(0, 9, 0.15, 0.5, 0.35, 0.3, { skip: [] })],
    },
    levels: [0.02],
  },
  bin: {
    parts: {
      body: ["bin_green", (mb) => mb.cylinder(0, 0.45, 0, 0.3, 0.9, { seg: 12 })],
      lid: ["metal_dark", (mb) => mb.cylinder(0, 0.93, 0, 0.32, 0.06, { seg: 12 })],
    },
    levels: [0.02],
  },
  bollard: {
    parts: { body: ["bollard_yellow", (mb) => mb.cylinder(0, 0.45, 0, 0.1, 0.9, { seg: 10 })] },
    levels: [0.02],
  },
  vending: {
    parts: {
      body: ["vending_body", (mb) => mb.box(0, 0.95, 0, 1, 1.9, 0.8, { skip: [] })],
      screen: ["vending_screen", (mb) => mb.box(-0.12, 1.1, 0.41, 0.62, 1.3, 0.02, { skip: ["back", "bottom"] })],
    },
    levels: [0.03],
  },
  hydrant: {
    parts: { body: ["hydrant_red", (mb) => mb.cylinder(0, 0.35, 0, 0.13, 0.7, { seg: 10 }).cylinder(0, 0.75, 0, 0.16, 0.1, { seg: 10 }).cylinder(0, 0.45, 0, 0.06, 0.42, { axis: "x", seg: 8 })] },
    levels: [0.015],
  },
  ac_unit: {
    parts: {
      body: ["metal_grey", (mb) => mb.box(0, 0.4, 0, 1.1, 0.8, 0.9)],
      fan: ["metal_dark", (mb) => mb.cylinder(0, 0.82, 0, 0.36, 0.06, { seg: 14 })],
    },
    levels: [0.02],
  },
  pipe: {
    parts: { run: ["pipe_rust", (mb) => mb.cylinder(0, 5, 0, 0.11, 10, { seg: 8 }).box(0, 0.4, 0, 0.3, 0.3, 0.3).box(0, 5, 0, 0.28, 0.12, 0.28).box(0, 9.6, 0, 0.3, 0.3, 0.3)] },
    levels: [0.02],
  },
  water_tank: {
    parts: {
      tank: ["wood_dark", (mb) => mb.cylinder(0, 2.3, 0, 1.4, 2.4, { seg: 16 })],
      legs: ["metal_dark", (mb) => {
        for (const [x, z] of [[-0.9, -0.9], [0.9, -0.9], [-0.9, 0.9], [0.9, 0.9]]) mb.box(x, 0.55, z, 0.14, 1.1, 0.14);
        return mb.box(0, 1.1, 0, 2.1, 0.1, 2.1);
      }],
    },
    levels: [0.02],
  },
  antenna: {
    parts: {
      mast: ["metal_grey", (mb) => mb.cylinder(0, 3, 0, 0.05, 6, { seg: 6 }).box(0, 4.2, 0, 1.4, 0.05, 0.05).box(0, 5.1, 0, 0.9, 0.05, 0.05)],
      beacon: ["beacon_red", (mb) => mb.box(0, 6.06, 0, 0.14, 0.12, 0.14, { skip: [] })],
    },
    levels: [0.01],
  },
  bench: {
    parts: {
      seat: ["wood_dark", (mb) => mb.box(0, 0.45, 0, 1.8, 0.06, 0.45).box(0, 0.75, -0.2, 1.8, 0.4, 0.05)],
      legs: ["metal_dark", (mb) => mb.box(-0.75, 0.22, 0, 0.06, 0.44, 0.4).box(0.75, 0.22, 0, 0.06, 0.44, 0.4)],
    },
    levels: [0.02],
  },
  bus_shelter: {
    parts: {
      frame: ["metal_dark", (mb) => {
        for (const x of [-1.9, 1.9]) for (const z of [-0.7, 0.7]) mb.box(x, 1.25, z, 0.08, 2.5, 0.08);
        return mb.box(0, 2.55, 0, 4.1, 0.1, 1.7, { skip: [] }).box(0, 0.45, -0.5, 3.4, 0.06, 0.4);
      }],
      glass: ["shelter_glass", (mb) => mb.box(0, 1.35, -0.72, 3.7, 2.1, 0.02, { skip: [] }).box(-1.92, 1.35, 0, 0.02, 2.1, 1.3, { skip: [] })],
      ad: ["ad_panel", (mb) => mb.box(1.94, 1.35, 0, 0.04, 1.8, 1.2, { skip: [] })],
    },
    levels: [0.04],
  },
};

/** A prop's part meshes, written once: { part → [asset ref, material] }. */
export function propParts(prop) {
  const def = PROPS[prop];
  const out = {};
  for (const [part, [material, build]] of Object.entries(def.parts))
    out[part] = [model(`${prop}_${part}`, () => build(new MeshBuilder(1)), `generated prop part (${prop}: ${part})`, { lod: def.lod, occluder: "none" }), material];
  return out;
}
