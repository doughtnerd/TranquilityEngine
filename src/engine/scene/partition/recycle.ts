/**
 * Opt-in recycling of prefab instances (ADR 0786 §1.5 "Actors do allocate", wave 4, T35), after Assassin's Creed
 * Unity's NPC pool (Cournoyer and Fortier, GDC 2015) and Unity's `ObjectPool`: when a cell deactivates, an actor group
 * that is one prefab instance whose root's `Streaming.recycle` is on isn't destroyed. Its root is made inactive
 * (`onDisable` runs) and parked, by its instance key (the prefab and its overrides, less the root's pose). When a cell
 * later activates a group with the same key, a parked instance is taken back instead of instantiating the prefab: it
 * gets the group's node id and pose, its fields are reset, and it is made active again (`onEnable` runs; `awake` and
 * `start` don't run again).
 *
 * **How fields reset** (0786's open question "Actor recycling"): when an opted-in instance is first made, the recycler
 * records every node's own active flag and local pose under its root, and every behaviour's enabled flag and declared
 * (`@field`) values; taking an instance back writes them back. State a behaviour keeps outside its declared fields is
 * its own to reset, in `onEnable` (as with Unity's pools). Data components keep their values. Plain-object fields are
 * copied (`structuredClone`) on reuse; every other field is written in place, so a reuse makes no nodes, no components
 * and, for number, string, boolean, vector, quaternion, colour, node and list fields, no objects.
 *
 * Each key's pool holds at most `perPrefab` instances (default 16): a park past it is refused and the caller destroys
 * the instance as before. Renderer-free. Internal: not public API (the opt-in is the public `Streaming.recycle`).
 */
import type { Component } from "../../core/Component";
import { GameObject } from "../../core/GameObject";
import { getFields, type ComponentClass, type FieldInfo } from "../../core/registry";
import type { NodeEntry } from "../SceneLoader";
import { Streaming } from "./components";

/** Instances parked a key, by default. */
export const RECYCLE_PER_PREFAB = 16;

/** What the recycler did, counted since it was made. */
export interface RecycleStats {
  /** Opted-in instances made by instantiating their prefab. */
  made: number;
  /** Instances parked when their cell deactivated. */
  parked: number;
  /** Instances taken back for a cell instead of instantiating. */
  reused: number;
  /** Parks refused because their key's pool was full (the instance was destroyed). */
  refused: number;
  /** Instances parked now. */
  pooled: number;
}

/** One behaviour's recorded state: its enabled flag and its declared fields' values. */
interface BehaviourState {
  readonly component: Component;
  readonly enabled: boolean;
  readonly fields: readonly FieldInfo[];
  readonly values: unknown[];
}

/** One instance's recorded state, from when it was first made. */
interface InstanceState {
  readonly key: string;
  readonly root: GameObject;
  /** Every node under the root (the root first) and, per node, its own active flag and local pose (10 numbers). */
  readonly nodes: readonly GameObject[];
  readonly poses: Float64Array;
  readonly active: Uint8Array;
  readonly behaviours: readonly BehaviourState[];
}

/** A group entry's instance key and root pose, worked out once per entry object. */
interface EntryInfo {
  readonly key: string | null;
  readonly position: ArrayLike<number> | null;
  readonly rotation: ArrayLike<number> | null;
  readonly scale: ArrayLike<number> | null;
  readonly name: string | undefined;
}

const POSE_FIELDS = new Set(["position", "rotation", "scale"]);

/** Parks and takes back opted-in prefab instances of a World's cells. */
export class InstanceRecycler {
  readonly stats: RecycleStats = { made: 0, parked: 0, reused: 0, refused: 0, pooled: 0 };
  private readonly pools = new Map<string, InstanceState[]>();
  /** Per live opted-in instance root (by entity), its recorded state. */
  private readonly states = new Map<number, InstanceState>();
  private readonly entries = new WeakMap<readonly NodeEntry[], EntryInfo>();

  constructor(private readonly perPrefab = RECYCLE_PER_PREFAB) {}

  /**
   * A parked instance for a group's entries (`nodes`), placed under `parent` with the group's id and pose, its fields
   * reset and made active; or null when the group isn't one prefab instance or nothing is parked for it.
   */
  take(nodes: readonly NodeEntry[], parent: GameObject): GameObject | null {
    const info = this.info(nodes);
    if (info.key === null) return null;
    const pool = this.pools.get(info.key);
    let state: InstanceState | undefined;
    while (pool && pool.length) {
      const s = pool.pop()!;
      this.stats.pooled--;
      if (s.root.isValid) {
        state = s;
        break;
      }
      this.states.delete(s.root.entity);
    }
    if (!state) return null;
    const root = state.root;
    if (root.parent?.entity !== parent.entity) root.setParent(parent, { keepWorldTransform: false });
    const world = root.world;
    world.ids[root.entity] = nodes[0]!.id;
    if (info.name !== undefined) root.name = info.name;
    restore(state);
    const t = root.transform;
    if (t) {
      if (info.position) t.position.set(info.position[0]!, info.position[1]!, info.position[2]!);
      if (info.rotation) t.rotation.set(info.rotation[0]!, info.rotation[1]!, info.rotation[2]!, info.rotation[3]!);
      if (info.scale) t.scale.set(info.scale[0]!, info.scale[1]!, info.scale[2]!);
    }
    root.setActive(true);
    this.stats.reused++;
    return root;
  }

  /**
   * Note roots a cell's group instantiated: an opted-in instance (one prefab instance whose root has `Streaming.recycle`
   * on) has its state recorded, so it can be parked later.
   */
  made(nodes: readonly NodeEntry[], roots: readonly GameObject[]): void {
    const info = this.info(nodes);
    if (info.key === null || roots.length !== 1) return;
    const root = roots[0]!;
    if (root.getBehavior(Streaming)?.recycle !== true) return;
    this.states.set(root.entity, record(info.key, root));
    this.stats.made++;
  }

  /** Park `root` (made inactive, `onDisable` runs): true when it was taken, false when the caller should destroy it. */
  park(root: GameObject): boolean {
    if (!root.isValid) return false;
    const state = this.states.get(root.entity);
    if (!state || state.root !== root) return false;
    let pool = this.pools.get(state.key);
    if (!pool) this.pools.set(state.key, (pool = []));
    if (pool.length >= this.perPrefab) {
      this.states.delete(root.entity);
      this.stats.refused++;
      return false;
    }
    root.setActive(false);
    pool.push(state);
    this.stats.parked++;
    this.stats.pooled++;
    return true;
  }

  /** Destroy every parked instance and forget them (the partition stopped). */
  clear(): void {
    for (const pool of this.pools.values()) for (const s of pool) if (s.root.isValid) GameObject.destroy(s.root);
    this.pools.clear();
    this.states.clear();
    this.stats.pooled = 0;
  }

  /** A group's instance key (null: not one prefab instance) and its root's name and pose, once per entries list. */
  private info(nodes: readonly NodeEntry[]): EntryInfo {
    let info = this.entries.get(nodes);
    if (info) return info;
    const entry = nodes.length === 1 ? nodes[0]! : null;
    if (!entry || !entry.prefab) info = { key: null, position: null, rotation: null, scale: null, name: undefined };
    else {
      const pose: Record<string, ArrayLike<number> | null> = { position: null, rotation: null, scale: null };
      let name: string | undefined = entry.name;
      const rest: unknown[] = [];
      for (const o of entry.overrides ?? []) {
        const atRoot = !o.target || o.target.length === 0;
        if (atRoot && o.component === "engine.Transform" && o.field && POSE_FIELDS.has(o.field) && Array.isArray(o.value)) pose[o.field] = o.value as number[];
        else if (atRoot && o.name !== undefined && Object.keys(o).every((k) => k === "name" || k === "target")) name = o.name;
        else rest.push(o);
      }
      // A rotation in Euler degrees (hand-written files) has three numbers: the recycler takes quaternions only.
      const rotation = pose.rotation && pose.rotation.length >= 4 ? pose.rotation : null;
      const key = pose.rotation && !rotation ? null : `${entry.prefab}\n${JSON.stringify(rest)}`;
      info = { key, position: pose.position, rotation, scale: pose.scale, name };
    }
    this.entries.set(nodes, info);
    return info;
  }
}

/** Record an instance's nodes, poses, active flags and behaviours' declared values. */
function record(key: string, root: GameObject): InstanceState {
  const nodes: GameObject[] = [];
  const walk = (n: GameObject): void => {
    nodes.push(n);
    for (const c of n.children) walk(c);
  };
  walk(root);
  const poses = new Float64Array(nodes.length * 10);
  const active = new Uint8Array(nodes.length);
  const behaviours: BehaviourState[] = [];
  nodes.forEach((n, i) => {
    active[i] = n.active ? 1 : 0;
    const t = n.transform;
    if (t) {
      const p = t.position, q = t.rotation, s = t.scale;
      poses.set([p.x, p.y, p.z, q.x, q.y, q.z, q.w, s.x, s.y, s.z], i * 10);
    }
    for (const c of n.world._componentsOf(n.entity)) {
      const fields = getFields(c.constructor as ComponentClass);
      const target = c as unknown as Record<string, unknown>;
      behaviours.push({ component: c, enabled: c.enabled, fields, values: fields.map((f) => copyOf(target[f.name])) });
    }
  });
  // The root (index 0) takes the group's pose and is made active by `take`.
  active[0] = 1;
  return { key, root, nodes, poses, active, behaviours };
}

/** Write an instance's recorded state back (the root's pose is the caller's). */
function restore(state: InstanceState): void {
  const { nodes, poses, active } = state;
  for (let i = 1; i < nodes.length; i++) {
    const n = nodes[i]!;
    if (!n.isValid) continue;
    const t = n.transform, o = i * 10;
    if (t) {
      t.position.set(poses[o]!, poses[o + 1]!, poses[o + 2]!);
      t.rotation.set(poses[o + 3]!, poses[o + 4]!, poses[o + 5]!, poses[o + 6]!);
      t.scale.set(poses[o + 7]!, poses[o + 8]!, poses[o + 9]!);
    }
    if (n.active !== (active[i] === 1)) n.setActive(active[i] === 1);
  }
  for (const b of state.behaviours) {
    const target = b.component as unknown as Record<string, unknown>;
    for (let f = 0; f < b.fields.length; f++) {
      const name = b.fields[f]!.name;
      target[name] = writeBack(target[name], b.values[f]);
    }
    if (b.component.enabled !== b.enabled) b.component.enabled = b.enabled;
  }
}

interface Copyable {
  clone(): unknown;
  copy?(other: unknown): unknown;
}
const isCopyable = (v: unknown): v is Copyable => typeof v === "object" && v !== null && typeof (v as Copyable).clone === "function";

/** A field's value as recorded: numbers, strings, nodes and the like as they are; vectors, colours, lists and plain objects copied. */
function copyOf(v: unknown): unknown {
  if (v === null || typeof v !== "object" || v instanceof GameObject) return v;
  if (Array.isArray(v)) return v.slice();
  if (isCopyable(v)) return v.clone();
  return structuredClone(v);
}

/** The value a field gets back: written into the current object where it can be (no allocation), else a copy. */
function writeBack(current: unknown, saved: unknown): unknown {
  if (saved === null || typeof saved !== "object" || saved instanceof GameObject) return saved;
  if (Array.isArray(saved)) {
    const out = Array.isArray(current) ? current : [];
    out.length = saved.length;
    for (let k = 0; k < saved.length; k++) out[k] = saved[k];
    return out;
  }
  if (isCopyable(saved)) {
    if (current && typeof current === "object" && current.constructor === saved.constructor) {
      const c = current as Copyable & Record<string, number>;
      if (typeof c.copy === "function") c.copy(saved);
      else for (const k of Object.keys(saved)) c[k] = (saved as unknown as Record<string, number>)[k]!;
      return current;
    }
    return saved.clone();
  }
  return structuredClone(saved);
}
