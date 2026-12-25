// The live queries' oracle (ADR 0827, task B10: "results equal the TypeScript picker's on seeded scenes"). Runs the
// editor's TypeScript picking over seeded scenes and writes what it finds as vectors (`query.vectors.txt`, beside this
// file); `native/render/crates/render-plan/tests/query_vectors.rs` builds the same scenes as rows and a geometry store,
// asks `render_plan::query`, and holds its answer to these.
//
//   npx vitest run --config native/render/testdata/query/vitest.config.mts                                (checks)
//   MYCO_WRITE_VECTORS=1 npx vitest run --config native/render/testdata/query/vitest.config.mts           (writes)
//
// **What is whose.**
// - A ray's hit on a drawable is the editor's picker (`render/babylon/editorViewport.ts`, `nearestHit` and
//   `rayBoxDistance`): Babylon's real `Ray.Transform` into the mesh's space through the inverse of its world matrix,
//   Babylon's real `AbstractMesh.intersects` against its vertex data, or the slab test against the mesh's bounding
//   box for a mesh without vertex data, the point taken back to world space and its distance from the ray's origin.
//   Those functions are private to the picker, so their lines are repeated below over the same Babylon calls (with
//   the one difference `nearestHit` below states: the picker measures a scaled mesh's distance wrongly).
// - A grid's rays down are the real `castDownRays` (`render/downRays.ts`) over each mesh's world triangles as
//   `downRayCast.ts`'s `worldTriangles` makes them (positions through the world matrix in doubles, kept in a
//   `Float32Array`), with no normals: the core keeps none, so facing is the winding on both sides.
//
// Every input is an f32 and every float is written as its f32 bits in hex.
//
// The file's format, one record a line:
//   case NAME MESHES DRAWS RAYS GRIDS
//   mesh M VERTICES INDICES MIN(3) MAX(3)   a mesh: its vertex and index counts (0 0: no vertex data), its local box
//   pos M P(3 × VERTICES)                   its positions
//   idx M I(INDICES)                         its indices
//   draw D MESH WORLD(16)                    a drawable: its mesh and its column-major matrix
//   ray R ORIGIN(3) DIRECTION(3)             a ray (unlimited length)
//   hit R D DISTANCE                         ray R's nearest hit on drawable D, nearest first
//   grid G ORIGINX ORIGINZ ISTEP(2) JSTEP(2) COLUMNS ROWSTART ROWEND TOP BOTTOM
//   down G HEIGHTS(n) INSIDE(n)              the grid's heights (f32 bits; NaN where none) and inside flags (0/1)
//   end
import { fileURLToPath } from "node:url";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Ray } from "@babylonjs/core/Culling/ray.js";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, it } from "vitest";
import { castDownRays, type DownRayGrid, type WorldTriangles } from "../../../../src/engine/render/downRays";
import { Sequence, bits, bitsList, checkOrWrite } from "../harness";

const OUT = fileURLToPath(new URL("./query.vectors.txt", import.meta.url));

interface MeshIn {
  readonly positions: Float32Array | null;
  readonly indices: Uint32Array | null;
  readonly min: [number, number, number];
  readonly max: [number, number, number];
}

/** A closed box from `min` to `max`, wound outwards (Babylon's left-handed front faces). */
function box(min: number[], max: number[]): MeshIn {
  const p: number[] = [];
  for (let i = 0; i < 8; i++) p.push(i & 1 ? max[0]! : min[0]!, i & 2 ? max[1]! : min[1]!, i & 4 ? max[2]! : min[2]!);
  const quads = [[0, 2, 6, 4], [1, 5, 7, 3], [0, 4, 5, 1], [2, 3, 7, 6], [0, 1, 3, 2], [4, 6, 7, 5]];
  const idx: number[] = [];
  for (const q of quads) idx.push(q[0]!, q[1]!, q[2]!, q[0]!, q[2]!, q[3]!);
  return { positions: Float32Array.from(p), indices: Uint32Array.from(idx), min: [min[0]!, min[1]!, min[2]!], max: [max[0]!, max[1]!, max[2]!] };
}

/** A random triangle soup in -1..1 with its exact local box. */
function soup(r: Sequence, vertices: number, triangles: number): MeshIn {
  const positions = Float32Array.from({ length: vertices * 3 }, () => r.in(-1, 1));
  const indices = Uint32Array.from({ length: triangles * 3 }, () => r.below(vertices));
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < vertices; v++) for (let k = 0; k < 3; k++) {
    min[k] = Math.min(min[k], positions[v * 3 + k]!);
    max[k] = Math.max(max[k], positions[v * 3 + k]!);
  }
  return { positions, indices, min, max };
}

/** A terrain-like sheet: a grid of quads at heights from `r`, wound up. */
function sheet(r: Sequence, n: number): MeshIn {
  const p: number[] = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) p.push(Math.fround(-1 + (2 * i) / n), r.in(-0.3, 0.3), Math.fround(-1 + (2 * j) / n));
  const idx: number[] = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  const positions = Float32Array.from(p);
  let lo = Infinity, hi = -Infinity;
  for (let v = 1; v < positions.length; v += 3) { lo = Math.min(lo, positions[v]!); hi = Math.max(hi, positions[v]!); }
  return { positions, indices: Uint32Array.from(idx), min: [-1, lo, -1], max: [1, hi, 1] };
}

/** A matrix turned by `yaw` about +Y and `pitch` about +X, scaled by `s`, moved by `t`, as f32. */
function matrix(yaw: number, pitch: number, s: [number, number, number], t: [number, number, number]): Float32Array {
  const m = Matrix.Scaling(...s).multiply(Matrix.RotationX(pitch)).multiply(Matrix.RotationY(yaw)).multiply(Matrix.Translation(...t));
  return Float32Array.from(m.m);
}

/** The editor picker's `rayBoxDistance`. */
function rayBoxDistance(ray: Ray, min: Vector3, max: Vector3): number | null {
  let near = 0, far = ray.length;
  const o = [ray.origin.x, ray.origin.y, ray.origin.z], d = [ray.direction.x, ray.direction.y, ray.direction.z];
  const lo = [min.x, min.y, min.z], hi = [max.x, max.y, max.z];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]!) < 1e-12) {
      if (o[i]! < lo[i]! || o[i]! > hi[i]!) return null;
      continue;
    }
    let t1 = (lo[i]! - o[i]!) / d[i]!, t2 = (hi[i]! - o[i]!) / d[i]!;
    if (t1 > t2) [t1, t2] = [t2, t1];
    near = Math.max(near, t1);
    far = Math.min(far, t2);
    if (near > far) return null;
  }
  return near;
}

/**
 * The editor picker's `nearestHit` for one mesh, with one difference. Babylon's `AbstractMesh.intersects` takes the ray
 * in the mesh's space and answers the distance **in world space** (it takes the hit back through the mesh's world
 * matrix itself), and the picker then takes that distance along the local ray and through the matrix a second time:
 * for a mesh whose matrix scales, its distance is not the hit's (a fault of `editorViewport.ts`, reported by task
 * B10, not fixed there: picking with every switch off stays as it is). Which drawables a ray hits is the picker's
 * either way; the distance written here for a mesh with vertex data is Babylon's own world distance, and for a mesh
 * without, the picker's box path (which takes its local distance back once, as it should).
 */
function nearestHit(ray: Ray, origin: Vector3, mesh: Mesh): number | null {
  const world = mesh.getWorldMatrix();
  const local = Ray.Transform(ray, world.clone().invert());
  if (mesh.getVerticesData(VertexBuffer.PositionKind)) {
    const info = mesh.intersects(local, false);
    return info.hit ? info.distance : null;
  }
  const b = mesh.getBoundingInfo().boundingBox;
  const distance = rayBoxDistance(local, b.minimum, b.maximum);
  if (distance === null) return null;
  const point = Vector3.TransformCoordinates(local.origin.add(local.direction.scale(distance)), world);
  return Vector3.Distance(origin, point);
}

/** `downRayCast.ts`'s `worldTriangles`, without normals. */
function worldTriangles(m: MeshIn, w: Float32Array): WorldTriangles | null {
  const positions = m.positions;
  if (!positions || positions.length < 9) return null;
  const out = new Float32Array(positions.length);
  for (let v = 0; v < positions.length; v += 3) {
    const x = positions[v]!, y = positions[v + 1]!, z = positions[v + 2]!;
    out[v] = x * w[0]! + y * w[4]! + z * w[8]! + w[12]!;
    out[v + 1] = x * w[1]! + y * w[5]! + z * w[9]! + w[13]!;
    out[v + 2] = x * w[2]! + y * w[6]! + z * w[10]! + w[14]!;
  }
  return { positions: out, indices: m.indices, normals: null };
}

function writeCase(name: string, seed: number, lines: string[]): void {
  const r = new Sequence(seed);
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const meshes: MeshIn[] = [
    box([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]),
    soup(r, 16, 12),
    sheet(r, 6),
    { positions: null, indices: null, min: [-0.7, -0.2, -0.4], max: [0.7, 0.2, 0.4] }, // no vertex data: its box
  ];
  const draws: { mesh: number; world: Float32Array }[] = [];
  for (let d = 0; d < 24; d++) {
    const s: [number, number, number] = [r.in(0.5, 2.5), r.in(0.5, 2.5), r.in(0.5, 2.5)];
    draws.push({ mesh: r.below(meshes.length), world: matrix(r.in(0, 6.28), r.in(-0.6, 0.6), s, [r.in(-8, 8), r.in(-3, 3), r.in(-8, 8)]) });
  }
  // drawn with a material that fills triangles, as every mesh the editor picks is (with none, Babylon's `intersects`
  // answers the bounding sphere's centre)
  const material = new StandardMaterial("drawn", scene);
  const babylon = draws.map((d, i) => {
    const m = meshes[d.mesh]!;
    const mesh = new Mesh(`d${i}`, scene);
    if (m.positions && m.indices) {
      const data = new VertexData();
      data.positions = m.positions;
      data.indices = m.indices;
      data.applyToMesh(mesh);
      mesh.material = material;
    } else mesh.setBoundingInfo(new BoundingInfo(new Vector3(...m.min), new Vector3(...m.max)));
    mesh.freezeWorldMatrix(Matrix.FromArray(d.world));
    return mesh;
  });
  const rays: { o: number[]; d: number[] }[] = [];
  for (let i = 0; i < 60; i++) {
    const o = [r.in(-12, 12), r.in(4, 10), r.in(-12, 12)];
    const target = [r.in(-8, 8), r.in(-3, 3), r.in(-8, 8)];
    const d = [Math.fround(target[0]! - o[0]!), Math.fround(target[1]! - o[1]!), Math.fround(target[2]! - o[2]!)];
    rays.push({ o, d });
  }
  const grids: DownRayGrid[] = [
    { originX: r.in(-9, -7), originZ: r.in(-9, -7), iStep: [Math.fround(0.5), Math.fround(0.1)], jStep: [Math.fround(-0.1), Math.fround(0.5)], columns: 32, rowStart: 0, rowEnd: 32, top: Math.fround(2), bottom: Math.fround(-6) },
    { originX: r.in(-3, 3), originZ: r.in(-3, 3), iStep: [Math.fround(0.25), 0], jStep: [0, Math.fround(0.25)], columns: 20, rowStart: 3, rowEnd: 13, top: Math.fround(0.5), bottom: Math.fround(-1) },
  ];

  lines.push(`case ${name} ${meshes.length} ${draws.length} ${rays.length} ${grids.length}`);
  meshes.forEach((m, i) => {
    const v = m.positions ? m.positions.length / 3 : 0, n = m.indices ? m.indices.length : 0;
    lines.push(`mesh ${i} ${v} ${n} ${bitsList(m.min)} ${bitsList(m.max)}`);
    if (m.positions) lines.push(`pos ${i} ${bitsList(m.positions)}`);
    if (m.indices) lines.push(`idx ${i} ${[...m.indices].join(" ")}`);
  });
  draws.forEach((d, i) => lines.push(`draw ${i} ${d.mesh} ${bitsList(d.world)}`));
  rays.forEach((ray, i) => {
    lines.push(`ray ${i} ${bitsList(ray.o)} ${bitsList(ray.d)}`);
    const origin = new Vector3(...ray.o), bray = new Ray(origin, new Vector3(ray.d[0]!, ray.d[1]!, ray.d[2]!), 1e9);
    const hits: [number, number][] = [];
    babylon.forEach((mesh, d) => {
      const h = nearestHit(bray, origin, mesh);
      if (h !== null) hits.push([d, h]);
    });
    hits.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    for (const [d, h] of hits) lines.push(`hit ${i} ${d} ${bits(h)}`);
  });
  grids.forEach((g, i) => {
    lines.push(`grid ${i} ${bitsList([g.originX, g.originZ, ...g.iStep, ...g.jStep])} ${g.columns} ${g.rowStart} ${g.rowEnd} ${bitsList([g.top, g.bottom])}`);
    const tris = draws.map((d) => worldTriangles(meshes[d.mesh]!, d.world)).filter((t): t is WorldTriangles => t !== null);
    const down = castDownRays(g, tris);
    lines.push(`down ${i} ${bitsList(down.height)} ${[...down.inside].join(" ")}`);
  });
  lines.push("end");
  scene.dispose();
  engine.dispose();
}

describe("the live queries' vectors (the editor's TypeScript picker over seeded scenes)", () => {
  it("are what the TypeScript computes now", () => {
    const lines: string[] = [];
    for (const [name, seed] of [["seed-1", 1], ["seed-7", 7], ["seed-42", 42], ["seed-1234", 1234]] as const) writeCase(name, seed, lines);
    checkOrWrite(OUT, lines.join("\n") + "\n", "the editor's picker and castDownRays");
  });
});
