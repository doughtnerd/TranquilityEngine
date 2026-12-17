// The night city's cluster station (ADR 0781 §9, "The benchmark"): a dense 3 x 3 block district, far from the city,
// whose buildings and props are detailed meshes imported as cluster meshes (`clusters` in their `.meta.json`), a
// camera path through its streets, a still camera and a fast turn. Its models are imported with the cluster import
// setting ("Clusters On"), and the bench's A/B (scripts/bench/ClusterStation.ts) draws them with the public switch
// `Graphics.clusters` on and off (ADR 0788): on, through the cluster pipeline; off, their classic levels. (A twin built
// without the import setting, "Clusters Off", was the A/B before the switch was public; it is gone.)
//
// Called by generate.mjs after the city is written, with a random source of its own, so the city's files don't change.
// The station is inactive in the scene (`active: false`): the city plays as it always did, and the bench switches the
// station on (`?bench=path&station=clusters`).
import { C, MeshBuilder, T, inst, lookAngles, meshR, node, r3, rng, viewQ, write, yawQ } from "./lib.mjs";
import { FACADE_UV, PROPS, ROOF_UV } from "./models.mjs";
import { BAY_M, FLOOR_M } from "./textures.mjs";

/** Where the district is: far enough from the city (which ends at 296 m) that the city's own stations never see it. */
export const ORIGIN = [900, 0, 0];
/** Blocks per side, a block's side from curb to curb, a street's width, the sidewalk's depth and the curb's height. */
const BLOCKS = 3, BLOCK = 60, STREET = 14, SIDEWALK = 4, CURB = 0.18;
const PITCH = BLOCK + STREET;
const CELLS = 4, MERGE_CHANCE = 0.3;
/** Building heights (floors): a dense downtown, taller than the city's average. */
const FLOORS = [8, 15, 22, 33, 40];
const FLOOR_WEIGHTS = [1, 2, 3, 2, 1];
/** Per block side and per block, as the city's. */
const LAMPS_PER_SIDE = 4, CARS_PER_SIDE = 3, BINS_PER_BLOCK = 4, HYDRANTS_PER_BLOCK = 2, BENCHES_PER_BLOCK = 2;
const AC_PER_BUILDING = [3, 4];
/** The props the station draws (the city's own prop definitions). */
const STATION_PROPS = ["streetlamp", "car", "bench", "bin", "bollard", "hydrant", "ac_unit"];
/** The classic levels of a building (the `lod` the sidecar generates), and its LODGroup's thresholds: two levels, then culled. */
const BUILDING_LOD = [[0.3, 0.01], [0.08, 0.04]];
const BUILDING_LEVELS = [0.22, 0.06, 0.004];
/** `clusters` for the twin that has them: every mesh qualifies, whatever its size (the import panel's default would skip small ones). */
const CLUSTERS = { maxError: 0, attributes: true, minTriangles: 0 };
/** The district's models: imported as cluster meshes (the A/B is `Graphics.clusters`, ADR 0788). */
const TWINS = [["on", "Clusters On", CLUSTERS]];

const blockCentre = (i, j) => [(i - (BLOCKS - 1) / 2) * PITCH, (j - (BLOCKS - 1) / 2) * PITCH];
const SIDE_YAW = [180, 90, 0, -90];
const LOT = (BLOCK - SIDEWALK * 2) / CELLS;
const lotCentre = (a) => -(BLOCK / 2 - SIDEWALK) + LOT * (a + 0.5);
const RING = [];
for (let a = 0; a < CELLS; a++) RING.push([a, 0, 0]);
for (let b = 1; b < CELLS; b++) RING.push([CELLS - 1, b, 1]);
for (let a = CELLS - 2; a >= 0; a--) RING.push([a, CELLS - 1, 2]);
for (let b = CELLS - 2; b >= 1; b--) RING.push([0, b, 3]);

/** The sidecar beside a model of one twin. */
function sidecar(rel, { lod, occluder, clusters }) {
  const m = { format: "myco.import@1" };
  if (lod) m.lod = { levels: lod.map(([ratio, error]) => ({ ratio, error })), attributes: true, permissive: false, lockBorders: false, pixelError: 1 };
  if (occluder) m.occluder = occluder;
  if (clusters) m.clusters = { maxError: clusters.maxError, attributes: clusters.attributes, minTriangles: clusters.minTriangles };
  write(`${rel}.meta.json`, m, "import settings");
}

/**
 * A detailed building: the facade box of the city's buildings plus, on every floor, a pilaster at each bay's edge and a
 * ledge round the top: several thousand triangles for a tall one, none of them flat.
 * The details are plain wall colour (the facade texture's wall texel).
 */
function detailedBuilding(w, d, floors) {
  const h = floors * FLOOR_M;
  const mb = new MeshBuilder(FACADE_UV).box(0, h / 2, 0, w, h, d, { topUv: ROOF_UV });
  const bx = Math.round(w / BAY_M), bz = Math.round(d / BAY_M);
  // Faces against the wall (and, for the pilasters, the ends the next floor's pilaster and the ledge cover) are left out.
  const alongX = (s) => ({ uv: ROOF_UV, skip: [s > 0 ? "back" : "front", "top", "bottom"] });
  const alongZ = (s) => ({ uv: ROOF_UV, skip: [s > 0 ? "left" : "right", "top", "bottom"] });
  const ledgeX = (s) => ({ uv: ROOF_UV, skip: [s > 0 ? "back" : "front", "bottom"] });
  const ledgeZ = (s) => ({ uv: ROOF_UV, skip: [s > 0 ? "left" : "right", "bottom"] });
  for (let f = 0; f < floors; f++) {
    const y = f * FLOOR_M;
    for (const s of [1, -1]) {
      // The street-facing and back walls (along x), then the side walls (along z).
      for (let k = 0; k <= bx; k++) mb.box(-w / 2 + (k * w) / bx, y + (FLOOR_M - 0.2) / 2, s * (d / 2 + 0.125), 0.3, FLOOR_M - 0.2, 0.25, alongX(s));
      mb.box(0, y + FLOOR_M - 0.1, s * (d / 2 + 0.1), w + 0.4, 0.2, 0.2, ledgeX(s));
      for (let k = 0; k <= bz; k++) mb.box(s * (w / 2 + 0.125), y + (FLOOR_M - 0.2) / 2, -d / 2 + (k * d) / bz, 0.25, FLOOR_M - 0.2, 0.3, alongZ(s));
      mb.box(s * (w / 2 + 0.1), y + FLOOR_M - 0.1, 0, 0.2, 0.2, d + 0.4, ledgeZ(s));
    }
  }
  return mb;
}

/**
 * Add the station to the scene: `add(node)` puts a node in the scene; `materialNames` are the city's material names the
 * props use (`car_paint_*` for the paints). Returns what it built, for the generator's printout.
 */
export function buildStation({ add, paints }) {
  const rand = rng(20261217);
  const tris = new Map();
  /** Write a mesh and remember its triangles; returns its asset reference. */
  const model = (rel, mb) => (write(rel, mb.glb(rel.replace(/^.*\//, "").replace(/\.glb$/, "")), "generated station mesh (a cluster station twin)"), tris.set(rel, mb.triangles), `asset:${rel}`);

  // --- Placement -----------------------------------------------------------------------------------------------------
  const buildings = [];
  for (let i = 0; i < BLOCKS; i++)
    for (let j = 0; j < BLOCKS; j++) {
      const [bx, bz] = blockCentre(i, j);
      for (let k = 0; k < RING.length; k++) {
        const [a, b, side] = RING[k];
        const next = RING[k + 1];
        const merge = next && next[2] === side && rand.chance(MERGE_CHANCE);
        const cells = merge ? [RING[k], next] : [RING[k]];
        if (merge) k++;
        const cx = cells.reduce((s, c) => s + lotCentre(c[0]), 0) / cells.length;
        const cz = cells.reduce((s, c) => s + lotCentre(c[1]), 0) / cells.length;
        const w = Math.round(merge ? LOT * 2 - 2 : LOT - 1), d = Math.round(LOT - 1);
        let r = rand() * FLOOR_WEIGHTS.reduce((s, x) => s + x, 0);
        let floors = FLOORS[0];
        for (let f = 0; f < FLOORS.length; f++) if ((r -= FLOOR_WEIGHTS[f]) < 0) { floors = FLOORS[f]; break; }
        buildings.push({ x: bx + cx, z: bz + cz, yaw: SIDE_YAW[side], w, d, floors });
      }
    }
  const curbPoint = (i, j, side, t, inset, y = CURB) => {
    const [bx, bz] = blockCentre(i, j), e = BLOCK / 2 - inset, u = t * (BLOCK / 2 - 3);
    return [[bx + u, y, bz - e], [bx + e, y, bz + u], [bx - u, y, bz + e], [bx - e, y, bz - u]][side];
  };
  const props = []; // { prop, prefabVariant, pos, yaw, parent? }
  for (let i = 0; i < BLOCKS; i++)
    for (let j = 0; j < BLOCKS; j++) {
      for (let side = 0; side < 4; side++) {
        for (let k = 0; k < LAMPS_PER_SIDE; k++) props.push({ prop: "streetlamp", pos: curbPoint(i, j, side, -0.9 + (1.8 * (k + 0.5)) / LAMPS_PER_SIDE, 0.5), yaw: SIDE_YAW[side] });
        for (let k = 0; k < CARS_PER_SIDE; k++) {
          const t = -0.7 + (1.4 * (k + rand.range(0.2, 0.8))) / CARS_PER_SIDE;
          props.push({ prop: "car", variant: rand.pick(paints), pos: curbPoint(i, j, side, t, -1.3, 0), yaw: SIDE_YAW[side] + 90 + (rand.chance(0.5) ? 180 : 0) });
        }
        for (const t of [-1, 1]) props.push({ prop: "bollard", pos: curbPoint(i, j, side, t * 1.04, 0.4), yaw: 0 });
      }
      const sides = [0, 1, 2, 3];
      for (let k = 3; k > 0; k--) {
        const r = rand.int(0, k);
        [sides[k], sides[r]] = [sides[r], sides[k]];
      }
      for (let k = 0; k < BINS_PER_BLOCK; k++) props.push({ prop: "bin", pos: curbPoint(i, j, sides[k % 4], rand.range(-0.6, 0.6), SIDEWALK - 0.45), yaw: 0 });
      for (let k = 0; k < HYDRANTS_PER_BLOCK; k++) props.push({ prop: "hydrant", pos: curbPoint(i, j, sides[(k + 1) % 4], rand.range(-0.8, 0.8), 0.7), yaw: 0 });
      for (let k = 0; k < BENCHES_PER_BLOCK; k++) {
        const side = sides[(k + 2) % 4];
        props.push({ prop: "bench", pos: curbPoint(i, j, side, rand.range(-0.5, 0.5), SIDEWALK - 0.6), yaw: SIDE_YAW[side] });
      }
    }
  // Rooftop AC units, in each building's own space.
  const roof = [];
  buildings.forEach((b, n) => {
    const roofY = b.floors * FLOOR_M;
    for (let k = rand.int(...AC_PER_BUILDING); k > 0; k--) roof.push({ building: n, pos: [rand.range(-(b.w - 2) / 2, (b.w - 2) / 2), roofY, rand.range(-(b.d - 2) / 2, (b.d - 2) / 2)], yaw: rand.pick([0, 90]) });
  });

  // --- Shared: the ground ---------------------------------------------------------------------------------------------
  const size = BLOCKS * PITCH + 120;
  const road = new MeshBuilder(8).quad([-size / 2, 0, size / 2], [size, 0, 0], [0, 0, -size], [0, 1, 0]);
  const roadRef = model("models/station/ground.glb", road);
  sidecar("models/station/ground.glb", { occluder: "none" });
  const at = (p) => [p[0] + ORIGIN[0], p[1] + ORIGIN[1], p[2] + ORIGIN[2]];
  const inactive = (n) => ({ ...n, active: false });
  add(inactive(node("station", "Cluster Station", null, [T(ORIGIN)])));
  add(node("station-shared", "Shared Ground", "station", [T()]));
  add(node("station-road", "Road", "station-shared", [T(), meshR(roadRef, "asphalt_wet", { castShadows: false, occlusion: "none" })]));
  for (let i = 0; i < BLOCKS; i++)
    for (let j = 0; j < BLOCKS; j++) {
      const [x, z] = blockCentre(i, j);
      add(node(`station-walk-${i}-${j}`, `Sidewalk ${i},${j}`, "station-shared", [T([x, 0, z]), meshR("asset:models/sidewalk_block.glb", "concrete_damp", { castShadows: false, occlusion: "none" })]));
    }

  // --- The district --------------------------------------------------------------------------------------------------
  const style = (floors) => (floors >= 22 ? "tower" : floors >= 15 ? "office" : "tenement");
  const counts = { buildings: buildings.length, props: props.length + roof.length, sourceTriangles: 0, meshes: 0, clusterMeshes: 0 };
  for (const [key, name, clusters] of TWINS) {
    const group = `station-${key}`;
    add(inactive(node(group, name, "station", [T()])));
    // Buildings: a root with the LODGroup (the city's props' shape), a child with the mesh.
    const bRefs = new Map();
    for (const b of buildings) {
      const rel = `models/station/${key}/building_${b.w}x${b.d}x${b.floors}.glb`;
      if (!bRefs.has(rel)) {
        bRefs.set(rel, model(rel, detailedBuilding(b.w, b.d, b.floors)));
        sidecar(rel, { lod: BUILDING_LOD, occluder: "auto", clusters });
        if (clusters) counts.clusterMeshes++;
        counts.meshes++;
      }
    }
    buildings.forEach((b, n) => {
      const ref = bRefs.get(`models/station/${key}/building_${b.w}x${b.d}x${b.floors}.glb`);
      add(node(`${group}-b${n}`, `Building ${n + 1}`, group, [T([b.x, CURB, b.z], yawQ(b.yaw)), C("engine.LODGroup", { levels: [...BUILDING_LEVELS], fade: "crossfade", fadeDuration: 0.3 })]));
      add(node(`${group}-b${n}m`, "Body", `${group}-b${n}`, [T(), meshR(ref, `facade_${style(b.floors)}`, { occlusion: "occluder" })]));
      if (clusters) counts.sourceTriangles += tris.get(ref.slice("asset:".length)) ?? 0;
    });
    // Props: a prefab per prop (and paint) for this twin, an instance per placement.
    const prefabs = new Map();
    const propPrefab = (prop, variant) => {
      const id = variant ? `${prop}_${variant}` : prop;
      if (prefabs.has(id)) return prefabs.get(id);
      const nodes = [node("root", prop, null, [T(), C("engine.LODGroup", { levels: [...PROPS[prop].levels], fade: "crossfade", fadeDuration: 0.3 })])];
      for (const [part, [material, build]] of Object.entries(PROPS[prop].parts)) {
        const rel = `models/station/${key}/${prop}_${part}.glb`;
        let ref = `asset:${rel}`;
        if (!tris.has(rel)) {
          ref = model(rel, build(new MeshBuilder(1)));
          sidecar(rel, { lod: PROPS[prop].lod, occluder: "none", clusters });
          counts.meshes++;
          if (clusters) counts.clusterMeshes++;
        }
        nodes.push(node(part, part, "root", [T(), meshR(ref, material === "car_paint" && variant ? `car_paint_${variant}` : material, { castShadows: true, receiveShadows: true, occlusion: "occludee" })]));
      }
      const rel = `station/${key}/${id}`;
      write(`prefabs/${rel}.prefab.json`, { format: "myco.scene@6", nodes }, "prefab: a station prop");
      prefabs.set(id, rel);
      return rel;
    };
    let n = 0;
    const partTris = (prop) => Object.keys(PROPS[prop].parts).reduce((s, part) => s + (tris.get(`models/station/${key}/${prop}_${part}.glb`) ?? 0), 0);
    for (const p of props) {
      add(inst(`${group}-p${n++}`, p.prop, propPrefab(p.prop, p.variant), group, p.pos, yawQ(p.yaw)));
      if (clusters) counts.sourceTriangles += partTris(p.prop);
    }
    for (const r of roof) {
      add(inst(`${group}-p${n++}`, "ac_unit", propPrefab("ac_unit"), `${group}-b${r.building}`, r.pos, yawQ(r.yaw)));
      if (clusters) counts.sourceTriangles += partTris("ac_unit");
    }
  }

  // --- The camera: a path through the streets, a still pose and a fast turn ---------------------------------------------
  // The path: up the west street, east along the middle street, then north up the east street and over the rooftops.
  const PATH = [
    [-PITCH / 2, 2, -150], [-PITCH / 2, 2, -90], [-PITCH / 2 + 1, 2.2, -40], [-PITCH / 2, 2.4, 10], [-PITCH / 2, 2.6, PITCH / 2 - 8],
    [-PITCH / 2 + 10, 2.8, PITCH / 2], [-6, 2.8, PITCH / 2 - 1], [PITCH / 2 - 14, 3, PITCH / 2], [PITCH / 2, 3.4, PITCH / 2 - 10],
    [PITCH / 2 + 1, 5, 0], [PITCH / 2, 12, -45], [PITCH / 2 - 6, 26, -90], [PITCH / 2 - 30, 60, -130], [PITCH / 2 - 70, 95, -150],
  ].map(([x, y, z]) => at([x, y + CURB, z]).map(r3));
  add(node("station-path", "ClusterPath", null, [T()]));
  PATH.forEach((p, k) => {
    const next = PATH[Math.min(k + 1, PATH.length - 1)], prev = PATH[Math.max(k - 1, 0)];
    const look = k === PATH.length - 1 ? [p[0] + (p[0] - prev[0]), p[1] - 30, p[2] + (p[2] - prev[2])] : next;
    const { yaw, pitch } = lookAngles(p, look);
    add(node(`station-wp${String(k).padStart(2, "0")}`, `Waypoint ${String(k).padStart(2, "0")}`, "station-path", [T(p, viewQ(yaw, pitch))]));
  });
  // The still pose, down the west street at eye height; the turn's start, at the middle crossing, turning once round.
  const POSES = [
    ["ClusterStill", "Still: down the west street", [-PITCH / 2, 2, -60], [-PITCH / 2, 30, 90]],
    ["ClusterTurn", "Turn: the middle crossing", [PITCH / 2, 2.2, PITCH / 2], [PITCH / 2, 2.2, PITCH / 2 + 50]],
  ];
  for (const [id, name, p, look] of POSES) {
    const q = at(p).map(r3), l = at(look);
    const { yaw, pitch } = lookAngles(q, l);
    add(node(`station-${id}`, id, null, [T()]));
    add(node(`station-${id}-pose`, name, `station-${id}`, [T(q, viewQ(yaw, pitch))]));
  }
  counts.pathPoints = PATH.length;
  return counts;
}
