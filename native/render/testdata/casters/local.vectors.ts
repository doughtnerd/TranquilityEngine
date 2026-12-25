// The local lights' caster lists' oracle (ADR 0827, task C18: "equal to Babylon's per-face lists, instance for
// instance"). Runs the real TypeScript over seeded scenes and writes what it computes as vectors
// (`local.vectors.txt`, beside this file); `native/render/crates/render-core/tests/casters_local_vectors.rs` writes the
// same rows into the core, plans a frame with the light stage and the local lists on, and holds
// `CastersOut::local` against them.
//
//   npx vitest run --config native/render/testdata/casters/vitest.config.mts                              (checks)
//   MYCO_WRITE_VECTORS=1 npx vitest run --config native/render/testdata/casters/vitest.config.mts         (writes)
//
// **What is whose.**
// - Each face's reach planes are the real `localShadowFrame` (`src/engine/render/babylon/localShadows.ts`) with a
//   real Babylon `PointLight` or `SpotLight` on a `NullEngine` scene: it hands them to the batches' expander through
//   `CascadeExpander.beginReach`, once for each face it draws (every face, on the map's first frame), and the
//   stand-in expander here keeps a copy, rounded to 32 bits as `WasmCasterCore` writes them. The stand-in claims the one
//   caster that stands for every instance (ADR 0821 gap 23), as `MeshBatches` claims a thin batch's casters source.
// - Which instances reach a face is the real `ScriptCasterCore.cull` (`src/engine/render/visibility/casterCulling.ts`,
//   ADR 0739's rule) over the instances' boxes and those planes, with no size rule (`lighting.ts` gives a local light a
//   `casterThreshold` of 0).
// - Which of those a face list takes is `meshBatches.ts`' `wantedState` (private there, one line, transcribed below as
//   `wanted`): every one, or the still or the moving ones of a split map, less those drawn through clusters when the
//   map draws them. Whether a map splits, and whether it draws cluster casters, is Babylon's state (`couldSplit`, the
//   cache copy's readiness, a mover seen; `LocalShadowClusters`): the page feeds it, here a light's `LOCAL` flags.
// - Which lights have a list is `lighting.ts`' `syncLights` rule, transcribed (`listed`): live, enabled, casting, a
//   point or spot light, shadows on, and not left to virtual or traced shadows (`LOCAL` bit 4).
//
// Every input is an f32 (the core's columns are 32-bit) and every float is written as its f32 bits in hex.
//
// The file's format, one record a line:
//   case NAME SHADOW_QUALITY                          a scene and `FrameSettings.shadow_quality`
//   light ROW KIND FLAGS LAYERS LOCAL BUDGET X Y Z RANGE DX DY DZ ANGLE
//                                                     a light row (`LOCAL`: 1 split, 2 clusters, 4 left)
//   caster I BATCH X Y Z H MOVING CLUSTERED           instance I of the casters pass (its order: batch, then I): a box
//                                                     of half-size H around (X, Y, Z)
//   face ROW F WHICH COUNT I...                       light ROW's face F's list (`pass_which`), its instances in order
//   end
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { IShadowLight } from "@babylonjs/core/Lights/shadowLight.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import type { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import { LocalCasters, localShadowFrame, type LocalBatchCasters } from "../../../../src/engine/render/babylon/localShadows";
import type { CascadeExpander, Casters, ReachPlane } from "../../../../src/engine/render/babylon/shadowCulling";
import { ScriptCasterCore } from "../../../../src/engine/render/visibility/casterCulling";
import { LIGHT_FLAGS, LIGHT_KIND_AREA, LIGHT_KIND_DIRECTIONAL, LIGHT_KIND_POINT, LIGHT_KIND_SPOT, PASS_WHICH_ALL, PASS_WHICH_MOVING, PASS_WHICH_STILL, SHADOW_QUALITY_HIGH, SHADOW_QUALITY_OFF } from "../../../../src/engine/render/core/abi.generated";

const OUT = fileURLToPath(new URL("./local.vectors.txt", import.meta.url));

const SPLIT = 1, CLUSTERS = 2, LEFT = 4;
const ALL_LAYERS = 0xffffffff;
const CASTING = LIGHT_FLAGS.LIVE | LIGHT_FLAGS.ENABLED | LIGHT_FLAGS.CASTS_SHADOWS;

/** The Park-Miller sequence the core's seeded tests use. */
class Sequence {
  constructor(private seed: number) {}
  next(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }
  /** A number in [lo, hi), as an f32. */
  in(lo: number, hi: number): number {
    return Math.fround(lo + (hi - lo) * this.next());
  }
  below(n: number): number {
    return Math.min(Math.floor(this.next() * n), n - 1);
  }
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
const bits = (x: number): string => {
  f32[0] = x;
  return u32[0]!.toString(16);
};
const fr = Math.fround;

interface LightSpec {
  row: number;
  kind: number;
  flags: number;
  layers: number;
  local: number;
  /** x, y, z, range (0: no limit). */
  at: [number, number, number, number];
  /** The way it points (a spot light's axis), and its whole cone angle. */
  dir: [number, number, number];
  angle: number;
}

interface CasterSpec {
  batch: number;
  c: [number, number, number];
  h: number;
  moving: boolean;
  clustered: boolean;
}

interface CaseSpec {
  name: string;
  quality: number;
  lights: LightSpec[];
  casters: CasterSpec[];
}

/** A unit direction from yaw and pitch, each entry an f32. */
function direction(yaw: number, pitch: number): [number, number, number] {
  return [fr(Math.sin(yaw) * Math.cos(pitch)), fr(Math.sin(pitch)), fr(Math.cos(yaw) * Math.cos(pitch))];
}

function spot(row: number, at: [number, number, number, number], dir: [number, number, number], angle: number, local = 0, flags = CASTING, layers = ALL_LAYERS): LightSpec {
  return { row, kind: LIGHT_KIND_SPOT, flags, layers, local, at: at.map(fr) as LightSpec["at"], dir: dir.map(fr) as LightSpec["dir"], angle: fr(angle) };
}

function point(row: number, at: [number, number, number, number], local = 0, flags = CASTING, layers = ALL_LAYERS): LightSpec {
  return { row, kind: LIGHT_KIND_POINT, flags, layers, local, at: at.map(fr) as LightSpec["at"], dir: [0, 0, 1], angle: 0 };
}

function caster(batch: number, c: [number, number, number], h: number, moving = false, clustered = false): CasterSpec {
  return { batch, c: c.map(fr) as CasterSpec["c"], h: fr(h), moving, clustered };
}

/** `count` casters around the origin within `spread` metres, over `batches` batches; some move, some draw through clusters. */
function scatter(r: Sequence, count: number, spread: number, batches: number, movers = 0, clustered = 0): CasterSpec[] {
  const out: CasterSpec[] = [];
  for (let i = 0; i < count; i++) {
    out.push(caster(r.below(batches), [r.in(-spread, spread), r.in(-spread / 4, spread / 2), r.in(-spread, spread)], r.in(0.05, 2), r.next() < movers, r.next() < clustered));
  }
  return out;
}

function scenes(): CaseSpec[] {
  const r = new Sequence(4242);
  const cases: CaseSpec[] = [];
  cases.push({ name: "no_local_lights", quality: SHADOW_QUALITY_HIGH, lights: [], casters: scatter(r, 40, 20, 3) });
  cases.push({ name: "one_spot", quality: SHADOW_QUALITY_HIGH, lights: [spot(1, [1, 4, -2, 18], direction(0.3, -0.6), 1.1)], casters: scatter(r, 120, 20, 4) });
  cases.push({ name: "one_point", quality: SHADOW_QUALITY_HIGH, lights: [point(1, [0.5, 2, 1.5, 12])], casters: scatter(r, 120, 16, 4) });
  {
    const lights: LightSpec[] = [];
    for (let i = 0; i < 8; i++) {
      const at: [number, number, number, number] = [r.in(-30, 30), r.in(0, 8), r.in(-30, 30), r.in(4, 25)];
      lights.push(i % 2 === 0 ? spot(i + 1, at, direction(r.in(-3, 3), r.in(-1.4, 0.3)), r.in(0.2, 2.8)) : point(i + 1, at));
    }
    cases.push({ name: "many_of_each", quality: SHADOW_QUALITY_HIGH, lights, casters: scatter(r, 600, 40, 6) });
  }
  // A spot at the origin looking along +z, a 60-degree cone: its side planes lean 30 degrees off the axis.
  {
    const tan = Math.tan(Math.PI / 6);
    const casters = [
      caster(0, [0, 0, 8], 0.5), // on the axis
      caster(0, [8 * tan + 0.3, 0, 8], 0.5), // across the right side by less than its half-size
      caster(0, [-(8 * tan + 0.3), 0, 8], 0.5), // across the left side
      caster(0, [0, 8 * tan + 0.3, 8], 0.5), // across the top
      caster(1, [8 * tan + 1.5, 0, 8], 0.5), // beside the cone, clear of it
      caster(1, [0, -(8 * tan + 1.5), 8], 0.5), // below it, clear
      caster(1, [6 * tan, 6 * tan, 6], 0.3), // in the pyramid's corner, outside the round cone
    ];
    cases.push({ name: "cone_edge", quality: SHADOW_QUALITY_HIGH, lights: [spot(1, [0, 0, 0, 20], [0, 0, 1], Math.PI / 3)], casters });
  }
  // Behind the lights: a spot sees nothing behind its apex; a point light's cube has a face for it.
  cases.push({
    name: "behind_the_light",
    quality: SHADOW_QUALITY_HIGH,
    lights: [spot(1, [0, 1, 0, 15], [0, 0, 1], 1.2), point(2, [20, 1, 0, 15])],
    casters: [caster(0, [0, 1, -5], 0.8), caster(0, [0, 1, 5], 0.8), caster(0, [0.2, 1, -0.4], 0.1), caster(1, [20, 1, -5], 0.8), caster(1, [20, 1, 5], 0.8), caster(1, [25, 1, 0], 0.8)],
  });
  // Small and far: local lights have no size rule, so a pebble at the edge of reach casts.
  cases.push({
    name: "small_at_distance",
    quality: SHADOW_QUALITY_HIGH,
    lights: [point(1, [0, 0, 0, 40]), spot(2, [0, 30, 0, 40], [0, -1, 0], 1.5)],
    casters: [caster(0, [35, 0, 0], 0.01), caster(0, [0, 0, -38], 0.02), caster(0, [0, -9, 0], 0.005), caster(0, [45, 0, 0], 0.01)],
  });
  // A light's layers exclude no caster: Babylon draws a shadow map with no camera.
  cases.push({ name: "layers_that_exclude", quality: SHADOW_QUALITY_HIGH, lights: [point(1, [0, 2, 0, 14], 0, CASTING, 1), spot(2, [3, 6, 3, 18], direction(2, -1), 1, 0, CASTING, 0)], casters: scatter(r, 100, 14, 3) });
  // Still against moving: split maps list each face's still casters, then its movers; a map with the cluster casters
  // leaves out the instances drawn through clusters.
  cases.push({
    name: "still_and_moving",
    quality: SHADOW_QUALITY_HIGH,
    lights: [point(1, [0, 2, 0, 16], SPLIT), point(2, [4, 2, 4, 16]), spot(3, [0, 8, 0, 20], [0, -1, 0], 2, SPLIT | CLUSTERS), point(4, [-5, 2, -5, 16], CLUSTERS)],
    casters: scatter(r, 200, 18, 5, 0.3, 0.2),
  });
  // Lights with no list: off, disabled, not casting, of other kinds, or left to virtual or traced shadows.
  cases.push({
    name: "lights_with_no_list",
    quality: SHADOW_QUALITY_HIGH,
    lights: [
      point(1, [0, 2, 0, 16], 0, LIGHT_FLAGS.LIVE | LIGHT_FLAGS.ENABLED),
      point(2, [0, 2, 0, 16], 0, LIGHT_FLAGS.LIVE | LIGHT_FLAGS.CASTS_SHADOWS),
      { ...point(3, [0, 2, 0, 16]), kind: LIGHT_KIND_DIRECTIONAL },
      { ...point(4, [0, 2, 0, 16]), kind: LIGHT_KIND_AREA },
      point(5, [0, 2, 0, 16], LEFT),
      spot(6, [0, 6, 0, 16], [0, -1, 0], 1.4),
    ],
    casters: scatter(r, 60, 12, 2),
  });
  cases.push({ name: "shadows_off", quality: SHADOW_QUALITY_OFF, lights: [point(1, [0, 2, 0, 16]), spot(2, [0, 6, 0, 16], [0, -1, 0], 1.4)], casters: scatter(r, 60, 12, 2) });
  cases.push({ name: "no_range_limit", quality: SHADOW_QUALITY_HIGH, lights: [point(1, [0, 2, 0, 0]), spot(2, [0, 6, 0, 0], direction(0.5, -1.2), 0.9)], casters: scatter(r, 150, 200, 3) });
  return cases;
}

/** `lighting.ts`' rule for a light with a drawn local map, transcribed. */
function listed(l: LightSpec, quality: number): boolean {
  return quality !== SHADOW_QUALITY_OFF && (l.flags & CASTING) === CASTING && (l.kind === LIGHT_KIND_POINT || l.kind === LIGHT_KIND_SPOT) && (l.local & LEFT) === 0;
}

/** `meshBatches.ts`' `wantedState`, transcribed: whether a face list of `which` (with `clustered`) takes the caster. */
function wanted(c: CasterSpec, clustered: boolean, which: Casters): boolean {
  return !(clustered && c.clustered) && (which === "all" || c.moving === (which === "moving"));
}

/** Each face's reach planes, as `localShadowFrame` hands them to the batches (four numbers each, rounded to f32). */
function reachPlanes(scene: Scene, l: LightSpec): number[][] {
  const position = new Vector3(l.at[0], l.at[1], l.at[2]);
  const light: IShadowLight & (PointLight | SpotLight) = l.kind === LIGHT_KIND_SPOT ? new SpotLight("spot", position, new Vector3(l.dir[0], l.dir[1], l.dir[2]), l.angle, 2, scene) : new PointLight("point", position, scene);
  // `lighting.ts`: no limit is Babylon's largest number, and a local map's depths run from its own near to its range.
  light.range = l.at[3] > 0 ? l.at[3] : Number.MAX_VALUE;
  light.shadowMinZ = 0.05;
  light.shadowMaxZ = light.range;
  const faces: number[][] = [];
  const stand = { name: "batch casters" } as unknown as AbstractMesh;
  const expander: CascadeExpander = {
    begin: () => {},
    beginReach: (_list: number, layer: number, which: Casters, planes: readonly ReachPlane[]) => {
      expect(which).toBe("all");
      faces[layer] = planes.flatMap((p) => [fr(p.normal.x), fr(p.normal.y), fr(p.normal.z), fr(p.d)]);
    },
    expand: () => true,
    claims: (mesh) => mesh === stand,
    changes: () => {},
    movingBoxes: () => {},
    clusterVersion: () => 0,
    castsThroughClusters: () => false,
  };
  const batches: LocalBatchCasters = { expander, changes: [], movers: [], serial: 0 };
  const casters = new LocalCasters();
  casters.meshes.push(stand);
  // A generator with no map yet: no split, no blur; the map's first frame draws every face.
  const generator = { getShadowMap: () => null, useBlurExponentialShadowMap: false, useBlurCloseExponentialShadowMap: false } as unknown as ShadowGenerator;
  localShadowFrame(generator, light, casters, false, null, batches);
  light.dispose();
  return faces;
}

function write(scene: Scene, spec: CaseSpec): string[] {
  const lines = [`case ${spec.name} ${spec.quality}`];
  // The casters pass's order: by batch, then as made.
  const order = spec.casters.map((c, i) => ({ c, i })).sort((a, b) => a.c.batch - b.c.batch || a.i - b.i).map((e) => e.c);
  for (const l of spec.lights) {
    lines.push(["light", l.row, l.kind, l.flags, l.layers >>> 0, l.local, 0, ...l.at.map(bits), ...l.dir.map(bits), bits(l.angle)].join(" "));
  }
  const n = order.length;
  const core = new ScriptCasterCore();
  core.reserve(n, 1);
  const box = core.boxes();
  order.forEach((c, i) => {
    lines.push(["caster", i, c.batch, ...c.c.map(bits), bits(c.h), c.moving ? 1 : 0, c.clustered ? 1 : 0].join(" "));
    for (let a = 0; a < 3; a++) {
      box[a * n + i] = c.c[a]! - c.h;
      box[(a + 3) * n + i] = c.c[a]! + c.h;
    }
  });
  for (const l of spec.lights) {
    if (!listed(l, spec.quality)) continue;
    const faces = reachPlanes(scene, l);
    expect(faces.length).toBe(l.kind === LIGHT_KIND_SPOT ? 1 : 6);
    const whiches: [number, Casters][] = l.local & SPLIT ? [[PASS_WHICH_STILL, "still"], [PASS_WHICH_MOVING, "moving"]] : [[PASS_WHICH_ALL, "all"]];
    faces.forEach((planes, f) => {
      const inside = core.cull(0, n, planes, null).inside;
      for (const [which, casters] of whiches) {
        const list: number[] = [];
        for (let i = 0; i < n; i++) if (inside[i] && wanted(order[i]!, (l.local & CLUSTERS) !== 0, casters)) list.push(i);
        lines.push(["face", l.row, f, which, list.length, ...list].join(" "));
      }
    });
  }
  lines.push("end");
  return lines;
}

describe("the local lights' caster lists' vectors, from the TypeScript (ADR 0827, task C18)", () => {
  it("are what localShadowFrame's reach planes, ScriptCasterCore and wantedState give", () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const text = scenes().flatMap((spec) => write(scene, spec)).join("\n") + "\n";
    scene.dispose();
    engine.dispose();
    if (process.env.MYCO_WRITE_VECTORS === "1" || !existsSync(OUT)) {
      writeFileSync(OUT, text);
      return;
    }
    expect(readFileSync(OUT, "utf8").replace(/\r\n/g, "\n") === text, "the committed vectors are not what the TypeScript gives now").toBe(true);
  });
});
