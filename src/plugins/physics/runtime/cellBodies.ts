/**
 * Streamed cells in 3D physics (ADR 0786 §1.6 "Physics", T15), over the neutral backend interface (Rapier never
 * appears here or in the public API):
 * - **`CellColliders`**, activation's `CellColliderPort`: one fixed body per cell at the cell's origin (less the physics
 *   origin, §3), its collider rows added to it one by one (each row's rigid matrix is its pose on the body, its shape
 *   from the cell's `shapes` table, scale already baked in); removing the cell removes the body and its colliders.
 * - **`BodyFreezer`**: a dynamic body over a cell that isn't active is frozen (made kinematic, its velocities kept
 *   aside and zeroed) until the cell under it activates, so nothing falls through a floor that streamed out. Checked
 *   per body once a `intervalMs` (default a second), not per frame, from the partition's `stateAt` at its position.
 * Internal: not public API.
 */
import type { World } from "../../../engine/core/World";
import { COLLIDER_FLAGS, COLLIDER_ROW } from "../../../engine/scene/partition/cellFile";
import type { CellColliderPort } from "../../../engine/scene/partition/activation";
import type { LoadedCell } from "../../../engine/scene/partition/cellLoader";
import type { CellShape } from "../../../engine/scene/partition/cellSections";
import type { CellKey, CellState } from "../../../engine/scene/partition/types";
import type { BackendBody, BodySettings, Dim3, PhysicsWorldBackend, Quat, ShapeDesc3D, Vec3 } from "./backend";
import { RigidBody } from "./RigidBody";

type Body3 = BackendBody<Dim3>;

/** What `CellColliders` needs beyond the backend world. */
export interface CellCollidersOptions {
  /** Collision groups of a physics layer name (`physics/layers.ts`' `groupsOf`; default: every layer meets every layer). */
  readonly groupsOf?: (layer: string) => number;
  /** A mesh shape's triangles or hull, scaled (the model's meshes, loaded with the cell's assets); null skips the collider. */
  readonly meshShape?: (shape: Extract<CellShape, { kind: "mesh" }>) => ShapeDesc3D | null;
  /** The physics origin (§3), world space; default zero. */
  readonly origin?: () => readonly [number, number, number];
}

/** A cell's fixed body and the shapes its rows use. */
interface CellBody {
  readonly body: Body3;
  readonly shapes: (ShapeDesc3D | null)[];
  readonly groups: number[];
}

const ZERO: readonly [number, number, number] = [0, 0, 0];
const IDENTITY: Quat = { x: 0, y: 0, z: 0, w: 1 };

/** Cells' static colliders on fixed bodies (activation's collider port). */
export class CellColliders implements CellColliderPort {
  /** Colliders whose mesh shape wasn't available (skipped). */
  skipped = 0;
  private readonly bodies = new Map<CellKey, CellBody>();
  private readonly groupsOf: (layer: string) => number;
  private readonly meshShape: NonNullable<CellCollidersOptions["meshShape"]> | null;
  private readonly origin: () => readonly [number, number, number];

  constructor(
    private readonly world: PhysicsWorldBackend<Dim3>,
    options: CellCollidersOptions = {},
  ) {
    this.groupsOf = options.groupsOf ?? (() => 0xffffffff);
    this.meshShape = options.meshShape ?? null;
    this.origin = options.origin ?? (() => ZERO);
  }

  begin(cell: LoadedCell): void {
    if (this.bodies.has(cell.key)) return;
    const o = cell.header.origin, p = this.origin();
    const body = this.world.createBody("static", { position: { x: o[0] - p[0], y: o[1] - p[1], z: o[2] - p[2] }, rotation: IDENTITY }, null);
    const table = cell.json.shapes;
    const shapes = (table?.shapes ?? []).map((s) => this.shapeOf(s));
    const groups = (table?.layers ?? []).map((l) => this.groupsOf(l));
    this.bodies.set(cell.key, { body, shapes, groups });
  }

  add(cell: LoadedCell, row: number): void {
    const cb = this.bodies.get(cell.key);
    const rows = cell.colliders;
    if (!cb || !rows) throw new Error(`partition: cell ${cell.header.key} has no collider body or rows`);
    const w = rows.words, f = rows.floats, o = row * COLLIDER_ROW.WORDS;
    const shape = cb.shapes[w[o + COLLIDER_ROW.SHAPE]!];
    if (!shape) {
      this.skipped++;
      return;
    }
    const material = cell.json.shapes?.materials[w[o + COLLIDER_ROW.MATERIAL]!];
    const m = o + COLLIDER_ROW.MATRIX;
    this.world.createCollider({
      shape,
      pose: { position: { x: f[m + 3]!, y: f[m + 7]!, z: f[m + 11]! }, rotation: rotationOf(f, m) },
      parent: cb.body,
      sensor: (w[o + COLLIDER_ROW.FLAGS]! & COLLIDER_FLAGS.TRIGGER) !== 0,
      friction: material?.friction ?? 0.5,
      restitution: material?.bounciness ?? 0,
      groups: cb.groups[w[o + COLLIDER_ROW.LAYER]!] ?? 0xffffffff,
    });
  }

  end(key: CellKey): void {
    const cb = this.bodies.get(key);
    if (!cb) return;
    this.world.removeBody(cb.body);
    this.bodies.delete(key);
  }

  private shapeOf(s: CellShape): ShapeDesc3D | null {
    switch (s.kind) {
      case "box":
        return { kind: "box", halfExtents: { x: s.halfExtents[0], y: s.halfExtents[1], z: s.halfExtents[2] } };
      case "sphere":
        return { kind: "sphere", radius: s.radius };
      case "capsule":
        return { kind: "capsule", radius: s.radius, halfHeight: s.halfHeight };
      case "mesh":
        return this.meshShape ? this.meshShape(s) : null;
    }
  }
}

/** The rotation of a row-major 3 × 4 matrix at `m` (rigid: no scale), as a quaternion (Shepperd's method). */
function rotationOf(f: Float32Array, m: number): Quat {
  const m00 = f[m]!, m01 = f[m + 1]!, m02 = f[m + 2]!;
  const m10 = f[m + 4]!, m11 = f[m + 5]!, m12 = f[m + 6]!;
  const m20 = f[m + 8]!, m21 = f[m + 9]!, m22 = f[m + 10]!;
  const trace = m00 + m11 + m22;
  let x: number, y: number, z: number, w: number;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1) * 2;
    w = s / 4;
    x = (m21 - m12) / s;
    y = (m02 - m20) / s;
    z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s;
    x = s / 4;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = s / 4;
    z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = s / 4;
  }
  const n = Math.hypot(x, y, z, w) || 1;
  return { x: x / n, y: y / n, z: z / n, w: w / n };
}

/** A dynamic body as the freezer sees it: its backend body and the settings it was configured with (the core's state). */
export interface FreezableBody {
  readonly body: Body3;
  readonly settings: BodySettings;
}

/** Where a point's cells stand (`PartitionService.stateAt`). */
export interface CellStateQuery {
  stateAt(x: number, y: number, z: number): CellState;
}

interface Frozen {
  readonly linear: Vec3;
  readonly angular: Vec3;
}

/** Freezes dynamic bodies over cells that aren't active, and thaws them when the cell activates. */
export class BodyFreezer {
  private readonly frozen = new Map<Body3, Frozen>();
  private last = -Infinity;
  private readonly interval: number;
  private readonly origin: () => readonly [number, number, number];

  constructor(
    private readonly cells: CellStateQuery,
    options: { readonly intervalMs?: number; readonly origin?: () => readonly [number, number, number] } = {},
  ) {
    this.interval = options.intervalMs ?? 1000;
    this.origin = options.origin ?? (() => ZERO);
  }

  /** Bodies frozen now. */
  get count(): number {
    return this.frozen.size;
  }

  isFrozen(body: Body3): boolean {
    return this.frozen.has(body);
  }

  /** Checks `bodies` when `intervalMs` has passed since the last check (milliseconds on any clock). Cheap otherwise. */
  tick(now: number, bodies: Iterable<FreezableBody>): void {
    if (now - this.last < this.interval) return;
    this.last = now;
    this.check(bodies);
  }

  /** Checks every body now. */
  check(bodies: Iterable<FreezableBody>): void {
    for (const [body] of this.frozen) if (body.removed) this.frozen.delete(body);
    const o = this.origin();
    for (const b of bodies) {
      if (b.body.removed) continue;
      const p = b.body.pose().position;
      const active = this.cells.stateAt(p.x + o[0], p.y + o[1], p.z + o[2]) === "active";
      const frozen = this.frozen.get(b.body);
      if (!active && !frozen) this.freeze(b);
      else if (active && frozen) this.thaw(b, frozen);
    }
  }

  /** Thaws every frozen body among `bodies` (the partition went away). */
  thawAll(bodies: Iterable<FreezableBody>): void {
    for (const b of bodies) {
      const frozen = this.frozen.get(b.body);
      if (frozen) this.thaw(b, frozen);
    }
    this.frozen.clear();
  }

  private freeze(b: FreezableBody): void {
    const body = b.body;
    const v = body.linearVelocity(), w = body.angularVelocity();
    this.frozen.set(body, { linear: { x: v.x, y: v.y, z: v.z }, angular: { x: w.x, y: w.y, z: w.z } });
    body.configure({ ...b.settings, type: "kinematic" });
    body.setLinearVelocity({ x: 0, y: 0, z: 0 });
    body.setAngularVelocity({ x: 0, y: 0, z: 0 });
  }

  private thaw(b: FreezableBody, frozen: Frozen): void {
    this.frozen.delete(b.body);
    b.body.configure(b.settings);
    b.body.setLinearVelocity(frozen.linear);
    b.body.setAngularVelocity(frozen.angular);
    b.body.wakeUp();
  }
}

/** A World's live dynamic 3D bodies, for the freezer (the physics core's state of each active `RigidBody`). */
export function* dynamicBodies(world: World): Generator<FreezableBody> {
  for (const rb of world._componentsOfType(RigidBody)) {
    const st = rb._state;
    if (st && st.active && rb.bodyType === "dynamic") yield st;
  }
}
