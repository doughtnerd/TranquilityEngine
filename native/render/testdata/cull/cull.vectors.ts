// The cull stage's oracle (ADR 0827 section 10.1, task B13: "equals the TypeScript visibility pass"). Runs the real
// TypeScript over seeded scenes and writes what it computes as vectors (`cull.vectors.txt`, beside this file);
// `native/render/crates/render-core/tests/cull_vectors.rs` writes the same rows into the core, plans a frame, and holds
// `world_bounds` and `vis_mask` to the equality rule at the top of `cull/mod.rs`.
//
//   npx vitest run --config native/render/testdata/cull/vitest.config.mts                                              (checks)
//   MYCO_WRITE_VECTORS=1 npx vitest run --config native/render/testdata/cull/vitest.config.mts                         (writes)
//
// **What is whose.**
// - Each drawable's world box is the real `transformAabb` (`visibility/bounds.ts`) of its mesh's local box.
// - Each view's answer is the real `ScriptCasterCore.cull` (`visibility/casterCulling.ts`) over those boxes.
// - The camera views' six planes are the real `makeView` (`visibility/views.ts`).
// The same three cases as `src/engine/render/core/cullOracle.test.ts` runs live against the built module, at sizes a
// committed file can hold: the ADR 0739 scene (turned, scaled boxes seen by cameras and by planes any way round), and
// boxes placed `depth` behind a plane around the cull's slack.
//
// Every input is an f32 and every float is written as its f32 bits in hex.
//
// The file's format, one record a line:
//   case NAME DRAWS MESHES VIEWS
//   mesh M MIN(3) MAX(3)                a mesh's local box
//   draw I MESH WORLD(16)               a drawable: its mesh and its column-major matrix
//   view V PLANES(24)                   a view's six planes (a, b, c, d)
//   box I MIN(3) MAX(3)                 drawable I's world box (`transformAabb`)
//   in V BITS                           view V: one `0`/`1` a drawable, `1` where `ScriptCasterCore.cull` keeps it
//   end
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { transformAabb } from "../../../../src/engine/render/visibility/bounds";
import { ScriptCasterCore } from "../../../../src/engine/render/visibility/casterCulling";
import { makeView } from "../../../../src/engine/render/visibility/views";
import { Sequence, bitsList, checkOrWrite } from "../harness";

const OUT = fileURLToPath(new URL("./cull.vectors.txt", import.meta.url));

type Vec3 = readonly [number, number, number];

/** A camera's frame: at `position`, turned `yaw` about +Y from +Z and lifted `pitch`. */
interface Frame {
  readonly position: Vec3;
  readonly right: Vec3;
  readonly up: Vec3;
  readonly forward: Vec3;
}

function frame(position: Vec3, yaw: number, pitch: number): Frame {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const f: Vec3 = [sy * cp, sp, cy * cp], r: Vec3 = [cy, 0, -sy];
  return { position, right: r, forward: f, up: [f[1] * r[2] - f[2] * r[1], f[2] * r[0] - f[0] * r[2], f[0] * r[1] - f[1] * r[0]] };
}

function perspective(at: Frame, fovY: number, near: number, far: number): Float32Array {
  return makeView({ ...at, key: "camera", kind: "camera", projection: "perspective", fovY, orthoHalfHeight: 1, near, far, widthPx: 1600, heightPx: 900, persistent: true, occlusion: false }).planes;
}

function orthographic(at: Frame, halfHeight: number, near: number, far: number): Float32Array {
  return makeView({ ...at, key: "cascade", kind: "camera", projection: "orthographic", fovY: 1, orthoHalfHeight: halfHeight, near, far, widthPx: 1024, heightPx: 1024, persistent: true, occlusion: false }).planes;
}

/** Six planes any way round, each `lo` to `hi` from the origin. */
function anyPlanes(r: Sequence, lo: number, hi: number): Float32Array {
  const planes = new Float32Array(24);
  for (let p = 0; p < 24; p += 4) {
    const a = r.next() - 0.5, b = r.next() - 0.5, c = r.next() - 0.5, l = Math.hypot(a, b, c);
    planes.set([a / l, b / l, c / l, lo + r.next() * (hi - lo)], p);
  }
  return planes;
}

interface Scene {
  readonly name: string;
  /** Six floats a mesh. */
  readonly locals: Float32Array;
  readonly meshOf: Uint32Array;
  /** Sixteen floats a drawable. */
  readonly worlds: Float32Array;
  readonly planes: Float32Array[];
}

/** `rows` drawables of `meshes` meshes: each turned, scaled 0.25 to 4 an axis, and put within `extent` of the origin. */
function turned(r: Sequence, rows: number, meshes: number, extent: number): Pick<Scene, "locals" | "meshOf" | "worlds"> {
  const locals = new Float32Array(meshes * 6);
  for (let m = 0; m < meshes; m++) {
    for (let a = 0; a < 3; a++) {
      const centre = r.next() * 4 - 2, half = 0.1 + r.next() * 2.9;
      locals[m * 6 + a] = centre - half;
      locals[m * 6 + 3 + a] = centre + half;
    }
  }
  const meshOf = new Uint32Array(rows), worlds = new Float32Array(rows * 16);
  for (let i = 0; i < rows; i++) {
    meshOf[i] = Math.min(meshes - 1, Math.floor(r.next() * meshes));
    let x = r.next() * 2 - 1, y = r.next() * 2 - 1, z = r.next() * 2 - 1, w = r.next() * 2 - 1;
    const l = Math.max(1e-3, Math.sqrt(x * x + y * y + z * z + w * w));
    x /= l, y /= l, z /= l, w /= l;
    const sx = 0.25 + r.next() * 3.75, sy = 0.25 + r.next() * 3.75, sz = 0.25 + r.next() * 3.75;
    worlds.set(
      [
        (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
        2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
        2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
        (r.next() * 2 - 1) * extent, (r.next() * 2 - 1) * extent, (r.next() * 2 - 1) * extent, 1,
      ],
      i * 16,
    );
  }
  return { locals, meshOf, worlds };
}

function adr0739(): Scene {
  const r = new Sequence(7);
  return {
    name: "adr-0739-scene",
    ...turned(r, 400, 24, 40),
    planes: [
      perspective(frame([0, 0, -60], 0, 0), 1.0, 0.3, 120),
      orthographic(frame([-50, 10, 0], Math.PI / 2, -0.2), 15, 0, 100),
      perspective(frame([5, -3, 8], 2.2, 0.4), 0.7, 0.1, 45),
      anyPlanes(r, 8, 28),
      anyPlanes(r, 8, 28),
    ],
  };
}

function kilometres(): Scene {
  const r = new Sequence(11);
  return {
    name: "kilometres",
    ...turned(r, 300, 32, 4000),
    planes: [
      perspective(frame([0, 50, -3000], 0.3, -0.05), 1.0, 0.5, 5000),
      orthographic(frame([1000, 2500, 500], 0.4, -1.2), 800, 0, 6000),
      perspective(frame([200, 0, -100], 2.0, 0.1), 0.7, 0.3, 2500),
      anyPlanes(r, 400, 2400),
    ],
  };
}

/** Boxes whose furthest corner is `depth` behind one plane of a view: around the cull's slack, and well past it. */
function planeEdges(): Scene {
  const DEPTHS = [0, 0.9e-3, 1e-3, 1.01e-3, 1.5e-3, 0.1], EACH = 6;
  const r = new Sequence(23);
  const frames = [frame([0, 2, -30], 0.2, 0.05), frame([400, 30, 900], 2.5, -0.3), frame([-700, 500, 100], 1.1, -0.9)];
  const planes = [perspective(frames[0]!, 1.0, 0.3, 200), perspective(frames[1]!, 0.6, 1, 1500), orthographic(frames[2]!, 120, 0, 900)];
  const reach = [200, 1500, 900];
  const rows = planes.length * 6 * EACH * DEPTHS.length;
  const locals = new Float32Array(rows * 6), worlds = new Float32Array(rows * 16), meshOf = new Uint32Array(rows);
  let i = 0;
  planes.forEach((six, q) => {
    const { position, forward, right, up } = frames[q]!;
    for (let p = 0; p < 24; p += 4) {
      const a = six[p]!, b = six[p + 1]!, c = six[p + 2]!, d = six[p + 3]!;
      for (let k = 0; k < EACH; k++) {
        for (const depth of DEPTHS) {
          const half = 0.1 + r.next() * 4.9;
          const ahead = reach[q]! * (0.1 + 0.8 * r.next()), side = ahead * 0.1 * (r.next() * 2 - 1), lift = ahead * 0.1 * (r.next() * 2 - 1);
          const x = position[0] + forward[0] * ahead + right[0] * side + up[0] * lift;
          const y = position[1] + forward[1] * ahead + right[1] * side + up[1] * lift;
          const z = position[2] + forward[2] * ahead + right[2] * side + up[2] * lift;
          const move = -(d + half * (Math.abs(a) + Math.abs(b) + Math.abs(c)) + depth) - (a * x + b * y + c * z);
          locals.set([-half, -half, -half, half, half, half], i * 6);
          worlds.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x + a * move, y + b * move, z + c * move, 1], i * 16);
          meshOf[i] = i;
          i++;
        }
      }
    }
  });
  return { name: "plane-edges", locals, meshOf, worlds, planes };
}

/** The scene's records: its inputs as f32 (what the core's columns hold), then what the TypeScript computes from them. */
function write(scene: Scene): string[] {
  const draws = scene.meshOf.length;
  const meshes = scene.locals.length / 6;
  const out = [`case ${scene.name} ${draws} ${meshes} ${scene.planes.length}`];
  for (let m = 0; m < meshes; m++) out.push(`mesh ${m} ${bitsList(scene.locals.subarray(m * 6, m * 6 + 6))}`);
  for (let i = 0; i < draws; i++) out.push(`draw ${i} ${scene.meshOf[i]} ${bitsList(scene.worlds.subarray(i * 16, i * 16 + 16))}`);
  scene.planes.forEach((planes, v) => out.push(`view ${v} ${bitsList(planes)}`));

  const boxes = new Float32Array(draws * 6);
  for (let i = 0; i < draws; i++) {
    const m = scene.meshOf[i]! * 6;
    transformAabb(scene.locals.subarray(m, m + 6), scene.worlds, i * 16, boxes, i * 6);
    out.push(`box ${i} ${bitsList(boxes.subarray(i * 6, i * 6 + 6))}`);
  }
  const core = new ScriptCasterCore();
  core.reserve(draws, 1);
  const columns = core.boxes();
  for (let i = 0; i < draws; i++) for (let a = 0; a < 6; a++) columns[a * draws + i] = boxes[i * 6 + a]!;
  scene.planes.forEach((planes, v) => {
    const inside = core.cull(v, draws, planes, null).inside;
    let text = "";
    for (let i = 0; i < draws; i++) text += inside[i] ? "1" : "0";
    out.push(`in ${v} ${text}`);
  });
  out.push("end");
  return out;
}

describe("the cull's vectors, from the TypeScript (ADR 0827, task B13)", () => {
  it("are what transformAabb, makeView and ScriptCasterCore.cull give", () => {
    const text = [adr0739(), kilometres(), planeEdges()].flatMap(write).join("\n") + "\n";
    checkOrWrite(OUT, text, "transformAabb, makeView and ScriptCasterCore.cull");
  });
});
