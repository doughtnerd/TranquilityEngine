// Physical animation (ADR 0370 "anim-physics", 0375; T44): the source a ragdoll plugin connects to through
// `PHYSICAL_ANIMATION` (`../ragdoll.ts`), over the core's physics rows (`physics_attach`, `physics_drive`,
// `physics_read`, `physics_capture`; wire family `physics`).
//
// - **Rows.** The page's core sizes its physics rows once, the first time any World attaches a ragdoll
//   (`physics_configure(PHYSICS_ROWS)`); each attached Animator instance holds one row. Attaching makes (or shares) a
//   ragdoll asset for the description, keyed by the skeleton and the description's bytes. When the Animator's
//   instance is replaced (a graph reload, a Skeleton change), the next call re-attaches the new one.
// - **Per fixed step:** `animation.FixedEvaluate` writes every row's drive targets (`physics_drive`,
//   `../stages/apply/physical.ts`); the ragdoll plugin reads them (`drives`), steps physics, and hands the bodies back
//   (`setPhysicalPose`), which writes the input row and copies it into the graph's physical-pose nodes at once
//   (`physics_read`), so the next evaluation (fixed or frame) shows the simulated pose.
// - **Get-up:** `control` names the get-up states (the Base machine's), `drives().getup` reports the one the facing
//   picks, `captureSnapshot` freezes the physical pose into a pose-snapshot node by node id.
import { fnv1aHex } from "../../../../engine/core/hash";
import type { Animator } from "../components/Animator";
import type { AnimationCore } from "../core/AnimationCore";
import type { AnimationWorldCore } from "../core/AnimationWorldCore";
import { getRecord, putRecord, type RecordFields } from "../core/records";
import { Quaternion, Vector3 } from "../../../../engine/core/math";
import { STATUS_OK } from "../wasm/wire/core";
import {
  BODY_IN,
  BODY_SIMULATED,
  DRIVE_BODY,
  DRIVE_OUT,
  DRIVE_ROOT,
  DRIVE_VELOCITY,
  FACING_DOWN,
  FACING_UP,
  NONE,
  ROW_CONTROL,
  ROW_DRIVES,
  ROW_FACING,
  ROW_OUT,
} from "../wasm/wire/physics";
import type {
  PhysicalAnimationClient,
  PhysicalAnimationSource,
  RagdollBodyPose,
  RagdollControl,
  RagdollDescription,
  RagdollDrives,
  RagdollDriveTarget,
  RagdollRig,
} from "../ragdoll";
import { animatorRuntime } from "./instances";
import { loadSkeletonBytes } from "./clipSources";
import { graphMeta } from "./graph/runtime";
import { decodeRagdollDescription, encodeRagdollDescription } from "./physical/description";
import { onceWarner } from "../../../../engine/core/onceWarnings";

/** Physics rows the page's core keeps (ragdolls attached at once over every World). */
const PHYSICS_ROWS = 64;

/** Where a core's physics rows are (`physicsViews`). */
type PhysicsLayout = ReturnType<AnimationCore["physicsViews"]>;

/**
 * Cores whose rows are sized, with where the rows are: read once, after `physics_configure` (the rows are made once
 * per core and don't move), so the per-step calls don't ask the core for a fresh object each time.
 */
const configured = new WeakMap<AnimationCore, PhysicsLayout>();

/** A writable `RagdollControl` (the one an attached row keeps). */
type Controls = { -readonly [K in keyof RagdollControl]: RagdollControl[K] };

/** A writable `RagdollDriveTarget` (the reused ones `drives` answers with). */
type DriveTarget = { -readonly [K in keyof RagdollDriveTarget]: RagdollDriveTarget[K] };

/** An attached Animator's row. */
interface Attached {
  readonly ns: AnimationWorldCore;
  instance: number;
  row: number;
  /** The ragdoll asset (a reference this World holds). */
  readonly ragdoll: number;
  readonly bones: number;
  readonly control: Controls;
  /** What `drives` answers with: one object per row, rewritten by each call (`PhysicalAnimationSource.drives`). */
  readonly drives: { bones: DriveTarget[]; facing: RagdollDrives["facing"]; getup: string | null };
  /** One angular velocity per bone, set on its drive target when the core gave one. */
  readonly velocities: Vector3[];
}

const attached = new Map<Animator, Attached>();
/** `attached`'s rows as a list (the fixed step walks it without an iterator). */
const attachedRows: Attached[] = [];

function addAttached(animator: Animator, a: Attached): void {
  attached.set(animator, a);
  attachedRows.push(a);
}

function removeAttached(animator: Animator): void {
  const a = attached.get(animator);
  if (!a) return;
  attached.delete(animator);
  const i = attachedRows.indexOf(a);
  if (i >= 0) attachedRows.splice(i, 1);
}

const warnOnce = onceWarner();

/** The Base machine's state `name` (the get-up states), or `NONE`. */
function baseState(animator: Animator, name: string | null | undefined): number {
  if (!name) return NONE;
  const meta = graphMeta(animator);
  const m = meta?.layerMachines.get("Base");
  const s = m === undefined ? -1 : (meta!.machines[m]?.states.indexOf(name) ?? -1);
  return s < 0 ? NONE : s;
}

function baseStateName(animator: Animator, index: number): string | null {
  if (index === NONE) return null;
  const meta = graphMeta(animator);
  const m = meta?.layerMachines.get("Base");
  return m === undefined ? null : (meta!.machines[m]?.states[index] ?? null);
}

/** Where a configured core keeps its physics rows (read once, when it was configured). */
function layoutOf(core: AnimationCore): PhysicsLayout {
  return configured.get(core) ?? core.physicsViews();
}

/** The `ROW_CONTROL` record's values (reused: written at once). */
const controlValues = { strength: 1, pin: 1, getupFromBack: 0, getupFromFront: 0 };

/** Writes `a`'s controls into its input row. */
function writeControl(a: Attached, animator: Animator): void {
  const core = a.ns.core;
  const v = layoutOf(core);
  const c = a.control;
  controlValues.strength = c.strength ?? 1;
  controlValues.pin = c.pin ?? 1;
  controlValues.getupFromBack = baseState(animator, c.getupFromBack);
  controlValues.getupFromFront = baseState(animator, c.getupFromFront);
  putRecord(core.views().data, v.input + a.row * v.inRowBytes, ROW_CONTROL, controlValues);
}

/**
 * `animator`'s row, re-attached when its instance changed since; null when it has none (detached, or its instance
 * went and the new one couldn't be attached).
 */
function current(animator: Animator): Attached | null {
  const a = attached.get(animator);
  if (!a) return null;
  const rt = animatorRuntime(animator);
  if (!a.ns.open || !rt || rt.ns !== a.ns) {
    removeAttached(animator);
    return null;
  }
  if (rt.instance === a.instance) return a;
  if (a.instance) a.ns.core.physicsDetach(a.instance);
  a.instance = rt.instance;
  if (!rt.instance) return null;
  const row = a.ns.core.physicsAttach(rt.instance, a.ragdoll);
  if (row === NONE) {
    a.instance = 0;
    return null;
  }
  a.row = row;
  writeControl(a, animator);
  return a;
}

const rowOut = {} as RecordFields<typeof ROW_OUT>;
const driveOut = {} as RecordFields<typeof DRIVE_OUT>;
/** The `BODY_IN` record's values for a body (reused: written at once), and for a missing one. */
const bodyValues = { flags: 0, posX: 0, posY: 0, posZ: 0, rotX: 0, rotY: 0, rotZ: 0, rotW: 1, multiplier: 1 };
const NO_BODY = Object.freeze({ rotW: 1, multiplier: 1 });

/** The rig `rig` answered for a Skeleton, kept while it is the same skeleton on the same node. */
const rigs = new WeakMap<object, RagdollRig>();

/** A row's reused `drives` answer: one drive target per bone, each with its own vectors. */
function drivesFor(bones: number): Pick<Attached, "drives" | "velocities"> {
  const targets: DriveTarget[] = [];
  const velocities: Vector3[] = [];
  for (let b = 0; b < bones; b++) {
    velocities.push(new Vector3());
    targets.push({ body: false, root: false, parentBody: -1, targetRotation: new Quaternion(), angularVelocity: null, stiffness: 0, damping: 0, maxForce: 0, pin: 0, animatedPosition: new Vector3(), animatedRotation: new Quaternion() });
  }
  return { drives: { bones: targets, facing: "unknown", getup: null }, velocities };
}

const source: PhysicalAnimationSource = {
  rig(animator: Animator): RagdollRig | null {
    const rt = animatorRuntime(animator);
    const s = rt?.instance ? rt.skeleton : null;
    if (!s?.info || !s.handle) return null;
    // The ragdoll asks every fixed step: the same skeleton on the same node answers the same object.
    const node = s.component.node, info = s.info;
    let rig = rigs.get(s);
    if (!rig || rig.node !== node || rig.names !== info.names || rig.parents !== info.parents || rig.restModel !== info.restModel) {
      rigs.set(s, (rig = { node, names: info.names, parents: info.parents, restModel: info.restModel }));
    }
    return rig;
  },

  async defaultDescription(animator: Animator): Promise<RagdollDescription | null> {
    const rt = animatorRuntime(animator);
    const s = rt?.skeleton;
    if (!rt?.ns || !s?.path) return null;
    const ns = rt.ns;
    const bytes = await loadSkeletonBytes(s.path);
    if (!bytes || !ns.open) return null;
    const out = ns.core.ragdollBuild(bytes, 0);
    if (!out.length) {
      warnOnce(`build:${s.path}`, `[myco] ${animator.node.name}: the animation core couldn't build a ragdoll for "${s.path}" (status ${ns.core.lastStatus()}).`);
      return null;
    }
    return decodeRagdollDescription(out);
  },

  attach(animator: Animator, ragdoll: RagdollDescription): boolean {
    const rt = animatorRuntime(animator);
    const ns = rt?.ns;
    const s = rt?.skeleton;
    if (!rt?.instance || !ns?.open || !s?.handle || !s.info) return false;
    if (ragdoll.bones.length !== s.info.bones) {
      warnOnce(`count:${animator.node.name}:${s.path}`, `[myco] ${animator.node.name}: a ragdoll needs one entry per bone of "${s.path}" (${s.info.bones}), not ${ragdoll.bones.length}.`);
      return false;
    }
    this.detach(animator);
    const core = ns.core;
    if (!configured.has(core)) {
      if (core.physicsConfigure(PHYSICS_ROWS) !== STATUS_OK) return false;
      configured.set(core, core.physicsViews());
    }
    const bytes = encodeRagdollDescription(ragdoll);
    const handle = ns.acquire(`ragdoll\u0000${s.path}\u0000${bytes.length}:${fnv1aHex(bytes)}`, "ragdoll", () => ({ kind: "ragdoll", skeleton: s.handle, bytes }));
    if (!handle) {
      warnOnce(`refused:${animator.node.name}:${fnv1aHex(bytes)}`, `[myco] ${animator.node.name}: the animation core refused its ragdoll (status ${core.lastStatus()}): every body bone needs finite limits in range, non-negative drives and a pin in [0, 1].`);
      return false;
    }
    const row = core.physicsAttach(rt.instance, handle);
    if (row === NONE) {
      warnOnce(`rows:${animator.node.name}`, `[myco] ${animator.node.name}: no physics row left for its ragdoll (${PHYSICS_ROWS} ragdolls can be attached at once; status ${core.lastStatus()}).`);
      ns.release(handle);
      return false;
    }
    const a: Attached = { ns, instance: rt.instance, row, ragdoll: handle, bones: ragdoll.bones.length, control: {}, ...drivesFor(ragdoll.bones.length) };
    addAttached(animator, a);
    writeControl(a, animator);
    return true;
  },

  detach(animator: Animator): void {
    const a = attached.get(animator);
    if (!a) return;
    removeAttached(animator);
    if (!a.ns.open) return;
    if (a.instance) a.ns.core.physicsDetach(a.instance);
    a.ns.release(a.ragdoll);
  },

  control(animator: Animator, control: RagdollControl): void {
    const a = current(animator);
    if (!a) return;
    // The ragdoll sets its controls every fixed step: merged into the row's own object (what the spread of the two did).
    const c = a.control;
    if ("strength" in control) c.strength = control.strength;
    if ("pin" in control) c.pin = control.pin;
    if ("getupFromBack" in control) c.getupFromBack = control.getupFromBack;
    if ("getupFromFront" in control) c.getupFromFront = control.getupFromFront;
    writeControl(a, animator);
  },

  drives(animator: Animator): RagdollDrives | null {
    const a = current(animator);
    if (!a) return null;
    const core = a.ns.core;
    const v = layoutOf(core);
    const data = core.views().data;
    const at = v.output + a.row * v.outRowBytes;
    getRecord(data, at, ROW_OUT, rowOut);
    if (rowOut.instance !== a.instance || !(rowOut.flags & ROW_DRIVES)) return null;
    // Every bone's target rewritten in the row's own objects (see `PhysicalAnimationSource.drives`).
    const out = a.drives, bones = out.bones;
    for (let b = 0; b < a.bones; b++) {
      getRecord(data, at + ROW_OUT.stride + b * DRIVE_OUT.stride, DRIVE_OUT, driveOut);
      const d = driveOut, t = bones[b]!;
      t.body = (d.flags & DRIVE_BODY) !== 0;
      t.root = (d.flags & DRIVE_ROOT) !== 0;
      t.parentBody = d.parentBody === NONE ? -1 : d.parentBody;
      t.targetRotation.set(d.targetX, d.targetY, d.targetZ, d.targetW);
      t.angularVelocity = d.flags & DRIVE_VELOCITY ? a.velocities[b]!.set(d.velX, d.velY, d.velZ) : null;
      t.stiffness = d.stiffness;
      t.damping = d.damping;
      t.maxForce = d.maxForce;
      t.pin = d.pin;
      t.animatedPosition.set(d.posX, d.posY, d.posZ);
      t.animatedRotation.set(d.rotX, d.rotY, d.rotZ, d.rotW);
    }
    out.facing = rowOut.flags & ROW_FACING ? (rowOut.facing === FACING_UP ? "up" : rowOut.facing === FACING_DOWN ? "down" : "unknown") : "unknown";
    out.getup = rowOut.flags & ROW_FACING ? baseStateName(animator, rowOut.getup) : null;
    return out;
  },

  setPhysicalPose(animator: Animator, bodies: readonly RagdollBodyPose[]): void {
    const a = current(animator);
    if (!a) return;
    const core = a.ns.core;
    const v = layoutOf(core);
    const data = core.views().data;
    const base = v.input + a.row * v.inRowBytes + ROW_CONTROL.stride;
    for (let b = 0; b < a.bones; b++) {
      const p = bodies[b];
      const at = base + b * BODY_IN.stride;
      if (!p) {
        putRecord(data, at, BODY_IN, NO_BODY);
        continue;
      }
      const values = bodyValues;
      values.flags = p.simulated ? BODY_SIMULATED : 0;
      values.posX = p.position.x;
      values.posY = p.position.y;
      values.posZ = p.position.z;
      values.rotX = p.rotation.x;
      values.rotY = p.rotation.y;
      values.rotZ = p.rotation.z;
      values.rotW = p.rotation.w;
      values.multiplier = p.multiplier ?? 1;
      putRecord(data, at, BODY_IN, values);
    }
    core.physicsRead(a.ns.id);
  },

  captureSnapshot(animator: Animator, physicalNode: string, snapshotNode: string): boolean {
    const a = current(animator);
    const nodes = graphMeta(animator)?.compiled.nodes;
    if (!a || !nodes) return false;
    const p = nodes.indexOf(physicalNode), s = nodes.indexOf(snapshotNode);
    if (p < 0 || s < 0) {
      warnOnce(`capture:${animator.node.name}:${physicalNode}:${snapshotNode}`, `[myco] ${animator.node.name}: its graph has no node "${p < 0 ? physicalNode : snapshotNode}" for the get-up snapshot.`);
      return false;
    }
    return a.ns.core.physicsCapture(a.instance, p, s) === STATUS_OK;
  },
};

/** @internal Writes this fixed step's drive targets for `ns`'s attached rows (`apply/physical.ts`). */
export function writeDrives(ns: AnimationWorldCore): void {
  if (!configured.has(ns.core)) return;
  for (let i = 0; i < attachedRows.length; i++) {
    if (attachedRows[i]!.ns === ns) {
      ns.core.physicsDrive(ns.id);
      return;
    }
  }
}

/** Connected clients by id. */
const clients = new Map<string, PhysicalAnimationClient>();

/** @internal True while a ragdoll plugin is connected (the fixed stage computes drives only then). */
export const hasPhysicalClients = (): boolean => clients.size > 0;

/** @internal `PHYSICAL_ANIMATION.register`: connect `client`; the undo disconnects it. A second client with a taken id throws. */
export function registerPhysicalClient(client: PhysicalAnimationClient): () => void {
  if (clients.has(client.id)) throw new Error(`Animation: a physical-animation client "${client.id}" is already connected.`);
  clients.set(client.id, client);
  try {
    client.connect(source);
  } catch (err) {
    clients.delete(client.id);
    throw err;
  }
  return () => {
    if (clients.get(client.id) !== client) return;
    clients.delete(client.id);
    client.disconnect();
    if (!clients.size) for (const animator of [...attached.keys()]) source.detach(animator);
  };
}
