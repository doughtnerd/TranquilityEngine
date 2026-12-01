// Following a particle effect's property renames into the scenes and prefabs that override them (ADR 0620). Each
// ParticleSystem keys its per-instance `overrides` by the effect's property names, so renaming a property in the
// Particle Graph's Blackboard renames that key in every ParticleSystem drawing the effect, through
// `editor.assets.rewrite` (scenes and prefabs by the scene format, the open scene as one undo step), as ADR 0618 does
// for a shader graph's materials. A prefab instance's override of `overrides` follows when the effect it draws is
// this one: named by the instance's own `effect` override, else by the prefab (nested prefabs followed). Undoing the
// rename in the graph doesn't change them back.
import type { ComponentEntry, NodeEntry, OverrideEntry, SceneFile } from "../../../../engine/scene/SceneLoader";
import { assetRefTarget, editor, type EditorProject } from "../../../../editor/sdk";

const TYPE = "engine.ParticleSystem";

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const sameTarget = (a: readonly string[] | undefined, b: readonly string[]) => (a ?? []).length === b.length && b.every((id, i) => a![i] === id);

/** `record` with key `from` renamed `to` in its place (a stale `to` replaced), or null when it has no `from`. */
function renamedKey(record: unknown, from: string, to: string): Json | null {
  if (!isObject(record) || !Object.prototype.hasOwnProperty.call(record, from)) return null;
  const out: Json = {};
  for (const [k, v] of Object.entries(record)) {
    if (k === from) out[to] = v;
    else if (k !== to) out[k] = v;
  }
  return out;
}

/** Reads a scene or prefab file by project path (null when it isn't there or doesn't parse). */
type ReadScene = (path: string) => SceneFile | null;

/** The effect (a project path) the `index`th ParticleSystem among `components` draws, or null. */
function effectOfComponents(components: readonly ComponentEntry[] | undefined, index: number): string | null {
  const c = (components ?? []).filter((e) => e.type === TYPE)[index];
  const effect = c?.data?.effect;
  return typeof effect === "string" ? assetRefTarget(effect) : null;
}

/**
 * The effect the ParticleSystem at `target` (node ids inside the prefab instance `node`, as an override names them)
 * draws: the instance's own `effect` override, else the prefab's, following nested instances. `seen` stops a cycle.
 */
function effectInInstance(node: NodeEntry, target: readonly string[], index: number, read: ReadScene, seen: ReadonlySet<string>): string | null {
  const own = (node.overrides ?? []).find((o) => o.component === TYPE && (o.index ?? 0) === index && o.field === "effect" && sameTarget(o.target, target));
  if (own) return typeof own.value === "string" ? assetRefTarget(own.value) : null;
  const prefab = node.prefab ? assetRefTarget(node.prefab) : null;
  if (!prefab || seen.has(prefab)) return null;
  const file = read(prefab);
  if (!file) return null;
  const inner = target.length === 0 ? file.nodes.find((n) => !n.parent) : file.nodes.find((n) => n.id === target[0]);
  if (!inner) return null;
  const next = new Set(seen).add(prefab);
  if (inner.prefab) return effectInInstance(inner, target.slice(1), index, read, next);
  return target.length <= 1 ? effectOfComponents(inner.components, index) : null;
}

/** A scene or prefab file with the ParticleSystems drawing `effect` following its property renamed `from` → `to`, or null. */
function renamedInScene(file: SceneFile, effect: string, from: string, to: string, read: ReadScene): SceneFile | null {
  let changed = false;
  const component = (c: ComponentEntry): ComponentEntry => {
    if (c.type !== TYPE || !c.data || typeof c.data.effect !== "string" || assetRefTarget(c.data.effect) !== effect) return c;
    const overrides = renamedKey(c.data.overrides, from, to);
    if (!overrides) return c;
    changed = true;
    return { ...c, data: { ...c.data, overrides } };
  };
  const nodeEntry = (n: NodeEntry): NodeEntry => {
    let out = n;
    if (n.components) {
      const components = n.components.map(component);
      if (components.some((c, i) => c !== n.components![i])) out = { ...out, components };
    }
    if (n.overrides) {
      const overrides = n.overrides.map((o): OverrideEntry => {
        let next = o;
        if (o.addComponent) {
          const added = component(o.addComponent);
          if (added !== o.addComponent) next = { ...next, addComponent: added };
        }
        if (o.addNodes) {
          const nodes = o.addNodes.map(nodeEntry);
          if (nodes.some((x, i) => x !== o.addNodes![i])) next = { ...next, addNodes: nodes };
        }
        if (o.component === TYPE && o.field === "overrides" && effectInInstance(n, o.target ?? [], o.index ?? 0, read, new Set()) === effect) {
          const value = renamedKey(o.value, from, to);
          if (value) {
            changed = true;
            next = { ...next, value };
          }
        }
        return next;
      });
      if (overrides.some((o, i) => o !== n.overrides![i])) out = { ...out, overrides };
    }
    return out;
  };
  const nodes = file.nodes.map(nodeEntry);
  return changed ? { ...file, nodes } : null;
}

/**
 * Follow the rename of property `from` to `to` in the particle effect at `effectPath` (done already) into the scenes
 * and prefabs whose ParticleSystems draw it: their overrides keep their values under the new name. The status bar
 * says which files it updated. Resolves to them.
 */
export async function followPropertyRename(project: EditorProject, effectPath: string, from: string, to: string): Promise<string[]> {
  if (from === to) return [];
  const read: ReadScene = (path) => {
    const text = editor.assets.isScene(path) ? project.textOf(path) : undefined;
    if (text === undefined) return null;
    try {
      const json = JSON.parse(text) as unknown;
      return isObject(json) && Array.isArray(json.nodes) ? (json as unknown as SceneFile) : null;
    } catch {
      return null;
    }
  };
  const quoted = JSON.stringify(from);
  const changed = await editor.assets.rewrite(project, {
    mentioned: (text) => text.includes(quoted),
    json: () => null,
    scene: (file) => renamedInScene(file, effectPath, from, to, read),
    label: `Rename particle property ${from} to ${to}`,
  });
  if (changed.length > 0) {
    const where = changed.length === 1 ? changed[0] : `${changed.length} files`;
    editor.messages.info(`Renamed the ${from} override to ${to} in ${where}.`, changed.join("\n"));
  }
  return changed;
}
