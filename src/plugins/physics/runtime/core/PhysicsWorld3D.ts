/**
 * The shared sync core's 3D half (ADR 0045, 0137): what `PhysicsCore` needs to know about 3D poses,
 * shapes and joints. Internal: game code uses RigidBody, the 3D colliders and the Physics facade.
 * Colliders and joints describe their own shape (`_shapeFields`, `_jointFields`, `_worldAnchors`, ADR 0305).
 */
import { DEG2RAD, Mat4, Quat, Quaternion, Vector3, type QuatLike } from "../../../../engine/core/math";
import type { World } from "../../../../engine/core/World";
import { shapeSignature } from "../../../../engine/physics/shape2d";
import { capsuleSize, scaledCenter, shapeSize3D, type ShapeFields3D } from "../../../../engine/physics/shape3d";
import { findHeightfieldSource3D, type Heightfield3D } from "../../../../engine/physics/heightfieldSource";
import { MeshRenderer } from "../../../../engine/render/components";
import type { GameObject } from "../../../../engine/core/GameObject";
import { meshesIfLoaded, meshTriangles, type ModelMesh } from "../../../../engine/scene/models";
import type { Transform } from "../../../../engine/core/Transform";
import type { WorldRayInto, WorldRayQuery } from "../../../../engine/core/worldServices";
import type { BackendRayInto, Dim3, PhysicsWorld3DBackend, JointDesc, JointSettings, PhysicsBackend3D, Pose, Quat as Q, ShapeDesc3D, Vec3 } from "../backend";
import { CharacterController, type ControllerColliderHit } from "../CharacterController";
import { Collider } from "../Collider";
import { AxisJoint, BallJoint, Joint } from "../Joint";
import { fromXTo } from "../jointFrame";
import { RigidBody } from "../RigidBody";
import { CollisionEvents, TriggerEvents } from "../systems3d";
import { bodyInertia, bodyMass } from "../bodyCommands";
import { PhysicsCore } from "./PhysicsCore";

interface Types3D {
  body: RigidBody;
  collider: Collider;
  character: CharacterController;
  joint: Joint;
  hit: ControllerColliderHit;
  movement: Vector3;
}

type P3 = Pose<Dim3>;

const pos = [0, 0, 0];
const rot = [0, 0, 0, 1];
const scl = [1, 1, 1];

/** Capsules lie along Y: the turn that lays one along X or Z (by axis index). */
const CAPSULE_TURN: readonly Quaternion[] = [Quat.fromAxisAngle(0, 0, 1, -Math.PI / 2), new Quaternion(), Quat.fromAxisAngle(1, 0, 0, Math.PI / 2)];

/** A plain quaternion (backends read fields, not getters). */
const plain = (q: QuatLike): Q => ({ x: q.x, y: q.y, z: q.z, w: q.w });
const quat = (q: Q): Quaternion => new Quaternion(q.x, q.y, q.z, q.w);
const v3 = (v: { x: number; y: number; z: number }): Vec3 => ({ x: v.x, y: v.y, z: v.z });

/** A heightfield collider's shape (ADR 0689 §2): its source's grid scaled with the node (heights by its y scale). */
function heightfieldShape(field: Heightfield3D | null, ws: readonly number[]): ShapeDesc3D {
  if (!field || field.columns < 2 || field.rows < 2) return { kind: "sphere", radius: 1e-4 };
  const sy = ws[1];
  const heights = sy === 1 ? field.heights : field.heights.map((h) => h * sy);
  const sizeX = Math.max(Math.abs(field.sizeX * ws[0]), 1e-4), sizeZ = Math.max(Math.abs(field.sizeZ * ws[2]), 1e-4);
  return { kind: "heightfield", columns: field.columns, rows: field.rows, sizeX, sizeZ, heights };
}

/** A drive target as a unit quaternion (a zero or non-finite one is the identity). */
function unitQuat(q: Q): Q {
  const len = Math.hypot(q.x, q.y, q.z, q.w);
  return len > 1e-9 && Number.isFinite(len) ? { x: q.x / len, y: q.y / len, z: q.z / len, w: q.w / len } : { x: 0, y: 0, z: 0, w: 1 };
}

/** A collider's world scale at a Transform version, and its text in the collider's signature. */
interface WorldScale {
  version: number;
  readonly scale: readonly number[];
  readonly text: string;
}
const scaleText = (scale: readonly number[]): string => scale.map((v) => v.toFixed(4)).join("|");
const UNSCALED: WorldScale = { version: 0, scale: [1, 1, 1], text: scaleText([1, 1, 1]) };

/** @internal One World's 3D physics: the shared core over a 3D backend. */
export class PhysicsWorld3D extends PhysicsCore<Dim3, Types3D> {
  protected readonly Body = RigidBody;
  protected readonly Collider = Collider;
  protected readonly Character = CharacterController;
  protected readonly Joint = Joint;
  protected readonly triggerEvents = TriggerEvents;
  protected readonly collisionEvents = CollisionEvents;
  protected readonly bodyName = "RigidBody";
  protected readonly down = { x: 0, y: -1, z: 0 };
  protected readonly identity: Q = { x: 0, y: 0, z: 0, w: 1 };

  declare readonly backend: PhysicsWorld3DBackend;

  // `raycastInto`'s reused state (ADR 0162, C14): nothing here is allocated per call.
  private rayExclude: ReadonlySet<GameObject> | null = null;
  private readonly rayDir: Vec3 = { x: 0, y: 0, z: 1 };
  private readonly rayHit: BackendRayInto = { collider: 0, distance: 0, point: { x: 0, y: 0, z: 0 } };
  /** The backend's predicate: a collider is skipped when its node is excluded. Made once. */
  private readonly rayAccept = (id: number): boolean => {
    const exclude = this.rayExclude;
    if (exclude === null || exclude.size === 0) return true;
    const c = this.colliderById.get(id);
    return c === undefined || !exclude.has(c.node);
  };

  constructor(world: World, backend: PhysicsBackend3D) {
    const g = world.settings.physics.gravity as readonly number[];
    super(world, backend, { x: g[0] ?? 0, y: g[1] ?? -9.81, z: g[2] ?? 0 });
  }

  /**
   * @internal The first non-sensor collider a ray hits whose node isn't in `query.excludeNodes`, written into
   * `out` (audio occlusion). Allocates nothing in this code: the exclusion runs inside the backend's query.
   */
  raycastInto(out: WorldRayInto, origin: Vec3, dir: Vec3, maxDistance: number, query: WorldRayQuery): boolean {
    const len = Math.hypot(dir.x, dir.y, dir.z);
    if (!(len > 0)) return false;
    const d = this.rayDir;
    d.x = dir.x / len;
    d.y = dir.y / len;
    d.z = dir.z / len;
    this.rayExclude = query.excludeNodes;
    const hit = this.rayHit;
    const found = this.backend.raycastInto(origin, d, maxDistance, query.groups, !query.includeSensors, this.rayAccept, hit);
    this.rayExclude = null;
    if (!found) return false;
    out.node = this.colliderById.get(hit.collider)?.node ?? null;
    out.distance = hit.distance;
    out.point.x = hit.point.x;
    out.point.y = hit.point.y;
    out.point.z = hit.point.z;
    return true;
  }

  protected vec(a: readonly number[]): Vec3 {
    return { x: a[0], y: a[1], z: a[2] ?? 0 };
  }
  protected ang(a: readonly number[]): Vec3 {
    return { x: a[0], y: a[1], z: a[2] };
  }
  protected rotate(r: Q, v: readonly number[]): number[] {
    const p = Quat.rotate(quat(r), new Vector3(v[0], v[1], v[2]));
    return [p.x, p.y, p.z];
  }

  /** A node's world position, rotation and (positive) scale. */
  private worldPose(entity: number): { p: Vector3; q: Quaternion; s: [number, number, number] } {
    Mat4.decompose(this.world.worldMatrix(entity), entity * 16, pos, 0, rot, 0, scl, 0);
    return { p: new Vector3(pos[0], pos[1], pos[2]), q: new Quaternion(rot[0], rot[1], rot[2], rot[3]), s: [Math.abs(scl[0]), Math.abs(scl[1]), Math.abs(scl[2])] };
  }

  protected nodePose(node: GameObject): P3 {
    if (!node.transform) return { position: { x: 0, y: 0, z: 0 }, rotation: this.identity };
    const { p, q } = this.worldPose(node.entity);
    return { position: v3(p), rotation: plain(q) };
  }

  protected relativePose(parent: P3, child: P3): P3 {
    const inv = Quat.conjugate(quat(parent.rotation));
    const p = Quat.rotate(inv, new Vector3(child.position.x - parent.position.x, child.position.y - parent.position.y, child.position.z - parent.position.z));
    return { position: v3(p), rotation: plain(inv.multiply(quat(child.rotation))) };
  }

  protected writePose(t: Transform, pose: P3): void {
    t._setWorldPose3D(pose.position.x, pose.position.y, pose.position.z, quat(pose.rotation));
  }

  /** Normalized lerp, the short way round. */
  protected lerpRotation(a: Q, b: Q, t: number): Q {
    const s = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w < 0 ? -1 : 1;
    const x = a.x + (b.x * s - a.x) * t, y = a.y + (b.y * s - a.y) * t, z = a.z + (b.z * s - a.z) * t, w = a.w + (b.w * s - a.w) * t;
    const len = Math.hypot(x, y, z, w) || 1;
    return { x: x / len, y: y / len, z: z / len, w: w / len };
  }

  protected poseDiffers(a: P3, b: P3): boolean {
    const pa = a.position, pb = b.position, ra = a.rotation, rb = b.rotation;
    return [pa.x - pb.x, pa.y - pb.y, pa.z - pb.z, ra.x - rb.x, ra.y - rb.y, ra.z - rb.z, ra.w - rb.w].some((d) => Math.abs(d) > 1e-5);
  }

  protected bodySettings(rb: RigidBody) {
    const fp = rb.constraints?.freezePosition, fr = rb.constraints?.freezeRotation, mass = bodyMass(rb.mass);
    return {
      type: rb.bodyType,
      mass,
      inertia: bodyInertia(rb.mass),
      gravityScale: rb.useGravity ? rb.gravityScale : 0,
      linearDamping: rb.drag,
      angularDamping: rb.angularDrag,
      lockTranslation: [!!fp?.x, !!fp?.y, !!fp?.z],
      lockRotation: [!!fr?.x, !!fr?.y, !!fr?.z],
      ccd: rb.collisionDetection === "continuous",
    };
  }


  // --- colliders -----------------------------------------------------------------------------------

  /** Each collider's world scale and the transform version it was read at, so it's read only when the node moved. */
  private readonly scales = new WeakMap<Collider, WorldScale>();

  private worldScale(c: Collider): readonly number[] {
    return this.scaleOf(c).scale;
  }

  /** The collider's world scale, and how its signature writes it: written again only when the scale itself changed, not each step a body moves. */
  private scaleOf(c: Collider): WorldScale {
    if (!c.node.transform) return UNSCALED;
    const e = c.node.entity;
    const version = this.world.tVersion[e];
    const cached = this.scales.get(c);
    if (cached && cached.version === version) return cached;
    const scale = this.worldPose(e).s;
    if (cached && scale.every((v, i) => v === cached.scale[i])) {
      cached.version = version;
      return cached;
    }
    const made = { version, scale, text: scaleText(scale) };
    this.scales.set(c, made);
    return made;
  }

  /** The meshes a mesh collider takes its shape from: its own mesh, else its node's MeshRenderer's. Null while loading. */
  private colliderMeshes(c: Collider, mesh: string): readonly ModelMesh[] | null {
    const ref = mesh || c.node.getBehavior(MeshRenderer)?.mesh || "";
    if (!ref) {
      this.warnOnce(`nomesh:${c.node.entity}`, `${c.node.name}: MeshCollider has no mesh and no MeshRenderer to take one from.`);
      return [];
    }
    return meshesIfLoaded(ref);
  }

  protected colliderSource(c: Collider, active: boolean) {
    const { scale: ws, text } = this.scaleOf(c);
    const fields = c._shapeFields();
    const signature = [shapeSignature(fields), c.isTrigger, c.layer, c.material?.friction, c.material?.bounciness, text, c.center.x, c.center.y, c.center.z].join("|");
    if (fields.kind === "heightfield") {
      const src = findHeightfieldSource3D(c.node);
      const field = src?.heightfield() ?? null;
      if (active && !field) {
        if (!src) this.warnOnce(`noheights:${c.node.entity}`, `${c.node.name}: TerrainCollider has no Terrain (or other heightfield source) on its node.`);
        return null; // loading, or nothing to build from
      }
      return { signature: `${signature}|${src?.heightfieldSignature() ?? ""}`, scale: ws, source: field ? [field] : null };
    }
    const meshes = fields.kind === "mesh" && active ? this.colliderMeshes(c, fields.mesh) : null;
    if (fields.kind === "mesh" && active && meshes === null) return null; // its model is loading
    return { signature, scale: ws, source: meshes };
  }

  protected colliderShape(c: Collider, ws: readonly number[], body: RigidBody | null, source: readonly unknown[] | null | undefined): ShapeDesc3D {
    const fields = c._shapeFields();
    if (fields.kind === "mesh") return this.meshShape(c, fields, (source ?? []) as readonly ModelMesh[], ws, body);
    if (fields.kind === "heightfield") return heightfieldShape((source?.[0] ?? null) as Heightfield3D | null, ws);
    const size = shapeSize3D(fields, ws);
    if (size.kind === "box") return { kind: "box", halfExtents: { x: size.halfExtents[0], y: size.halfExtents[1], z: size.halfExtents[2] } };
    return size.kind === "sphere" ? size : { kind: "capsule", radius: size.radius, halfHeight: size.halfHeight };
  }

  /** A mesh collider's shape: the meshes' triangles, scaled with the node, exact or wrapped in their convex hull. */
  private meshShape(c: Collider, { convex }: Extract<ShapeFields3D, { kind: "mesh" }>, meshes: readonly ModelMesh[], ws: readonly number[], body: RigidBody | null): ShapeDesc3D {
    const verts: number[] = [], tris: number[] = [];
    for (const m of meshes) {
      const { vertices, indices } = meshTriangles(m);
      const base = verts.length / 3;
      for (let i = 0; i < vertices.length; i += 3) verts.push(vertices[i] * ws[0], vertices[i + 1] * ws[1], vertices[i + 2] * ws[2]);
      for (const i of indices) tris.push(base + i);
    }
    if (verts.length < 9) {
      this.warnOnce(`empty:${c.node.entity}`, `${c.node.name}: MeshCollider's mesh has no triangles.`);
      return { kind: "sphere", radius: 1e-4 };
    }
    if (!convex && body && body.bodyType === "dynamic") {
      this.warnOnce(`concave:${c.node.entity}`, `${c.node.name}: a MeshCollider on a dynamic RigidBody should be convex; exact meshes only collide with other shapes.`);
    }
    if (!convex && !this.capabilities.meshColliders) this.warnOnce("meshes", "this physics backend has no triangle-mesh colliders; MeshColliders use their convex hull.");
    return { kind: "mesh", vertices: new Float32Array(verts), indices: new Uint32Array(tris), convex: convex || !this.capabilities.meshColliders, label: `${c.node.name}: MeshCollider` };
  }

  /** World pose of the collider's shape: the node's pose plus its turned, scaled `center` (and a capsule's axis, or a heightfield's middle). */
  protected colliderWorldPose(c: Collider, scale?: readonly number[]): P3 {
    if (!c.node.transform) return { position: { x: c.center.x, y: c.center.y, z: c.center.z }, rotation: this.identity };
    const ws = scale ?? this.worldScale(c);
    const { p, q } = this.worldPose(c.node.entity);
    const fields = c._shapeFields();
    // A heightfield's corner is at the node's origin; the backend's is centred on the collider's.
    const field = fields.kind === "heightfield" ? (findHeightfieldSource3D(c.node)?.heightfield() ?? null) : null;
    const hx = field ? field.sizeX / 2 : 0, hz = field ? field.sizeZ / 2 : 0;
    const center = new Vector3(...scaledCenter([c.center.x + hx, c.center.y, c.center.z + hz], ws));
    // An upright capsule (a character controller's) stays upright, whichever way its node turns.
    if (fields.kind === "capsule" && fields.upright) return { position: v3(p.add(center)), rotation: this.identity };
    const offset = Quat.rotate(q, center);
    const turn = fields.kind === "capsule" && fields.axis !== 1 ? CAPSULE_TURN[fields.axis] : null;
    return { position: v3(p.add(offset)), rotation: plain(turn ? q.clone().multiply(turn) : q) };
  }

  // --- joints --------------------------------------------------------------------------------------

  protected jointAnchorSignature(j: Joint): unknown[] {
    const a = j.anchor, ca = j.connectedAnchor;
    return [a.x, a.y, a.z, j.autoConfigureConnectedAnchor, ca.x, ca.y, ca.z];
  }

  protected jointDesc(j: Joint, pose1: P3, pose2: P3) {
    const p1 = new Vector3(pose1.position.x, pose1.position.y, pose1.position.z), q1 = quat(pose1.rotation);
    const p2 = new Vector3(pose2.position.x, pose2.position.y, pose2.position.z), q2 = quat(pose2.rotation);
    const fields = j._jointFields();
    const anchors = j._worldAnchors();
    const pw = new Vector3(...anchors.anchor), pw2 = anchors.connected ? new Vector3(...anchors.connected) : pw.clone();
    const inv1 = Quat.conjugate(q1), inv2 = Quat.conjugate(q2);
    const a1 = Quat.rotate(inv1, pw.clone().sub(p1)), a2 = Quat.rotate(inv2, pw2.clone().sub(p2));
    // The joint's frame in world space: its x axis along the hinge or slider axis. Each body holds it in its own frame.
    const nodeQ = j.node.transform ? this.worldPose(j.node.entity).q : new Quaternion();
    const ax = "axis" in fields ? fields.axis : [1, 0, 0];
    const len = Math.hypot(ax[0], ax[1], ax[2]) || 1;
    const frame = fromXTo(Quat.rotate(nodeQ, new Vector3(ax[0] / len, ax[1] / len, ax[2] / len)));
    const f1 = plain(Quat.conjugate(q1).multiply(frame)), f2 = plain(Quat.conjugate(q2).multiply(frame));
    const dist = pw2.clone().sub(pw).length;
    const base = { anchor1: v3(a2), anchor2: v3(a1), frame1: f2, frame2: f1 };
    let desc: Omit<JointDesc<Dim3>, "body1" | "body2" | "contacts">;
    switch (fields.kind) {
      case "fixed":
        desc = { kind: "fixed", ...base };
        break;
      case "hinge":
        desc = { kind: "revolute", ...base };
        break;
      case "slider":
        desc = { kind: "prismatic", ...base };
        break;
      case "ball":
        desc = { kind: "spherical", ...base };
        break;
      case "rope":
        desc = { kind: "rope", anchor1: v3(a2), anchor2: v3(a1), length: fields.length ?? dist };
        break;
      case "spring":
        desc = { kind: "spring", anchor1: v3(a2), anchor2: v3(a1), length: fields.length ?? dist, stiffness: fields.stiffness, damping: fields.damping };
        break;
    }
    if ((fields.kind === "hinge" || fields.kind === "slider") && fields.limits) {
      const k = fields.kind === "hinge" ? DEG2RAD : 1, l = fields.limits;
      desc = { ...desc, limits: [Math.min(l.min, l.max) * k, Math.max(l.min, l.max) * k] };
    }
    return { desc, local1: v3(a1), local2: v3(a2), restAngle: 0 };
  }

  protected jointSettings(j: Joint): JointSettings | null {
    if (j instanceof BallJoint) {
      const f = j._jointFields();
      if (f.kind !== "ball") return null;
      const l = f.limits, d = f.drive;
      return {
        limits: null,
        motor: null,
        spring: null,
        cone: l ? { twist: [l.twist.min * DEG2RAD, l.twist.max * DEG2RAD], swing: [l.swing.y * DEG2RAD, l.swing.z * DEG2RAD] } : null,
        drive: d ? { rotation: unitQuat(d.targetRotation), stiffness: Math.max(d.stiffness, 0), damping: Math.max(d.damping, 0), maxForce: Math.max(d.maxForce, 0) } : null,
      };
    }
    if (!(j instanceof AxisJoint)) return null;
    const k = j.jointKind === "hinge" ? DEG2RAD : 1;
    return {
      limits: j.useLimits ? [Math.min(j.limits.min, j.limits.max) * k, Math.max(j.limits.min, j.limits.max) * k] : null,
      motor: j.useMotor ? { targetVelocity: (j.motor?.targetVelocity ?? 0) * k, maxForce: Math.max(j.motor?.force ?? 0, 0) } : null,
      spring: !j.useMotor && j.useSpring ? { target: (j.spring?.targetPosition ?? 0) * k, stiffness: j.spring?.spring ?? 0, damping: j.spring?.damper ?? 0 } : null,
    };
  }

  // --- character controllers -----------------------------------------------------------------------

  protected characterRadius(cc: CharacterController): number {
    return capsuleSize(cc.radius, cc.height, 1, this.worldScale(cc)).radius;
  }

  protected moveNode(cc: CharacterController, start: Vec3, m: Vec3): void {
    const offset = scaledCenter([cc.center.x, cc.center.y, cc.center.z], this.worldScale(cc));
    cc.node.transform!.worldPosition = [start.x + m.x - offset[0], start.y + m.y - offset[1], start.z + m.z - offset[2]];
  }

  protected carried(from: P3, to: P3, p: Vec3): Vec3 {
    // The point turns and moves with the body: t1 + r1 · r0⁻¹ · (p − t0).
    const turn = quat(to.rotation).multiply(Quat.conjugate(quat(from.rotation)));
    const moved = Quat.rotate(turn, new Vector3(p.x - from.position.x, p.y - from.position.y, p.z - from.position.z)).add(new Vector3(to.position.x, to.position.y, to.position.z));
    return { x: moved.x - p.x, y: moved.y - p.y, z: moved.z - p.z };
  }

  protected controllerHit(cc: CharacterController, other: Collider, point: Vec3, normal: Vec3, dir: number[], moveLength: number): ControllerColliderHit {
    return { controller: cc, collider: other, gameObject: other.owner, rigidbody: other._state?.body ?? null, point: new Vector3(point.x, point.y, point.z), normal: new Vector3(normal.x, normal.y, normal.z), moveDirection: new Vector3(dir[0], dir[1], dir[2]), moveLength };
  }

  protected movement(v: Vec3): Vector3 {
    return new Vector3(v.x, v.y, v.z);
  }
}
