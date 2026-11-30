/** The component types the editor offers to add to a node (ADR 0022, 0548). */
import { getDataComponentDef, listDataComponentIds } from "../core/data";
import { componentShortName as name } from "../core/componentNames";
import { listComponentIds } from "../core/registry";

/** A component type the editor can add: its id, display name and group. */
export interface ComponentTypeInfo {
  readonly id: string;
  readonly name: string;
  /** Built into the engine, a game script (GameBehavior), or an ECS data component. */
  readonly group: "Engine" | "Scripts" | "Data";
}

/** Components every node has or the engine manages itself: never offered, never removable. */
const FIXED = new Set(["engine.Transform", "engine.SceneInstance"]);

/** True if the editor may add or remove components of type `id`: everything but Transform, engine internals and the editor's own (`editor.*`). */
export const isEditableComponent = (id: string) => !FIXED.has(id) && !id.startsWith("editor.");

/** True if `id` names an ECS data component (ADR 0017) rather than a script or engine component. */
export const isDataComponent = (id: string) => getDataComponentDef(id) !== undefined;

/** Every component type that can be added to a node, grouped (Engine, Scripts, Data) and sorted by name. */
export function componentCatalog(): ComponentTypeInfo[] {
  const out: ComponentTypeInfo[] = [
    ...listComponentIds()
      .filter(isEditableComponent)
      .map((id) => ({ id, name: name(id), group: id.startsWith("engine.") ? ("Engine" as const) : ("Scripts" as const) })),
    ...listDataComponentIds().map((id) => ({ id, name: name(id), group: "Data" as const })),
  ];
  const order = { Engine: 0, Scripts: 1, Data: 2 };
  return out.sort((a, b) => order[a.group] - order[b.group] || a.name.localeCompare(b.name));
}
