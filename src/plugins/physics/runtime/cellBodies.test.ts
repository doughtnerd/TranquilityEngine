// ADR 0786 §1.6 "Physics" (T15): a streamed cell's colliders sit on one fixed body at the cell's origin less the physics
// origin, posed by their rows; removing the cell removes them; a dynamic body over an inactive cell is frozen and thawed.
// Through the Rapier 3D backend, as the engine runs it.
import { beforeAll, describe, expect, it } from "vitest";
import { initRapier3D, rapier3DBackend } from "../../physics-rapier/runtime/rapier3d";
import { COLLIDER_FLAGS, COLLIDER_ROW } from "../../../engine/scene/partition/cellFile";
import type { LoadedCell } from "../../../engine/scene/partition/cellLoader";
import type { CellShapesSection } from "../../../engine/scene/partition/cellSections";
import { cellKey } from "../../../engine/scene/partition/grid";
import type { CellState } from "../../../engine/scene/partition/types";
import type { BodySettings, PhysicsWorld3DBackend } from "./backend";
import { BodyFreezer, CellColliders } from "./cellBodies";

const DT = 1 / 60;
const K = cellKey(0, 10, 0, 0);
const dynamic: BodySettings = { type: "dynamic", mass: 1, inertia: 1, gravityScale: 1, linearDamping: 0, angularDamping: 0, lockTranslation: [false, false, false], lockRotation: [false, false, false], ccd: false };
const at = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0, w: 1 } });

beforeAll(async () => {
  await initRapier3D();
});

const world = (): PhysicsWorld3DBackend => rapier3DBackend.createWorld({ gravity: { x: 0, y: -10, z: 0 }, warn: () => {} });

/** A cell at x = 1280 with a 20 × 1 × 4 floor turned 90° about y (so it runs along z), and a trigger box at its corner. */
function cell(): LoadedCell {
  const b = new ArrayBuffer(2 * COLLIDER_ROW.BYTES);
  const w = new Uint32Array(b), f = new Float32Array(b);
  // Row 0: shape 0, layer 0, material 0; rotation 90° about y (x → -z), at (5, -0.5, 5) from the origin.
  const m = COLLIDER_ROW.MATRIX;
  f.set([0, 0, 1, 5, 0, 1, 0, -0.5, -1, 0, 0, 5], m);
  // Row 1: shape 1, a trigger, at (0, 0, 0).
  const o = COLLIDER_ROW.WORDS;
  w[o + COLLIDER_ROW.SHAPE] = 1;
  w[o + COLLIDER_ROW.FLAGS] = COLLIDER_FLAGS.TRIGGER;
  f.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], o + m);
  const shapes: CellShapesSection = { shapes: [{ kind: "box", halfExtents: [10, 0.5, 2] }, { kind: "sphere", radius: 0.25 }], layers: ["Default"], materials: [{ friction: 0.8, bounciness: 0 }] };
  return {
    key: K,
    index: 0,
    header: { key: "0,10,0", origin: [1280, 0, 0], counts: { draws: 0, lodGroups: 0, colliders: 2, shapes: 2, actors: 0 }, assets: [], sections: [] },
    bytes: new Uint8Array(0),
    json: { shapes, statics: null, lodGroups: null, actors: null },
    draws: null,
    colliders: { words: w, floats: f, rows: 2 },
  };
}

describe("streamed cells in 3D physics (ADR 0786 §1.6, T15)", () => {
  it("puts a cell's colliders on one fixed body at its origin less the physics origin, posed by their rows", () => {
    const w = world();
    const colliders = new CellColliders(w, { origin: () => [1024, 0, 0] });
    const c = cell();
    colliders.begin(c);
    colliders.add(c, 0);
    colliders.add(c, 1);
    w.step(DT);
    // The floor runs along z at physics x = 256 + 5, from z = -5 to 15 (turned), top at y = 0.
    expect(w.overlapPoint({ x: 261, y: -0.25, z: 14 })).toHaveLength(1);
    expect(w.overlapPoint({ x: 270, y: -0.25, z: 5 })).toHaveLength(0); // it would be here unturned
    expect(w.overlapPoint({ x: 256, y: 0, z: 0 })).toHaveLength(1); // the trigger
    const ball = w.createBody("dynamic", at(261, 2, 10), dynamic);
    w.createCollider({ shape: { kind: "sphere", radius: 0.5 }, pose: at(0, 0, 0), parent: ball, sensor: false, friction: 0.5, restitution: 0, groups: 0xffffffff });
    for (let i = 0; i < 120; i++) w.step(DT);
    expect(ball.pose().position.y).toBeCloseTo(0.5, 1); // resting on the floor
    colliders.end(K);
    w.step(DT);
    expect(w.overlapPoint({ x: 261, y: -0.25, z: 14 })).toHaveLength(0);
    for (let i = 0; i < 30; i++) w.step(DT);
    expect(ball.pose().position.y).toBeLessThan(0); // the floor is gone
    w.free();
  });

  it("freezes a dynamic body over a cell that isn't active, checking once an interval, and thaws it with its velocity", () => {
    const w = world();
    const ball = w.createBody("dynamic", at(0, 10, 0), dynamic);
    w.createCollider({ shape: { kind: "sphere", radius: 0.5 }, pose: at(0, 0, 0), parent: ball, sensor: false, friction: 0.5, restitution: 0, groups: 0xffffffff });
    ball.setLinearVelocity({ x: 3, y: 0, z: 0 });
    let state: CellState = "loaded";
    const asked: number[][] = [];
    const freezer = new BodyFreezer({ stateAt: (x, y, z) => (asked.push([x, y, z]), state) }, { origin: () => [1000, 0, 0] });
    const bodies = [{ body: ball, settings: dynamic }];
    freezer.tick(0, bodies);
    expect(asked[0]![0]).toBeCloseTo(1000, 5);
    expect(freezer.isFrozen(ball)).toBe(true);
    for (let i = 0; i < 60; i++) w.step(DT);
    expect(ball.pose().position.y).toBeCloseTo(10, 5);
    expect(ball.pose().position.x).toBeCloseTo(0, 5);
    state = "active";
    freezer.tick(500, bodies); // within the interval: not checked
    expect(freezer.count).toBe(1);
    freezer.tick(1000, bodies);
    expect(freezer.count).toBe(0);
    expect(ball.linearVelocity().x).toBeCloseTo(3, 5);
    for (let i = 0; i < 30; i++) w.step(DT);
    expect(ball.pose().position.y).toBeLessThan(10);
    expect(ball.pose().position.x).toBeGreaterThan(1);
    w.free();
  });

  it("skips a mesh collider with no mesh port", () => {
    const w = world();
    const colliders = new CellColliders(w);
    const c = cell();
    const meshy = { ...c, json: { ...c.json, shapes: { ...c.json.shapes!, shapes: [{ kind: "mesh" as const, mesh: "m.glb#0", convex: true, scale: [1, 1, 1] as [number, number, number] }] } } };
    colliders.begin(meshy);
    colliders.add(meshy, 0);
    expect(colliders.skipped).toBe(1);
    w.free();
  });
});
