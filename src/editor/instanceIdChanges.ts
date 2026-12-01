// Following a saved file's node id changes into the overrides of its instances (ADR 0648). A prefab's (or sub-scene's)
// nodes are addressed from its instances by id: an override's `target` names one id per instance level. When a file
// whose ids changed (Change Id) is saved, every scene and prefab that instances it, directly or through nested
// prefabs, has those targets changed to the new ids, through the project file edit loop (`editProjectFiles`): files on
// disk written, scenes open in tabs changed as one undo step each. Done on save, not on the edit, so the files on disk
// never name ids the saved prefab doesn't have, and discarding the prefab's changes leaves its instances alone.
import { Assets } from "../engine";
import { assetPathKey } from "../engine/scene/assetPath";
import type { NodeEntry, OverrideEntry, SceneFile } from "./document";
import { editProjectFiles, type ProjectFileEdit } from "./projectFileEdits";
import type { EditorProject } from "./projects";

/** A scene or prefab file by its path, as the project serves it (the saved file with its new ids). */
const load = (path: string): SceneFile | undefined => (Assets.has(path) ? Assets.json<SceneFile>(path) : undefined);

/** The edit that follows `ids` (old id → new id, in the file `saved`) into instance overrides. */
function instanceIdEdit(saved: string, ids: ReadonlyMap<string, string>): ProjectFileEdit {
  const savedKey = assetPathKey(saved);
  const quoted = [...ids.keys()].map((id) => JSON.stringify(id));

  /** `target` inside an instance of `prefab` with the ids changed; null when nothing changes. `added`: the instance's own added nodes. */
  const retarget = (prefab: string, target: readonly string[], added: ReadonlyMap<string, NodeEntry>, seen: ReadonlySet<string>): string[] | null => {
    if (target.length === 0) return null;
    const [first, ...rest] = target;
    const key = assetPathKey(prefab);
    const id = key === savedKey ? (ids.get(first) ?? first) : first;
    const node = load(prefab)?.nodes.find((n) => n.id === id) ?? added.get(id);
    const deeper = node?.prefab && rest.length > 0 && !seen.has(key) ? retarget(node.prefab, rest, addedNodes(node), new Set(seen).add(key)) : null;
    if (id === first && !deeper) return null;
    return [id, ...(deeper ?? rest)];
  };

  /** The entry with its overrides' targets (and the instances among its added nodes) following the ids; the same entry when nothing changes. */
  const entry = (n: NodeEntry): NodeEntry => {
    if (!n.prefab || !Array.isArray(n.overrides)) return n;
    const added = addedNodes(n);
    let changed = false;
    const overrides = n.overrides.map((o): OverrideEntry => {
      let out = o;
      const target = Array.isArray(o.target) ? retarget(n.prefab!, o.target, added, new Set()) : null;
      if (target) out = { ...out, target };
      if (Array.isArray(o.addNodes)) {
        const nodes = o.addNodes.map(entry);
        if (nodes.some((x, i) => x !== o.addNodes![i])) out = { ...out, addNodes: nodes };
      }
      if (out !== o) changed = true;
      return out;
    });
    return changed ? { ...n, overrides } : n;
  };

  return {
    mentioned: (text) => quoted.some((q) => text.includes(q)),
    scene(file) {
      const nodes = file.nodes.map(entry);
      return nodes.some((n, i) => n !== file.nodes[i]) ? { ...file, nodes } : null;
    },
    settings: () => null,
    json: () => null,
  };
}

/** The nodes an instance's own overrides add, by id. */
function addedNodes(n: NodeEntry): Map<string, NodeEntry> {
  const out = new Map<string, NodeEntry>();
  for (const o of n.overrides ?? []) for (const a of o.addNodes ?? []) out.set(a.id, a);
  return out;
}

/**
 * Follow the id changes of the just-saved file `saved` into the instance overrides of the project's other scenes and
 * prefabs (scenes open in tabs as one undo step each, to save). Returns the files changed, a tab's as "<path> (unsaved)".
 */
export function followIdChanges(project: EditorProject, saved: string, ids: ReadonlyMap<string, string>): Promise<string[]> {
  if (ids.size === 0) return Promise.resolve([]);
  const label = ids.size === 1 ? `Follow id ${[...ids][0].join(" → ")} in ${saved.split("/").pop()}` : `Follow id changes in ${saved.split("/").pop()}`;
  return editProjectFiles(project, instanceIdEdit(saved, ids), label);
}
