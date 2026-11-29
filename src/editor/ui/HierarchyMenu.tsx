// The Hierarchy's open menu (ADR 0022, 0383), drawn as the shared context menu (`PanelMenu`). What the menus hold is
// `hierarchyMenus.ts` (ADR 0543).
import { hierarchyMenu } from "../hierarchyMenus";
import { PanelMenu } from "./PanelMenu";

/** The open menu, drawn in the panel that opened it (`owner`: that panel's view state), in that panel's window. */
export function HierarchyMenu(props: { owner?: object }) {
  const open = hierarchyMenu.value;
  const m = open && (open.owner === undefined || open.owner === props.owner) ? open : null;
  return <PanelMenu menu={m} label="Hierarchy menu" class="hierarchy-menu" onClose={() => (hierarchyMenu.value = null)} />;
}
