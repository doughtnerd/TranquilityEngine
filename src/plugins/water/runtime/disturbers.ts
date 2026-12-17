// Who disturbs the water without setup (ADR 0663 §1): moving colliders whose bounds cross the water line press their
// slice into the wake field, and nodes with a `WaterDisturber` but no collider press a round footprint. `Buoyancy`
// bodies push their own (the Physics plugin's `engine.BuoyancyWater`), so colliders on them are skipped here.
//
// Physics is an optional dependency (ADR 0374): its module is loaded with `import()` when it is active for this
// activation, as the Camera Shake plugin's impulses do. Until it has loaded, and without physics, only `WaterDisturber`
// nodes disturb the water. Colliders are read through the physics plugin's public classes and their shape fields
// (`BoxCollider.size`, `SphereCollider.radius`, ...), sized as the physics world builds them (`shape3d.ts`).
//
// Visual only: everything is skipped while the World collects no footprints (`waterDisturbancesEnabled`: a World
// that draws no water, a server).
import type * as PhysicsModule from "../../physics/runtime";
import { type EngineSystem, PresentationSystemGroup, type SystemState } from "../../../engine/core/systems";
import type { World } from "../../../engine/core/World";
import { AXIS_INDEX, capsuleSize, sphereRadius } from "../../../engine/physics/shape3d";
import { MeshRenderer } from "../../../engine/render/components";
import { meshesIfLoaded, type ModelMesh } from "../../../engine/scene/models";
import { pushWaterFootprint, tuneWaterFootprint, waterDisturbancesEnabled, type WaterFootprint } from "../../../engine/render/water/disturbances";
import { WaterDisturber } from "../../../engine/render/water/WaterDisturber";
import { firstSurface, flatSample, sampleSurfaceInto, waterTime, type SurfaceQuery, type WaterSurface } from "../../../engine/render/water/WaterSurface";

export type WaterPhysics = Pick<typeof PhysicsModule, "Collider" | "BoxCollider" | "SphereCollider" | "CapsuleCollider" | "MeshCollider" | "CharacterController" | "RigidBody" | "Buoyancy">;

let active = false;
let physics: WaterPhysics | null = null;
let loading: Promise<void> | null = null;

/** Whether colliders disturb the water: set at each activation (loads the physics module the first time it's on). */
export function setWaterPhysics(on: boolean): void {
  active = on;
  if (on && !physics && !loading) {
    loading = import("../../physics/runtime").then(
      (m) => {
        physics = m;
      },
      (err: unknown) => {
        loading = null;
        console.warn(`[myco] water: colliders don't disturb the water: the physics module failed to load (${String(err)}).`);
      },
    );
  }
}

/** A capsule whose axis is within about 11° of vertical is sliced as one (a circle); a more tilted one as its box. */
const VERTICAL = 0.98;
/** An ellipse with the area of the rectangle it stands for: half-axes 2/√π of the rectangle's half sides. */
const RECT_TO_ELLIPSE = 2 / Math.sqrt(Math.PI);
/** A `WaterDisturber` without a collider: its radius when `radius` is 0 (m). */
const DEFAULT_RADIUS = 0.5;

/** Where the water's height is sampled, and the sample, reused: a footprint a frame allocates nothing. */
const QUERY: SurfaceQuery = { x: 0.5, z: 0.5, time: 0.5 };
const WATER = flatSample();

/** The water's height at world (x, z) at water time `time`. */
function heightAt(water: WaterSurface, x: number, z: number, time: number): number {
  QUERY.x = x;
  QUERY.z = z;
  QUERY.time = time;
  return sampleSurfaceInto(water, QUERY, WATER).height;
}

/** The footprint the system fills and pushes (pushes copy it). */
const F: WaterFootprint = { key: {}, x: 0, z: 0, hx: 1, hz: 0, halfLength: 0, halfWidth: 0, depth: 0, profile: "round", vx: 0, vy: 0, vz: 0, strength: 1, foam: 0.5, node: null, group: null };

/** Where each collider or disturber was last frame, for the speed of those without a dynamic body. */
const lastSeen = new WeakMap<object, { x: number; y: number; z: number; t: number }>();

/** Sets `F`'s velocity from how `who` moved since it was last seen (0 the first time). */
function measure(who: object, x: number, y: number, z: number, now: number): void {
  const last = lastSeen.get(who);
  if (last && now > last.t) {
    const k = 1 / (now - last.t);
    F.vx = (x - last.x) * k;
    F.vy = (y - last.y) * k;
    F.vz = (z - last.z) * k;
  } else F.vx = F.vy = F.vz = 0;
  if (last) {
    last.x = x;
    last.y = y;
    last.z = z;
    last.t = now;
  } else lastSeen.set(who, { x, y, z, t: now });
}

/** A round slice: centre, radius on the water and depth below it at the centre. */
function round(x: number, z: number, radius: number, depth: number): boolean {
  F.x = x;
  F.z = z;
  F.hx = 1;
  F.hz = 0;
  F.halfLength = F.halfWidth = radius;
  F.depth = depth;
  F.profile = "round";
  return radius > 0 && depth > 0;
}

/** A sphere's slice at water level `h`: the circle where it crosses, as deep as its bottom is under. */
function sliceSphere(cx: number, cy: number, cz: number, r: number, h: number): boolean {
  if (!(cy - r < h && cy + r > h)) return false;
  const dy = h - cy;
  return round(cx, cz, Math.sqrt(Math.max(0, r * r - dy * dy)), h - (cy - r));
}

/** An upright capsule's slice: its radius along the straight part, the cap's circle at either end. */
function sliceCapsule(cx: number, cy: number, cz: number, r: number, halfHeight: number, h: number): boolean {
  const bottom = cy - halfHeight - r, top = cy + halfHeight + r;
  if (!(bottom < h && top > h)) return false;
  const off = h > cy + halfHeight ? h - cy - halfHeight : h < cy - halfHeight ? cy - halfHeight - h : 0;
  return round(cx, cz, Math.sqrt(Math.max(0, r * r - off * off)), h - bottom);
}

/**
 * An oriented box's slice (world centre `c`, half-extent axes `a`, each a world vector): the two axes nearest level,
 * projected on the water, make its rectangle, given as the ellipse of the same area (flat profile); its depth is how
 * far the box's lowest point is under.
 */
function sliceBox(cx: number, cy: number, cz: number, a: readonly (readonly number[])[], h: number): boolean {
  const ext = Math.abs(a[0]![1]!) + Math.abs(a[1]![1]!) + Math.abs(a[2]![1]!);
  if (!(cy - ext < h && cy + ext > h)) return false;
  let up = 0, upness = -1;
  for (let i = 0; i < 3; i++) {
    const len = Math.hypot(a[i]![0]!, a[i]![1]!, a[i]![2]!);
    const v = len > 0 ? Math.abs(a[i]![1]!) / len : 0;
    if (v > upness) [up, upness] = [i, v];
  }
  const u = a[(up + 1) % 3]!, v = a[(up + 2) % 3]!;
  const lu = Math.hypot(u[0]!, u[2]!), lv = Math.hypot(v[0]!, v[2]!);
  const [long, short, dir] = lu >= lv ? [lu, lv, u] : [lv, lu, v];
  F.x = cx;
  F.z = cz;
  F.hx = long > 1e-9 ? dir[0]! / long : 1;
  F.hz = long > 1e-9 ? dir[2]! / long : 0;
  F.halfLength = long * RECT_TO_ELLIPSE;
  F.halfWidth = short * RECT_TO_ELLIPSE;
  F.depth = Math.min(h - (cy - ext), 2 * ext);
  F.profile = "flat";
  return F.halfLength > 0 && F.halfWidth > 0 && F.depth > 0;
}

/** The box around meshes' vertices (mesh space), cached per loaded mesh list. */
const meshBoxes = new WeakMap<readonly ModelMesh[], { min: number[]; max: number[] } | null>();
function meshBox(meshes: readonly ModelMesh[]): { min: number[]; max: number[] } | null {
  let box = meshBoxes.get(meshes);
  if (box !== undefined) return box;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const m of meshes) {
    const p = m.data.positions;
    for (let i = 0; i + 2 < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k]!, p[i + k]!);
        max[k] = Math.max(max[k]!, p[i + k]!);
      }
    }
  }
  box = min[0]! <= max[0]! ? { min, max } : null;
  meshBoxes.set(meshes, box);
  return box;
}

type AnyCollider = InstanceType<WaterPhysics["Collider"]>;

/**
 * Fills `F`'s shape with `c`'s slice at water level (sampled at the shape's centre); false when it doesn't cross the
 * water line (or a mesh is still loading).
 */
function slice(p: WaterPhysics, c: AnyCollider, world: World, water: WaterSurface, time: number): boolean {
  const e = c.node.entity, m = world.worldMatrix(e), o = e * 16;
  const col = (i: number): [number, number, number] => [m[o + i * 4]!, m[o + i * 4 + 1]!, m[o + i * 4 + 2]!];
  const scale = [Math.hypot(...col(0)), Math.hypot(...col(1)), Math.hypot(...col(2))];
  const at = (lx: number, ly: number, lz: number): [number, number, number] => [
    m[o]! * lx + m[o + 4]! * ly + m[o + 8]! * lz + m[o + 12]!,
    m[o + 1]! * lx + m[o + 5]! * ly + m[o + 9]! * lz + m[o + 13]!,
    m[o + 2]! * lx + m[o + 6]! * ly + m[o + 10]! * lz + m[o + 14]!,
  ];
  const [cx, cy, cz] = at(c.center.x, c.center.y, c.center.z);
  const h = heightAt(water, cx, cz, time);
  if (c instanceof p.SphereCollider) return sliceSphere(cx, cy, cz, sphereRadius(c.radius, scale), h);
  if (c instanceof p.BoxCollider) {
    const s = [c.size.x, c.size.y, c.size.z];
    return sliceBox(cx, cy, cz, [0, 1, 2].map((i) => col(i).map((v) => (v * s[i]!) / 2)), h);
  }
  const capsule = c instanceof p.CharacterController ? { radius: c.radius, height: c.height, axis: 1 as const, upright: true } : c instanceof p.CapsuleCollider ? { radius: c.radius, height: c.height, axis: AXIS_INDEX[c.direction] ?? 1, upright: false } : null;
  if (capsule) {
    const { radius, halfHeight } = capsuleSize(capsule.radius, capsule.height, capsule.axis, scale);
    const axis = col(capsule.axis), len = Math.hypot(...axis) || 1;
    if (capsule.upright || Math.abs(axis[1]) / len >= VERTICAL) return sliceCapsule(cx, cy, cz, radius, halfHeight, h);
    // Tilted: the box around it, turned with it.
    const across = [0, 1, 2].filter((i) => i !== capsule.axis).map((i) => col(i).map((v, _, a) => (v / (Math.hypot(...a) || 1)) * radius));
    return sliceBox(cx, cy, cz, [axis.map((v) => (v / len) * (halfHeight + radius)), ...across], h);
  }
  if (c instanceof p.MeshCollider) {
    const ref = c.mesh || c.node.getBehavior(MeshRenderer)?.mesh || "";
    const meshes = ref ? meshesIfLoaded(ref) : null;
    const box = meshes?.length ? meshBox(meshes) : null;
    if (!box) return false;
    const [bx, by, bz] = at(c.center.x + (box.min[0]! + box.max[0]!) / 2, c.center.y + (box.min[1]! + box.max[1]!) / 2, c.center.z + (box.min[2]! + box.max[2]!) / 2);
    const hb = heightAt(water, bx, bz, time);
    return sliceBox(bx, by, bz, [0, 1, 2].map((i) => col(i).map((v) => (v * (box.max[i]! - box.min[i]!)) / 2)), hb);
  }
  return false;
}

/** Pushes the slice of each moving collider crossing the water (not triggers, not static, not on a Buoyancy body). */
function pushColliders(p: WaterPhysics, world: World, water: WaterSurface, time: number, now: number): void {
  for (const c of world._componentsOfType(p.Collider)) {
    if (!c.isActiveAndEnabled || c.isTrigger || !c.node.transform || world.inEditMode(c.node.entity)) continue;
    const controller = c instanceof p.CharacterController ? c : null;
    const body = controller ? null : c.attachedRigidbody;
    if (!controller && (!body || body.bodyType === "static")) continue;
    const owner = body ? body.node : c.node;
    if (owner.getBehavior(p.Buoyancy) || c.node.getBehavior(p.Buoyancy)) continue;
    const disturber = c.node.getBehavior(WaterDisturber) ?? owner.getBehavior(WaterDisturber);
    if (disturber && !(disturber.strength > 0)) continue;
    // Its velocity: a dynamic body's; else measured from its motion every frame (a controller's own when it moved).
    if (body?.bodyType === "dynamic") ({ x: F.vx, y: F.vy, z: F.vz } = body.velocity);
    else {
      const e = c.node.entity, m = world.worldMatrix(e), o = e * 16;
      measure(c, m[o + 12]!, m[o + 13]!, m[o + 14]!, now);
      const v = controller?.velocity;
      if (v && (v.x || v.y || v.z)) [F.vx, F.vy, F.vz] = [v.x, v.y, v.z];
    }
    if (!slice(p, c, world, water, time)) continue;
    F.key = c;
    F.node = owner;
    F.group = body ?? c;
    if (tuneWaterFootprint(F, disturber)) pushWaterFootprint(world, F);
  }
}

/** Pushes a round footprint for each `WaterDisturber` on a node without a collider, body or Buoyancy, where it crosses the water. */
function pushDisturbers(p: WaterPhysics | null, world: World, water: WaterSurface, time: number, now: number): void {
  for (const d of world._componentsOfType(WaterDisturber)) {
    const node = d.node;
    if (!d.isActiveAndEnabled || !(d.strength > 0) || !node.transform || world.inEditMode(node.entity)) continue;
    if (p && (node.getBehavior(p.Collider) || node.getBehavior(p.RigidBody) || node.getBehavior(p.Buoyancy))) continue;
    const e = node.entity, m = world.worldMatrix(e), o = e * 16;
    const x = m[o + 12]!, y = m[o + 13]!, z = m[o + 14]!;
    const radius = d.radius > 0 ? d.radius : DEFAULT_RADIUS;
    const reach = d.depth > 0 ? d.depth : radius;
    const h = heightAt(water, x, z, time);
    measure(d, x, y, z, now);
    if (!(y - reach < h && y + reach > h) || !round(x, z, radius, h - (y - reach))) continue;
    F.key = d;
    F.node = node;
    F.group = d;
    if (tuneWaterFootprint(F, { strength: d.strength, foam: d.foam, radius: 0, depth: 0 })) pushWaterFootprint(world, F);
  }
}

/**
 * @internal Registered by the Water plugin. Once a frame in late update, after scripts (so a character controller's
 * move this frame counts) and after the frame's fixed steps (so bodies are where physics put them): the footprints of
 * moving colliders and of `WaterDisturber` nodes in the World's first enabled surface. Only where water is drawn.
 */
export const WATER_DISTURBERS_SYSTEM: EngineSystem = {
  name: "water.Disturbers",
  group: PresentationSystemGroup,
  after: ["engine.LateUpdateScripts"],
  onUpdate({ world }: SystemState) {
    if (!waterDisturbancesEnabled(world)) return;
    const water = firstSurface(world);
    if (!water) return;
    const time = waterTime(world), now = world.time.time;
    const p = active ? physics : null;
    if (p) pushColliders(p, world, water, time, now);
    pushDisturbers(p, world, water, time, now);
  },
};
