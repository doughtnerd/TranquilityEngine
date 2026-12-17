/**
 * The partition build's classifier (ADR 0786 §1.1, §1.2, §1.8): sorts a scene's nodes into static content (flat rows,
 * never entities), actor groups (scene fragments instantiated as entities) and the persistent part (loaded with the
 * scene), assigns each static node and each actor group to a cell of the loose grid, collects the content layers, and
 * lists the problems the editor's panel shows. Pure and renderer-free: the editor build (`editor/partition/build.ts`)
 * hands it one plain record per node, with the facts it gathered (components, world bounds, references, what static
 * rows can't carry). Internal: not public API.
 *
 * The rules, top-down (parents before children):
 * 1. A node under an actor or persistent root joins it: an actor's children stay its children at run time. An actor
 *    with no bounds of its own that isn't an instance or forced (`Streaming.mode: actor`) is a manager (a city's clock,
 *    a spawner): it stays in the persistent part alone, and its children are classified on their own, so a manager on
 *    a city's root doesn't make the whole city one actor. Force `actor` on it to keep its children with it.
 * 2. `Streaming.mode` is inherited by a node's children until another `Streaming` says otherwise. `always` makes a
 *    persistent root; `actor` an actor root; `static` a static node, or, when the node has components static rows can't
 *    hold, an actor root and a problem ("forcing static on a node with behaviours is a build problem", §1.2).
 * 3. Under `auto`, a prefab or scene instance goes as one (§1.1's groups): static members only when every member could
 *    be static, otherwise an actor root for the whole instance.
 * 4. Under `auto`, a node is static when every component is in `STATIC_COMPONENTS`, nothing references it (a node
 *    reference, a script naming it) and the build found nothing its row can't carry (`blockers`); a node with only a
 *    Transform (or a `Streaming`) is a container and is left in the persistent part, where it costs one empty node.
 *    Anything else is an actor root.
 * 5. Actor roots that reference each other are one group (§1.1); a group that references, or is referenced by, the
 *    persistent part becomes persistent, so no persistent node holds a reference into a cell that comes and goes.
 * 6. A group or static node with no bounds (managers, audio buses, a directional light) is persistent (§1.1). The rest
 *    go to the cell `grid.ts`'s `assignCell` gives their bounds' union; too large for the top level is a problem.
 *
 * References: Unreal's World Partition (loose hierarchical grid, placement by bounds centre) and Fast Geometry
 * Streaming (static geometry registered without actors), from their documentation, not their source.
 */
import { assignCell, cellKeyText, unionBounds, type CellAssignment } from "./grid";
import { DEFAULT_LAYER, type Bounds6, type CellKey, type PartitionSettings, type StreamingMode } from "./types";

/**
 * What a node may have and still be static (§1.2): it only draws, collides, lights or decorates. Colliders count only
 * without a `RigidBody` (a body's colliders are under it, and the body is an actor). Terrain tiles (§1.9) join in
 * wave 4.
 */
export const STATIC_COMPONENTS: ReadonlySet<string> = new Set([
  "engine.Transform",
  "engine.Streaming",
  "engine.MeshRenderer",
  "engine.LODGroup",
  "engine.BoxCollider",
  "engine.SphereCollider",
  "engine.CapsuleCollider",
  "engine.MeshCollider",
  "engine.TerrainCollider",
  "engine.Light",
  "engine.DecalProjector",
  "engine.ReflectionProbe",
  "engine.FogVolume",
]);

/** The components a container node may have: it holds children and nothing of its own. */
const CONTAINER_COMPONENTS: ReadonlySet<string> = new Set(["engine.Transform", "engine.Streaming"]);

/** The components that put a node in the physics world (§3.4's extent check). */
const PHYSICS_COMPONENTS: ReadonlySet<string> = new Set(["engine.BoxCollider", "engine.SphereCollider", "engine.CapsuleCollider", "engine.MeshCollider", "engine.TerrainCollider", "engine.RigidBody", "engine.CharacterController"]);

/** §3.4: content within this many metres of the physics origin keeps single precision's steps under half a millimetre. */
export const PHYSICS_EXTENT = 4096;

/** One node as the build hands it to the classifier. */
export interface ClassifyNode {
  /** Unique in the scene (`resolvedScene.ts`'s ids: inside an instance, prefixed by the instance's). */
  readonly id: string;
  readonly name: string;
  /** The parent's index in the list, -1 for a top-level node. Parents come before their children. */
  readonly parent: number;
  /** Its component type ids. */
  readonly components: readonly string[];
  /** Its own `Streaming` component's fields, or null when it has none. */
  readonly streaming: { readonly mode: StreamingMode; readonly layers: readonly string[] } | null;
  /** Its own content's world bounds (renderers, colliders, lights' reach), or null when it has none. */
  readonly bounds: Bounds6 | null;
  /** It stands for a prefab or scene instance: it and everything under it go as one (§1.1). */
  readonly instance: boolean;
  /** Something names it: a node reference, a script's `find`, an animation binding (§1.2). */
  readonly referenced: boolean;
  /** Nodes it references (indices), for grouping. */
  readonly refs: readonly number[];
  /** Why its content can't be static rows although its components could (a field rows don't carry). */
  readonly blockers: readonly string[];
  /**
   * A node (earlier in the list) whose cell a static node takes when that node is static too: an `LODGroup`'s members
   * go with their group, whose bounds are theirs together. Absent: its own bounds place it.
   */
  readonly placeWith?: number;
}

/** What a node became. */
export type NodeKind = "static" | "actor" | "persistent";

/** What the panel lists (§1.8). */
export type PartitionProblemKind = "forcedStatic" | "staticReferenced" | "tooLarge" | "physicsExtent" | "layerOnPersistent";

export interface PartitionProblem {
  readonly kind: PartitionProblemKind;
  /** The node's index. */
  readonly node: number;
  readonly message: string;
}

/** One actor group: nodes instantiated together, from one cell. */
export interface ActorGroup {
  /** Its roots (nodes whose parent isn't in the group), in node order. */
  readonly roots: readonly number[];
  /** Every member, in node order. */
  readonly members: readonly number[];
  readonly bounds: Bounds6;
  readonly cell: CellKey;
  /** Index into `Classification.layers`. */
  readonly layer: number;
}

/** One cell's content. */
export interface CellContent {
  readonly key: CellKey;
  /** Static nodes, in node order. */
  readonly statics: number[];
  /** Indices into `Classification.groups`. */
  readonly groups: number[];
  /** Layer indices it has content on, ascending. */
  readonly layers: number[];
  /** The union of its content's bounds. */
  bounds: Bounds6;
}

/** The classifier's answer. */
export interface Classification {
  /** Per node. */
  readonly kinds: readonly NodeKind[];
  /** Per node: the cell of a static node or of an actor's group; NaN for persistent nodes. */
  readonly cellOf: Float64Array;
  /** Per node: the layer index of a static node or of an actor's group (0, the default layer, otherwise). */
  readonly layerOf: Uint16Array;
  /** Per node: its actor group's index, -1 for static and persistent nodes. */
  readonly groupOf: Int32Array;
  readonly groups: readonly ActorGroup[];
  /** Cells with content, by key ascending. */
  readonly cells: readonly CellContent[];
  /** Content layer names; index 0 is the default layer (`DEFAULT_LAYER`). */
  readonly layers: readonly string[];
  readonly problems: readonly PartitionProblem[];
}

const enum Role {
  Static,
  Container,
  ActorRoot,
  ActorMember,
  PersistentRoot,
  PersistentMember,
  /** A manager: persistent itself, its children classified on their own (rule 1). */
  Manager,
}

/** Classifies a scene's nodes (see the module's head for the rules). */
export function classifyScene(nodes: readonly ClassifyNode[], settings: PartitionSettings): Classification {
  const n = nodes.length;
  const problems: PartitionProblem[] = [];
  const problem = (kind: PartitionProblemKind, node: number, message: string): void => void problems.push({ kind, node, message });
  const label = (i: number): string => `"${nodes[i]!.name || nodes[i]!.id}"`;

  // Effective streaming modes and layers, inherited down the tree.
  const mode: StreamingMode[] = new Array(n);
  const layersOf: (readonly string[])[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const node = nodes[i]!;
    if (node.parent >= i) throw new Error(`partition classify: node ${node.id} comes before its parent`);
    const own = node.streaming;
    const up = node.parent >= 0 ? mode[node.parent]! : "auto";
    mode[i] = own && own.mode !== "auto" ? own.mode : up;
    layersOf[i] = own && own.layers.length ? own.layers : node.parent >= 0 ? layersOf[node.parent]! : [];
  }

  // Whole subtrees: whether each could be static (for instances, rule 3).
  const subtreeStatic = new Uint8Array(n).fill(1);
  for (let i = n - 1; i >= 0; i--) {
    const node = nodes[i]!;
    if (!couldBeStatic(node) || mode[i] === "actor" || mode[i] === "always") subtreeStatic[i] = 0;
    if (!subtreeStatic[i] && node.parent >= 0) subtreeStatic[node.parent] = 0;
  }

  // Roles, top-down.
  const role: Role[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const node = nodes[i]!;
    const parentRole = node.parent >= 0 ? role[node.parent]! : Role.Container;
    const up = parentRole === Role.Manager ? Role.Container : parentRole;
    if (up === Role.ActorRoot || up === Role.ActorMember) role[i] = Role.ActorMember;
    else if (up === Role.PersistentRoot || up === Role.PersistentMember) role[i] = Role.PersistentMember;
    else if (mode[i] === "always") role[i] = Role.PersistentRoot;
    else if (mode[i] === "actor") role[i] = Role.ActorRoot;
    else if (mode[i] === "static") {
      const others = node.components.filter((c) => !STATIC_COMPONENTS.has(c));
      if (others.length || node.blockers.length) {
        problem("forcedStatic", i, `${label(i)} is forced static but has ${[...others, ...node.blockers].join(", ")}; it streams as an actor.`);
        role[i] = Role.ActorRoot;
      } else {
        if (node.referenced) problem("staticReferenced", i, `${label(i)} is forced static but something names it (a node reference or a script's find); it won't exist at run time.`);
        role[i] = isContainer(node) ? Role.Container : Role.Static;
      }
    } else if (node.instance && !subtreeStatic[i]) role[i] = Role.ActorRoot;
    else if (!couldBeStatic(node)) role[i] = node.bounds === null ? Role.Manager : Role.ActorRoot;
    else role[i] = isContainer(node) ? Role.Container : Role.Static;
  }

  // Groups: actor roots, joined by references (union-find over roots).
  const rootOf = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    const r = role[i]!;
    if (r === Role.ActorRoot || r === Role.PersistentRoot || r === Role.Manager) rootOf[i] = i;
    else if (r === Role.ActorMember || r === Role.PersistentMember) rootOf[i] = rootOf[nodes[i]!.parent]!;
  }
  const link = new Int32Array(n);
  for (let i = 0; i < n; i++) link[i] = i;
  const find = (i: number): number => {
    while (link[i] !== i) i = link[i] = link[link[i]!]!;
    return i;
  };
  const persistent = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (role[i] === Role.PersistentRoot || role[i] === Role.Manager) persistent[i] = 1;
  for (let i = 0; i < n; i++) {
    for (const j of nodes[i]!.refs) {
      const a = rootOf[i]!, b = rootOf[j] ?? -1;
      if (a < 0 || b < 0) continue; // a static or container end: a referenced static node is already an actor (rule 4)
      const ra = find(a), rb = find(b);
      if (ra === rb) continue;
      const p = persistent[ra]! | persistent[rb]!;
      link[Math.max(ra, rb)] = Math.min(ra, rb);
      persistent[Math.min(ra, rb)] = p;
    }
  }

  // Bounds per group, and what has none.
  const groupBounds = new Map<number, Bounds6>();
  for (let i = 0; i < n; i++) {
    if (rootOf[i]! < 0 || !nodes[i]!.bounds) continue;
    const g = find(rootOf[i]!);
    const b = groupBounds.get(g);
    groupBounds.set(g, b ? unionBounds(b, nodes[i]!.bounds!) : nodes[i]!.bounds!);
  }

  // Layers: the default first, then every name a node is on, sorted.
  const names = new Set<string>();
  for (let i = 0; i < n; i++) for (const l of layersOf[i]!) if (l !== DEFAULT_LAYER) names.add(l);
  const layers = [DEFAULT_LAYER, ...[...names].sort()];
  const layerIndex = (i: number): number => {
    const own = layersOf[i]!;
    // A node on several layers loads with the first (the panel shows the rest as ignored; Unreal's actors have one).
    return own.length ? layers.indexOf(own[0]!) : 0;
  };

  const kinds: NodeKind[] = new Array(n);
  const cellOf = new Float64Array(n).fill(NaN);
  const layerOf = new Uint16Array(n);
  const groupOf = new Int32Array(n).fill(-1);
  const groups: ActorGroup[] = [];
  const cells = new Map<CellKey, CellContent>();
  const assignment: CellAssignment = { key: 0, tooLarge: false };
  const place = (bounds: Bounds6, i: number): CellKey => {
    assignCell(settings, bounds, assignment);
    if (assignment.tooLarge) problem("tooLarge", i, `${label(i)} is ${Math.round(Math.max(bounds[3] - bounds[0], bounds[5] - bounds[2]))} m across, larger than the top level's cells; it goes to the top level (${cellKeyText(assignment.key, settings.is2D)}).`);
    return assignment.key;
  };
  const cell = (key: CellKey): CellContent => {
    let c = cells.get(key);
    if (!c) cells.set(key, (c = { key, statics: [], groups: [], layers: [], bounds: [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity] }));
    return c;
  };
  const addLayer = (c: CellContent, layer: number): void => {
    if (!c.layers.includes(layer)) c.layers.push(layer);
  };

  const groupIndex = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const r = role[i]!;
    if (r === Role.Static) {
      const b = nodes[i]!.bounds;
      if (!b) {
        kinds[i] = "persistent";
        continue;
      }
      kinds[i] = "static";
      const w = nodes[i]!.placeWith;
      const key = w !== undefined && w >= 0 && w < i && kinds[w] === "static" ? cellOf[w]! : place(b, i);
      cellOf[i] = key;
      layerOf[i] = layerIndex(i);
      const c = cell(key);
      c.statics.push(i);
      c.bounds = unionBounds(c.bounds, b);
      addLayer(c, layerOf[i]!);
      continue;
    }
    if (r === Role.Container) {
      kinds[i] = "persistent";
      continue;
    }
    const g = find(rootOf[i]!);
    const bounds = groupBounds.get(g);
    if (persistent[g] || !bounds) {
      kinds[i] = "persistent";
      if ((nodes[i]!.streaming?.layers.length ?? 0) > 0) {
        problem("layerOnPersistent", i, `${label(i)} names content layers but is always loaded (persistent); its layers are ignored.`);
      }
      continue;
    }
    kinds[i] = "actor";
    let gi = groupIndex.get(g);
    if (gi === undefined) {
      gi = groups.length;
      groupIndex.set(g, gi);
      const key = place(bounds, g);
      groups.push({ roots: [], members: [], bounds, cell: key, layer: layerIndex(g) });
      const c = cell(key);
      c.groups.push(gi);
      c.bounds = unionBounds(c.bounds, bounds);
      addLayer(c, layerIndex(g));
    }
    const group = groups[gi]! as { roots: number[]; members: number[] } & ActorGroup;
    group.members.push(i);
    const p = nodes[i]!.parent;
    if (p < 0 || groupOf[p] !== gi) group.roots.push(i);
    groupOf[i] = gi;
    cellOf[i] = group.cell;
    layerOf[i] = group.layer;
  }

  // §3.4: physics content far from the physics origin.
  const [px, , pz] = settings.physicsOrigin;
  for (let i = 0; i < n; i++) {
    const b = nodes[i]!.bounds;
    if (!b || !nodes[i]!.components.some((c) => PHYSICS_COMPONENTS.has(c))) continue;
    const far = Math.max(Math.abs(b[0] - px), Math.abs(b[3] - px), Math.abs(b[2] - pz), Math.abs(b[5] - pz));
    if (far > PHYSICS_EXTENT) problem("physicsExtent", i, `${label(i)} collides ${Math.round(far)} m from the physics origin, past ±${PHYSICS_EXTENT} m: single-precision physics loses precision there (§3.4).`);
  }

  const sorted = [...cells.values()].sort((a, b) => a.key - b.key);
  for (const c of sorted) c.layers.sort((a, b) => a - b);
  return { kinds, cellOf, layerOf, groupOf, groups, cells: sorted, layers, problems };
}

/** Its components and the build's findings allow static rows, and nothing names it. */
function couldBeStatic(node: ClassifyNode): boolean {
  return !node.referenced && node.blockers.length === 0 && node.components.every((c) => STATIC_COMPONENTS.has(c));
}

/** It holds nothing of its own: only a Transform or a `Streaming`, and no bounds. */
function isContainer(node: ClassifyNode): boolean {
  return node.bounds === null && node.components.every((c) => CONTAINER_COMPONENTS.has(c));
}
