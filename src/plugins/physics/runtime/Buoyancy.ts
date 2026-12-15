/**
 * Buoyancy (ADR 0072): floats a node on the World's water by sampling the water surface at a few
 * local points. Physics mode pushes the node's 3D RigidBody up at each submerged point; kinematic
 * mode places the node on the waves directly. Runs in a fixed-step system after scripts and before
 * the 3D physics push, and needs no renderer, so servers float objects the same as clients.
 *
 * Its sample points also disturb the water where it is drawn (ADR 0663 §1): once a frame, after physics, each point
 * under water pushes a round footprint into the wake field, so floating things ripple as they bob and splash as they
 * fall in. That's visual only and does nothing on a server (`waterDisturbancesEnabled`); it never changes the forces.
 */
import { physics3DOf } from "./systems3d";
import { Component } from "../../../engine/core/Component";
import { Quaternion, Vector2, Vector3 } from "../../../engine/core/math";
import { component, field } from "../../../engine/core/registry";
import { type EngineSystem, FixedStepSimulationSystemGroup, PresentationSystemGroup } from "../../../engine/core/systems";
import type { World } from "../../../engine/core/World";
import { pushWaterFootprint, tuneWaterFootprint, waterDisturbancesEnabled, type WaterFootprint } from "../../../engine/render/water/disturbances";
import { WaterDisturber } from "../../../engine/render/water/WaterDisturber";
import { firstSurface, sampleSurface, waterTime, type WaterSurface } from "../../../engine/render/water/WaterSurface";
import { RigidBody } from "./RigidBody";

export type BuoyancyMode = "physics" | "kinematic";

/**
 * Floats its node on the World's first enabled WaterSurface.
 *
 * - `physics`: each submerged point pushes the node's RigidBody up with a force of
 *   depth × `strength` × mass × g / point count (at `strength` 1 the body floats with its points
 *   1 unit deep on average; 2 floats it at half that), at the point, so waves pitch and roll it;
 *   while submerged, `drag` and `angularDrag` slow it in proportion to `submerged`.
 * - `kinematic`: sets the node's height to the mean water height at its points, and its pitch and
 *   roll to the plane fitted through them, eased by `follow` (for scripted ships and props).
 */
@component("engine.Buoyancy")
export class Buoyancy extends Component {
  @field(String, { choices: ["physics", "kinematic"] }) mode: BuoyancyMode = "physics";
  /** Local sample points. Empty: the four corners of `size`. */
  @field([Vector3]) points: Vector3[] = [];
  /** Width (x) and length (z) whose corners are the sample points when `points` is empty. */
  @field(Vector2) size = new Vector2(1, 1);
  /** Physics: lift per unit of depth, relative to the body's weight. */
  @field(Number) strength = 1;
  /** Physics: linear drag per second while submerged. */
  @field(Number) drag = 1;
  /** Physics: angular drag per second while submerged. */
  @field(Number) angularDrag = 1;
  /** Kinematic: how quickly the node follows the waves, per second (0 snaps to them). */
  @field(Number) follow = 8;
  /**
   * Whether its sample points disturb the water where it's drawn (ADR 0663): each one under water presses a disc
   * (half the spacing between points across, as deep as the point is) into the wake field, and a fast drop splashes.
   * A `WaterDisturber` on the node tunes it: its radius replaces the disc's, its depth caps the point's (ADR 0758), so
   * a point bobbing through the surface presses the water smoothly in and out. Visual only: it never changes the forces.
   */
  @field(Boolean) disturbWater = true;

  /** @internal */ _submerged = 0;
  private warnedBody = false;
  /** One footprint key per sample point, and where the node was when its footprints were last pushed (for its speed without a dynamic body). */
  private waterKeys: object[] = [];
  private waterLast: { x: number; y: number; z: number; t: number } | null = null;

  /** The fraction of sample points under water at the last fixed step, 0–1. Read-only. */
  get submerged(): number {
    return this._submerged;
  }

  /** The local sample points in use: `points`, or the corners of `size`. */
  samplePoints(): Vector3[] {
    if (this.points.length) return this.points.map((p) => new Vector3(p.x, p.y, p.z));
    const hx = this.size.x / 2, hz = this.size.y / 2;
    return [new Vector3(-hx, 0, -hz), new Vector3(hx, 0, -hz), new Vector3(hx, 0, hz), new Vector3(-hx, 0, hz)];
  }

  /** @internal One fixed step: `time` is the water clock, `dt` the step. */
  _step(world: World, time: number, dt: number): void {
    const water = firstSurface(world);
    const node = this.node;
    if (!water || !node.transform) {
      this._submerged = 0;
      return;
    }
    if (this.mode === "kinematic") this.stepKinematic(world, water, time, dt);
    else this.stepPhysics(world, water, time, dt);
  }

  /** @internal Once a frame where water is drawn: push a footprint for each sample point under water. */
  _disturbWater(world: World, water: WaterSurface, time: number): void {
    const node = this.node;
    if (!node.transform) return;
    const disturber = node.getBehavior(WaterDisturber);
    if (disturber && !(disturber.strength > 0)) return;
    const e = node.entity;
    const m = world.worldMatrix(e), o = e * 16;
    const cx = m[o + 12], cy = m[o + 13], cz = m[o + 14];
    // The node's speed: its dynamic body's, else measured from how it moved since the last frame.
    const last = this.waterLast, now = world.time.time;
    const body = node.getBehavior(RigidBody);
    let vx = 0, vy = 0, vz = 0;
    if (body?.bodyType === "dynamic") ({ x: vx, y: vy, z: vz } = body.velocity);
    else if (last && now > last.t) [vx, vy, vz] = [(cx - last.x) / (now - last.t), (cy - last.y) / (now - last.t), (cz - last.z) / (now - last.t)];
    this.waterLast = { x: cx, y: cy, z: cz, t: now };
    const points = this.samplePoints();
    const wx: number[] = [], wy: number[] = [], wz: number[] = [];
    for (const p of points) {
      wx.push(m[o] * p.x + m[o + 4] * p.y + m[o + 8] * p.z + cx);
      wy.push(m[o + 1] * p.x + m[o + 5] * p.y + m[o + 9] * p.z + cy);
      wz.push(m[o + 2] * p.x + m[o + 6] * p.y + m[o + 10] * p.z + cz);
    }
    // Half the smallest spacing between points on the water (the four corners: half the smaller side).
    let spacing = Infinity;
    for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) spacing = Math.min(spacing, Math.hypot(wx[i]! - wx[j]!, wz[i]! - wz[j]!));
    const radius = Number.isFinite(spacing) && spacing > 1e-3 ? spacing / 2 : 0.5;
    const f = FOOTPRINT;
    for (let i = 0; i < points.length; i++) {
      const depth = sampleSurface(water, wx[i]!, wz[i]!, time).height - wy[i]!;
      if (!(depth > 0)) continue;
      f.key = this.waterKeys[i] ??= {};
      f.x = wx[i]!;
      f.z = wz[i]!;
      f.halfLength = f.halfWidth = radius;
      f.depth = depth;
      f.profile = "round";
      f.vx = vx;
      f.vy = vy;
      f.vz = vz;
      f.node = node;
      f.group = this;
      if (tuneWaterFootprint(f, disturber)) pushWaterFootprint(world, f);
    }
  }

  private stepPhysics(world: World, water: Parameters<typeof sampleSurface>[0], time: number, dt: number): void {
    const body = this.node.getComponent(RigidBody);
    const e = this.node.entity;
    const m = world.worldMatrix(e), o = e * 16;
    const points = this.samplePoints();
    // The body's centre of mass is its node's origin (ADR 0045: colliders on bodies have no density).
    const cx = m[o + 12], cy = m[o + 13], cz = m[o + 14];
    const g = gravity(world);
    const mass = body ? Math.max(body.mass, 1e-4) : 1;
    let under = 0;
    let fx = 0, fy = 0, fz = 0, tx = 0, ty = 0, tz = 0;
    for (const p of points) {
      const wx = m[o] * p.x + m[o + 4] * p.y + m[o + 8] * p.z + cx;
      const wy = m[o + 1] * p.x + m[o + 5] * p.y + m[o + 9] * p.z + cy;
      const wz = m[o + 2] * p.x + m[o + 6] * p.y + m[o + 10] * p.z + cz;
      const depth = sampleSurface(water, wx, wz, time).height - wy;
      if (depth <= 0) continue;
      under++;
      const lift = (depth * this.strength * mass * g) / points.length;
      fy += lift;
      // torque = r × F with F = (0, lift, 0)
      const rx = wx - cx, rz = wz - cz;
      tx += -rz * lift;
      tz += rx * lift;
    }
    this._submerged = points.length ? under / points.length : 0;
    if (!body || body.bodyType !== "dynamic") {
      if (!body && !this.warnedBody) {
        this.warnedBody = true;
        console.warn(`[myco] ${this.node.name}: Buoyancy in physics mode needs a RigidBody on the node; use mode "kinematic" to float without one.`);
      }
      return;
    }
    if (fy) body.addForce({ x: fx, y: fy, z: fz });
    if (tx || ty || tz) body.addTorque({ x: tx, y: ty, z: tz });
    if (this._submerged > 0 && dt > 0) {
      const lin = Math.max(0, 1 - Math.max(0, this.drag) * this._submerged * dt);
      const ang = Math.max(0, 1 - Math.max(0, this.angularDrag) * this._submerged * dt);
      if (lin < 1) {
        const v = body.velocity;
        body.velocity = { x: v.x * lin, y: v.y * lin, z: v.z * lin };
      }
      if (ang < 1) {
        const w = body.angularVelocity;
        body.angularVelocity = { x: w.x * ang, y: w.y * ang, z: w.z * ang };
      }
    }
  }

  private stepKinematic(world: World, water: Parameters<typeof sampleSurface>[0], time: number, dt: number): void {
    const t = this.node.transform!;
    const e = this.node.entity;
    const m = world.worldMatrix(e), o = e * 16;
    const px = m[o + 12], py = m[o + 13], pz = m[o + 14];
    // Heading: the node's local X axis projected onto the ground.
    const yaw = Math.atan2(-m[o + 2], m[o]);
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    const sx = Math.hypot(m[o], m[o + 1], m[o + 2]) || 1;
    const sz = Math.hypot(m[o + 8], m[o + 9], m[o + 10]) || 1;
    const points = this.samplePoints();
    // Points in the heading frame (u along local X, v along local Z), ignoring the current tilt so the result doesn't feed back.
    let n = 0, su = 0, sv = 0, sh = 0, suu = 0, svv = 0, suv = 0, suh = 0, svh = 0;
    for (const p of points) {
      const u = p.x * sx, v = p.z * sz;
      // Rotation about Y by yaw: local x → (cos, 0, -sin), local z → (sin, 0, cos).
      const wx = px + u * cos + v * sin;
      const wz = pz - u * sin + v * cos;
      const h = sampleSurface(water, wx, wz, time).height;
      n++; su += u; sv += v; sh += h; suu += u * u; svv += v * v; suv += u * v; suh += u * h; svh += v * h;
    }
    if (!n) return;
    const meanH = sh / n;
    this._submerged = 1;
    // Least-squares plane h = a + b·u + c·v (centred, so a = mean).
    const mu = su / n, mv = sv / n;
    const cuu = suu / n - mu * mu, cvv = svv / n - mv * mv, cuv = suv / n - mu * mv;
    const cuh = suh / n - mu * meanH, cvh = svh / n - mv * meanH;
    const det = cuu * cvv - cuv * cuv;
    let b = 0, c = 0;
    if (Math.abs(det) > 1e-9) {
      b = (cuh * cvv - cvh * cuv) / det;
      c = (cvh * cuu - cuh * cuv) / det;
    } else if (cuu > 1e-9) b = cuh / cuu;
    else if (cvv > 1e-9) c = cvh / cvv;
    // The plane's normal in the heading frame, and the tilt that takes up to it.
    const nl = Math.hypot(b, 1, c);
    const nx = -b / nl, ny = 1 / nl, nz = -c / nl;
    const tilt = Quaternion.axisAngle([nz, 0, -nx], Math.acos(Math.min(1, ny)));
    const heading = Quaternion.rotateY(yaw);
    const target = heading.multiply(tilt).normalize();
    const k = this.follow > 0 ? 1 - Math.exp(-this.follow * dt) : 1;
    t.worldPosition = new Vector3(px, py + (meanH - py) * k, pz);
    t.worldRotation = Quaternion.nlerp(t.worldRotation, target, k);
  }
}

/** The downward pull of gravity: the 3D physics world's, else the project's. */
function gravity(world: World): number {
  const g = physics3DOf(world)?.gravity;
  if (g) return Math.hypot(g.x, g.y, g.z);
  const s = world.settings.physics.gravity as readonly number[];
  return Math.hypot(s[0] ?? 0, s[1] ?? -9.81, s[2] ?? 0);
}

/** The footprint `_disturbWater` fills and pushes (pushes copy it). */
const FOOTPRINT: WaterFootprint = { key: {}, x: 0, z: 0, hx: 1, hz: 0, halfLength: 0, halfWidth: 0, depth: 0, profile: "round", vx: 0, vy: 0, vz: 0, strength: 1, foam: 0.5, node: null, group: null };

// After scripts' fixedUpdate (so a script's waveScale or force this step counts) and before the 3D push.
/** @internal Registered by the Physics 3D plugin. */
export const BUOYANCY_SYSTEM: EngineSystem = {
  name: "engine.Buoyancy",
  group: FixedStepSimulationSystemGroup,
  after: ["engine.FixedUpdateScripts"],
  before: ["engine.Physics3DPush"],
  onUpdate: ({ world, dt }) => {
    const floats = world._componentsOfType(Buoyancy);
    if (!floats.length) return;
    const time = waterTime(world);
    for (const b of floats) if (b.isActiveAndEnabled) b._step(world, time, dt);
  },
};

/**
 * @internal Registered by the Physics plugin. Buoyancy bodies' footprints in the water (ADR 0663), once a frame after
 * scripts' lateUpdate, where the bodies are drawn: per frame rather than per fixed step, so a frame without a fixed
 * step doesn't drop them (the field would let the water fill back in, and they would splash again). Only where water
 * is drawn (`waterDisturbancesEnabled`): nothing on a server.
 */
export const BUOYANCY_WATER_SYSTEM: EngineSystem = {
  name: "engine.BuoyancyWater",
  group: PresentationSystemGroup,
  after: ["engine.LateUpdateScripts"],
  onUpdate: ({ world }) => {
    if (!waterDisturbancesEnabled(world)) return;
    const floats = world._componentsOfType(Buoyancy);
    if (!floats.length) return;
    const water = firstSurface(world);
    if (!water) return;
    const time = waterTime(world);
    for (const b of floats) if (b.isActiveAndEnabled && b.disturbWater && !world.inEditMode(b.node.entity)) b._disturbWater(world, water, time);
  },
};
