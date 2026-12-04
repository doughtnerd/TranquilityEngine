/**
 * The server's ghost registry (ADR 0033 §3, 0100, 0121; the rules are at the top of `server.ts`): which nodes of a
 * server World are ghosts, how clients find each one (its spawn), what it sends (its layout) and where it sits (its
 * structure). Once per sent tick `update` finds new ghosts and gone ones, relayouts and structure changes; `readStates`
 * reads every ghost's values for the tick. It knows nothing of connections: per-connection bookkeeping is
 * `peerRecords.ts`, relevancy `relevancy.ts`.
 */
import type { Component } from "../../core/Component";
import type { DataComponentDef } from "../../core/data";
import { getComponentClass } from "../../core/registry";
import type { World } from "../../core/World";
import type { GameObject } from "../../core/GameObject";
import { componentAt } from "../../core/componentNumbering";
import { _instantiatedPrefabOf } from "../../scene/SceneLoader";
import { Replicated } from "../Replicated";
import { layoutOf, readState, specOf, type GhostState, type Layout } from "./layout";
import { sceneOccurrence, sceneSourceOf } from "./scenes";
import {
  AFTER_UNSPECIFIED,
  PARENT_GHOST,
  PARENT_NODE,
  PARENT_ROOT,
  PARENT_SCENE,
  SPAWN_NESTED,
  SPAWN_PREFAB,
  SPAWN_SCENE,
  sameOrderAndEnabled,
  sameParent,
  type ComponentRef,
  type ParentRef,
  type SpawnInfo,
  type Structure,
} from "./wire";

/** @internal One ghost as the server keeps it. */
export interface ServerGhost {
  readonly id: number;
  readonly rep: Replicated;
  readonly node: GameObject;
  /** What it sends; replaced when its components change (ADR 0121). */
  layout: Layout;
  /** Bumped when `layout` changes (0 at first sight). */
  layoutVersion: number;
  /** Its node's components and data components when `layout` was worked out (to notice changes). */
  components: readonly Component[];
  dataDefs: readonly DataComponentDef[];
  replicateTransform: boolean;
  /** Its sibling order (`after`) at first sight: a scene or nested ghost sends none until it differs. */
  readonly afterSeen: number;
  readonly spawn: SpawnInfo;
  /** What kind of ghost it is, for bandwidth per ghost type (tools): its prefab path, or for a scene ghost its scene and node path. */
  readonly type: string;
  /** This tick's values (read once per sent tick, shared by every connection). */
  state: GhostState;
  /** Its active flag and parent as last sent (ADR 0100). */
  structure: Structure;
  /** The parent node `structure` was worked out from. */
  parentNode: GameObject | null;
  /** Warned that clients can't find a parent it was moved under. */
  warnedParent: boolean;
}

type GhostIdOf = (node: GameObject) => number;

/** @internal A server World's ghosts. */
export class GhostRegistry {
  private readonly byRep = new Map<Replicated, ServerGhost>();
  private readonly byId = new Map<number, ServerGhost>();
  private nextId = 1;
  /** Replicated components that can't be spawned on clients (warned once). */
  private readonly unspawnable = new WeakSet<Replicated>();

  constructor(private readonly world: World) {}

  /** Every ghost, in the order it was first seen (ascending ids). */
  values(): IterableIterator<ServerGhost> {
    return this.byRep.values();
  }

  get(id: number): ServerGhost | undefined {
    return this.byId.get(id);
  }

  /** The ghost of a node's `Replicated` component, if it's one. */
  ofNode(node: GameObject): ServerGhost | undefined {
    const rep = node.getBehavior(Replicated);
    return rep ? this.byRep.get(rep) : undefined;
  }

  /** Read every ghost's values for this sent tick. */
  readStates(): void {
    const ghostIdOf = (node: GameObject) => this.ofNode(node)?.id ?? 0;
    for (const g of this.byRep.values()) g.state = readState(g.layout, g.node, g.rep, ghostIdOf);
  }

  /** Find new ghosts and gone ones, relayouts and structure changes (ADR 0100, 0121). Returns the ids that despawned. */
  update(tick: number): number[] {
    const world = this.world;
    const despawned: number[] = [];
    for (const [rep, g] of this.byRep) {
      if (rep._destroyed || !g.node.isValid) {
        this.byRep.delete(rep);
        this.byId.delete(g.id);
        despawned.push(g.id);
      }
    }
    const fresh: Replicated[] = [];
    for (const rep of world._componentsOfType(Replicated)) {
      if (rep._destroyed || this.byRep.has(rep) || this.unspawnable.has(rep) || !rep.node.isValid) continue;
      if (world.inEditMode(rep.node.entity)) continue;
      fresh.push(rep);
    }
    this.updateLayouts();
    // Ids first, so spawns can name their parent or root ghost whatever order they were found in; then the spawns,
    // dropping the ones clients can't find (and the nested ones of those) until none drops, so no spawn, parent or
    // sibling order names an id that never comes.
    const ids = new Map<Replicated, number>();
    for (const rep of fresh) ids.set(rep, this.nextId++);
    const ghostOf: GhostIdOf = (node) => {
      const rep = node.getBehavior(Replicated);
      if (!rep) return 0;
      return this.byRep.get(rep)?.id ?? ids.get(rep) ?? 0;
    };
    const spawns = new Map<Replicated, SpawnInfo>();
    for (let dropped = true; dropped; ) {
      dropped = false;
      for (const rep of ids.keys()) {
        const spawn = spawnOf(world, rep.node, ghostOf);
        if (typeof spawn !== "string") {
          spawns.set(rep, spawn);
          continue;
        }
        ids.delete(rep);
        spawns.delete(rep);
        this.unspawnable.add(rep);
        dropped = true;
        console.warn(`[myco] World "${world.name}": ${rep.node} has a Replicated component but can't be replicated: ${spawn}`);
      }
    }
    const after = this.siblingOrder(ids.keys(), ghostOf);
    this.updateStructures(tick, ghostOf, after);
    for (const [rep, id] of ids) {
      const node = rep.node;
      const spawn = spawns.get(rep)!;
      rep._ghostId = id;
      const layout = layoutOf(specOf(world, node, rep));
      const parent = node.parent;
      // A prefab ghost spawns under its parent; a scene or nested one is found where it is until it moves.
      const prefab = spawn.kind === SPAWN_PREFAB;
      const ref: ParentRef | null = prefab ? (parentRefOf(world, parent, ghostOf) ?? { kind: PARENT_SCENE }) : null;
      const afterSeen = after.get(id) ?? 0;
      const structure: Structure = { version: 0, tick, active: node.active, parent: ref, after: prefab ? afterSeen : AFTER_UNSPECIFIED, disabled: disabledOf(node, layout) };
      const ghost: ServerGhost = {
        id, rep, node, layout, layoutVersion: 0, components: [...world._componentsOf(node.entity)], dataDefs: world._dataComponentsOf(node.entity), replicateTransform: rep.replicateTransform,
        afterSeen, spawn, type: typeOf(node, spawn), state: [], structure, parentNode: parent, warnedParent: false,
      };
      this.byRep.set(rep, ghost);
      this.byId.set(id, ghost);
    }
    return despawned;
  }

  /**
   * Work out a ghost's layout again when its components, data components or `replicateTransform`
   * changed (ADR 0121); a different layout bumps its `layoutVersion`.
   */
  private updateLayouts(): void {
    const world = this.world;
    for (const g of this.byRep.values()) {
      const e = g.node.entity;
      const components = world._componentsOf(e);
      const dataDefs = world._dataComponentsOf(e);
      if (g.replicateTransform === g.rep.replicateTransform && sameList(components, g.components) && sameList(dataDefs, g.dataDefs)) continue;
      g.components = [...components];
      g.dataDefs = dataDefs;
      g.replicateTransform = g.rep.replicateTransform;
      const layout = layoutOf(specOf(world, g.node, g.rep));
      if (layout.key === g.layout.key) continue;
      g.layout = layout;
      g.layoutVersion++;
    }
  }

  /**
   * Each ghost's order among its sibling ghosts (ADR 0121): the id of the nearest ghost before it
   * under the same parent, or 0. Walks each ghost parent's children once.
   */
  private siblingOrder(fresh: Iterable<Replicated>, ghostOf: GhostIdOf): Map<number, number> {
    const parents = new Set<GameObject>();
    for (const g of this.byRep.values()) if (g.node.parent) parents.add(g.node.parent);
    for (const rep of fresh) if (rep.node.parent) parents.add(rep.node.parent);
    const after = new Map<number, number>();
    for (const parent of parents) {
      let previous = 0;
      for (const child of parent.children) {
        const id = ghostOf(child);
        if (!id) continue;
        after.set(id, previous);
        previous = id;
      }
    }
    return after;
  }

  /**
   * Bump the structure of every ghost whose node was activated, deactivated, reparented or
   * reordered, or whose replicated behaviors were enabled or disabled, since the last sent tick.
   */
  private updateStructures(tick: number, ghostOf: GhostIdOf, afterOf: ReadonlyMap<number, number>): void {
    for (const g of this.byRep.values()) {
      const node = g.node;
      const parent = node.parent;
      const active = node.active;
      const old = g.structure;
      const seen = afterOf.get(g.id) ?? 0;
      // A scene or nested ghost's order stays unspecified until it moves or differs from where it was found.
      const after = old.after === AFTER_UNSPECIFIED && seen === g.afterSeen && parent === g.parentNode ? AFTER_UNSPECIFIED : seen;
      const disabled = disabledOf(node, g.layout);
      const sameRest = sameOrderAndEnabled(old, { after, disabled });
      if (parent === g.parentNode && active === old.active && sameRest) continue;
      let ref = old.parent;
      if (parent !== g.parentNode) {
        g.parentNode = parent;
        const found = parentRefOf(this.world, parent, ghostOf);
        if (!found && !g.warnedParent) {
          g.warnedParent = true;
          console.warn(`[myco] World "${this.world.name}": ${node} (a ghost) was moved under ${parent}, which clients can't find (it isn't the World root, a ghost or inside one, or a scene-placed node); clients put it under their active scene.`);
        }
        ref = found ?? { kind: PARENT_SCENE };
      }
      if (sameParent(ref, old.parent) && active === old.active && sameRest) continue;
      g.structure = { version: old.version + 1, tick, active, parent: ref, after, disabled };
    }
  }
}

/** A ghost's type (see `ServerGhost.type`); a nested ghost is named after its instance's prefab and its id path in it. */
function typeOf(node: GameObject, s: SpawnInfo): string {
  if (s.kind === SPAWN_PREFAB) return s.path;
  if (s.kind === SPAWN_SCENE) return `${s.source}#${s.ids.join("/")}`;
  let root: string | undefined;
  for (let n: GameObject | null = node; n && root === undefined; n = n.parent) root = _instantiatedPrefabOf(n);
  return `${root ?? "?"} › ${s.ids.join("/")}`;
}

function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** The layout's behaviors (components with replicated fields) that are disabled on `node` (ADR 0121). */
function disabledOf(node: GameObject, layout: Layout): ComponentRef[] {
  const out: ComponentRef[] = [];
  for (const b of layout.spec.behaviors) {
    const type = getComponentClass(b.id);
    const c = type ? componentAt(node, type as abstract new () => Component, b.index) : undefined;
    if (c && !c.enabled) out.push({ id: b.id, index: b.index });
  }
  return out;
}

/**
 * How clients find `node` (see the top of `server.ts`), or why they can't. `ghostOf` gives the
 * ghost id of a node's `Replicated` component (0: none).
 */
function spawnOf(world: World, node: GameObject, ghostOf: GhostIdOf): SpawnInfo | string {
  // The nearest runtime prefab instance root, this node or an ancestor.
  const ids: string[] = [];
  for (let n: GameObject | null = node; n && n !== world.root; n = n.parent) {
    const path = _instantiatedPrefabOf(n);
    if (path !== undefined) {
      if (n === node) return { kind: SPAWN_PREFAB, path }; // its parent goes in its structure

      const owner = ghostOf(n);
      if (!owner) return `it's inside an instance of "${path}" whose root isn't replicated (give the root a Replicated component too).`;
      if (ids.includes("")) return `a node between it and its prefab instance's root has no id.`;
      return { kind: SPAWN_NESTED, owner, ids: ids.reverse() };
    }
    if (n.parent === world.root && n.isSceneNode) {
      const source = sceneSourceOf(n);
      if (!source) return "its scene node doesn't say which file it came from.";
      if (ids.length === 0) return "it's a scene node itself; put Replicated on a node inside the scene.";
      if (ids.includes("")) return "it, or a node above it in the scene, has no scene id (was it made at runtime?).";
      return { kind: SPAWN_SCENE, source, occurrence: sceneOccurrence(world, n, source), ids: ids.reverse() };
    }
    ids.push(world.ids[n.entity]);
  }
  return "it isn't from a prefab instantiated with GameObject.instantiate or from a scene, so clients can't make or find it.";
}

/**
 * Where clients find `parent` (ADR 0100), or null if they can't: the World root, a ghost's node
 * or a node with ids below one (a weapon under a player's "Hand"), or a scene-placed node (a
 * "Projectiles" container), so local transforms mean the same there.
 */
function parentRefOf(world: World, parent: GameObject | null, ghostOf: GhostIdOf): ParentRef | null {
  if (!parent || parent === world.root) return { kind: PARENT_ROOT };
  const ids: string[] = [];
  for (let n: GameObject | null = parent; n && n !== world.root; n = n.parent) {
    const id = ghostOf(n);
    if (id) {
      if (!ids.includes("")) return { kind: PARENT_GHOST, id, ids: ids.reverse() };
      break;
    }
    ids.push(world.ids[n.entity]);
  }
  const path = scenePathOf(world, parent);
  return path ? { kind: PARENT_NODE, ...path } : null;
}

/** Where a node sits in a loaded scene (its scene's source and occurrence, and node ids below it), or null if it isn't in one. */
function scenePathOf(world: World, node: GameObject): { source: string; occurrence: number; ids: string[] } | null {
  const ids: string[] = [];
  for (let n: GameObject | null = node; n && n !== world.root; n = n.parent) {
    if (n.parent === world.root && n.isSceneNode) {
      const source = sceneSourceOf(n);
      if (!source || ids.includes("")) return null;
      return { source, occurrence: sceneOccurrence(world, n, source), ids: ids.reverse() };
    }
    ids.push(world.ids[n.entity]);
  }
  return null;
}
