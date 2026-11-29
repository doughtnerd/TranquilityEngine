// An entry of the editor's menus as data (the menu bar, `menuBar.ts`; the node Create tree, `createMenuTree.ts`; the
// Hierarchy's and Assets panel's menus). Apart from the menu bar so the Create tree and the menu bar don't import each
// other (ADR 0513).

export interface MenuEntry {
  label: string;
  /** Shown on the right, e.g. "Ctrl+S". */
  shortcut?: string;
  run?: () => void;
  /** Why the item is unavailable (its tooltip); null/false/undefined when it is available. */
  disabled?: string | false | null;
  /** Present on checkable items (Window's panels). */
  checked?: boolean;
  submenu?: readonly MenuEntry[];
  separator?: boolean;
  /** Tooltip for an enabled item. */
  title?: string;
}

export const SEPARATOR: MenuEntry = { label: "", separator: true };
