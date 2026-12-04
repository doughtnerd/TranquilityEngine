/**
 * The editor's view of a World's nodes and their components (ADR 0026, 0548): listing them, instantiating
 * scene documents in edit mode, and the structural edits and field writes editor commands make.
 */
import type { Component } from "../core/Component";
import { getDataComponentDef, type DataComponentDef } from "../core/data";
import { isFixedStringType, isListType, isRefType, type FieldType as DataFieldType } from "../core/layout";
import { utf8ByteLength } from "../core/text";
import { Quaternion, Vector3 } from "../core/math";
import { getComponentClass, getComponentId, getFields, type ComponentClass, type FieldOptions, type FieldType } from "../core/registry";
import type { World } from "../core/World";
import type { GameObject } from "../core/GameObject";
import { componentAt, numberComponents } from "../core/componentNumbering";
import { SceneInstance, _instantiatedPrefabOf, applyTransform, assignField, instantiateFile, type InstantiateHooks, type SceneFile } from "../scene/SceneLoader";
import { sceneNodeName } from "../scene/scenePath";
import { nodeRefId } from "../scene/nodeReferences";

export type { InstantiateHooks } from "../scene/SceneLoader";

/** One node of a World, as listed by `listNodes`. */
export interface NodeInfo {
  readonly node: GameObject;
  readonly entity: number;
  /** Depth below the listing root (the root itself is 0). */
  readonly depth: number;
  readonly name: string;
  /** Scene-file id the node was created from ("" for nodes made in code). */
  readonly id: string;
  readonly active: boolean;
  readonly activeInHierarchy: boolean;
  readonly parent: GameObject | null;
  readonly children: readonly GameObject[];
  readonly isSceneNode: boolean;
  readonly isComponentNode: boolean;
}

/** Every node under `root` (default: the World root, included), parents before children. */
export function listNodes(world: World, root: GameObject = world.root): NodeInfo[] {
  const out: NodeInfo[] = [];
  const visit = (node: GameObject, depth: number): void => {
    const e = node.entity;
    if (world.isPendingDestroy(e)) return;
    const children = node.children;
    out.push({
      node,
      entity: e,
      depth,
      name: node.name,
      id: node.id,
      active: node.active,
      activeInHierarchy: node.activeInHierarchy,
      parent: node.parent,
      children,
      isSceneNode: node.isSceneNode,
      isComponentNode: node.isComponentNode,
    });
    for (const c of children) visit(c, depth + 1);
  };
  visit(root, 0);
  return out;
}

/** How many nodes `world` has (the World root not counted). */
export function nodeCount(world: World): number {
  let n = 0;
  const stack = [...world.root.children];
  for (let node = stack.pop(); node; node = stack.pop()) {
    n++;
    stack.push(...node.children);
  }
  return n;
}

/** A field of a component with its declared type and live value. */
export interface FieldValue {
  readonly name: string;
  /**
   * Declared type: a field type (`Number`, `Vector3`, `GameObject`, `AssetRef`…) or a data component field type (a
   * scalar, a fixed-size string, a nested schema or a list, ADR 0680).
   */
  readonly type: FieldType | DataFieldType;
  readonly value: unknown;
  /** The field's declared options (choices for a dropdown, netcode settings), if any. */
  readonly options?: FieldOptions;
  /** A data component's string or list field (ADR 0680): bytes (strings) or elements (lists) used, and the capacity. */
  readonly usage?: { readonly used: number; readonly capacity: number; readonly unit: "bytes" | "elements" };
}

export type ComponentKind = "transform" | "behavior" | "data";

/** One component on a node, as listed by `listComponents`. */
export interface ComponentInfo {
  readonly kind: ComponentKind;
  /** Registered id, e.g. `engine.Transform`, `engine.SpriteRenderer`, `game.Scroller`. */
  readonly type: string;
  /** Which component of this type on the node (0 for the first). */
  readonly index: number;
  /** The live instance for behaviors and built-ins; null for Transform and data components. */
  readonly component: Component | null;
  readonly enabled: boolean;
  readonly fields: readonly FieldValue[];
  /** A data component's bytes per row (ADR 0680), and each top-level field's. */
  readonly rowBytes?: number;
  readonly fieldBytes?: Readonly<Record<string, number>>;
}

/** The registered id a component is listed and written under: its class's id, else its class name. */
const typeOf = (c: Component): string => getComponentId(c.constructor as ComponentClass) ?? c.constructor.name;

/**
 * Transform first (if any), then attached components in order, then data components. Values are
 * live references for engine objects (vectors, nodes) and copies for Transform values.
 */
export function listComponents(node: GameObject): ComponentInfo[] {
  const world = node.world;
  const out: ComponentInfo[] = [];
  const t = node.transform;
  if (t) {
    out.push({
      kind: "transform",
      type: "engine.Transform",
      index: 0,
      component: null,
      enabled: true,
      fields: [
        { name: "position", type: Vector3, value: t.position.clone() },
        { name: "rotation", type: Quaternion, value: t.rotation.clone() },
        { name: "scale", type: Vector3, value: t.scale.clone() },
      ],
    });
  }
  for (const { component: c, index } of numberComponents(world._componentsOf(node.entity))) {
    if (c instanceof SceneInstance) continue;
    const cls = c.constructor as ComponentClass;
    const type = typeOf(c);
    const values = c as unknown as Record<string, unknown>;
    out.push({
      kind: "behavior",
      type,
      index,
      component: c,
      enabled: c.enabled,
      fields: getFields(cls).map((f) => (f.options ? { name: f.name, type: f.type, value: values[f.name], options: f.options } : { name: f.name, type: f.type, value: values[f.name] })),
    });
  }
  for (const def of world._dataComponentsOf(node.entity)) {
    // Values as plain JSON (ADR 0680): nested objects as objects, lists as arrays, strings and booleans as such.
    const store = world._dataStore(def);
    out.push({
      kind: "data",
      type: def.id,
      index: 0,
      component: null,
      enabled: true,
      fields: def.fields.map((f) => dataField(f, def.schema[f]!, refs(def.schema[f]!) ? liveRefs((store.view(node.entity) as Record<string, unknown>)[f]) : store.readField(node.entity, f))),
      rowBytes: def.rowBytes,
      fieldBytes: def.layout.fieldBytes,
    });
  }
  return out;
}

/** Whether a data field holds references (ADR 0683): a `ref(…)`, or a list of them. */
const refs = (type: DataFieldType): boolean => isRefType(type) || (isListType(type) && isRefType(type.element));

/** A reference field's live value as the Inspector edits node fields: the node (not its component), or a list of them. */
function liveRefs(value: unknown): unknown {
  const nodeOf = (v: unknown) => (v === null || v === undefined ? null : ((v as { node?: GameObject }).node ?? v));
  return typeof value === "object" && value !== null && Symbol.iterator in value ? [...(value as Iterable<unknown>)].map(nodeOf) : nodeOf(value);
}

/** A data component's field as listed, with how much of a string's or list's capacity it uses. */
function dataField(name: string, type: DataFieldType, value: unknown): FieldValue {
  if (isFixedStringType(type)) {
    const capacity = type.bytes - (type.bytes > 256 ? 2 : 1);
    return { name, type, value, usage: { used: utf8ByteLength(String(value)), capacity, unit: "bytes" } };
  }
  if (isListType(type)) return { name, type, value, usage: { used: Array.isArray(value) ? value.length : 0, capacity: type.capacity, unit: "elements" } };
  return { name, type, value };
}

/**
 * Write one serialized field value (scene-file JSON) onto a live component of `node`, the same
 * way the scene loader would. `type` is a component id; `index` picks among several of that type,
 * numbered as `listComponents` numbers them (components of exactly that type, not its subclasses).
 * `$node` references go through `resolve`. Returns false if the component or field isn't there.
 */
export function writeField(
  node: GameObject,
  type: string,
  index: number,
  field: string,
  raw: unknown,
  resolve: (id: string) => GameObject | null = () => null,
): boolean {
  if (type === "engine.Transform") {
    if (!node.transform) return false;
    applyTransform(node, { [field]: raw });
    return true;
  }
  const def: DataComponentDef | undefined = getDataComponentDef(type);
  if (def) {
    if (!node.hasData(def) || !def.fields.includes(field)) return false;
    // Plain JSON through the layout (ADR 0680); a reference's `{"$node": id}` resolves as the document's (ADR 0683).
    const one = (item: unknown) => (nodeRefId(item) === null ? item : resolve(nodeRefId(item)!));
    return node.world._dataStore(def).writeField(node.entity, field, Array.isArray(raw) ? raw.map(one) : one(raw));
  }
  const cls = getComponentClass(type) as (abstract new () => Component) | undefined;
  const c = cls ? componentAt(node, cls, index) : undefined;
  if (!c) return false;
  const info = getFields(c.constructor as ComponentClass).find((f) => f.name === field);
  if (!info) return false;
  assignField(c, info, raw, (id, assign) => assign(resolve(id)));
  return true;
}

/** Mark `node` as the root of a scene being edited: scripts, systems and audio stay still inside it. */
export function setEditMode(node: GameObject, value = true): void {
  node.world.setEditMode(node.entity, value);
}

/**
 * Create a scene node under the World root for `file` and instantiate it in edit mode (no
 * scripts run). Physics isn't created. `hooks.onNode` reports each node's document path.
 */
export function instantiateDocument(world: World, file: SceneFile, path: string, hooks?: InstantiateHooks): GameObject {
  const sceneNode = world._createNode(sceneNodeName(path), world.root.entity, { transform: false });
  world.setSceneNode(sceneNode.entity);
  world.setEditMode(sceneNode.entity, true);
  world._batch(() => sceneNode.addBehavior(SceneInstance, { source: path }));
  instantiateFile(world, file, sceneNode, path, hooks);
  return sceneNode;
}

/** Instantiate the nodes of `file` under `parent` (used to rebuild part of an edited scene). */
export function instantiateNodes(world: World, file: SceneFile, parent: GameObject, path: string, hooks?: InstantiateHooks): GameObject[] {
  return instantiateFile(world, file, parent, path, hooks);
}

/** Destroy a node and its subtree right away (editor commands, between frames); inside a frame, at its end (ADR 0239). */
export function destroyNow(node: GameObject): void {
  if (!node.isValid) return;
  node.world._destroyNode(node.entity);
  node.world.applyDestroys();
}

/**
 * Run `world`'s deferred destroys and component removals now (step 10 of a frame), so a node or
 * component the editor destroyed in a live World goes away while the session is paused (ADR 0124).
 * Inside a frame they wait for its end, as step 10 applies them (ADR 0239).
 */
export function applyDestroys(world: World): void {
  world.applyDestroys();
}

/** Reparent without changing the local transform, then move to `index` among the new siblings. */
export function moveNode(node: GameObject, parent: GameObject, index: number): void {
  node.world._setParent(node.entity, parent.entity, false);
  node.world._setSiblingIndex(node.entity, index);
}

/** Move a node to `index` among its siblings. */
export function setSiblingIndex(node: GameObject, index: number): void {
  node.world._setSiblingIndex(node.entity, index);
}

/** The prefab path `node` was instantiated from at runtime (`GameObject.instantiate`), if it's the root of such an instance. */
export function instantiatedPrefabOf(node: GameObject): string | undefined {
  return _instantiatedPrefabOf(node);
}

/** The file a scene node (a loaded scene, or a sub-scene instance) was made from, or undefined. */
export function sceneSourceOf(node: GameObject): string | undefined {
  return node.isSceneNode ? node.getBehavior(SceneInstance)?.source : undefined;
}
