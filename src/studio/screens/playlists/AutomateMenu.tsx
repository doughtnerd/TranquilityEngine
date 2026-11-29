// The Automate button's curve menu (W11.3, ADR 0517), drawn where it was opened; its items are `automateMenuEntries`.
import { ContextMenu } from "../../../editor/widgets/ContextMenu";
import { automateMenu, automateMenuEntries } from "./entryActions";
import { writable } from "./panelReaders";

export function AutomateMenu() {
  const m = automateMenu.value;
  const menu = automateMenuEntries(writable());
  if (!m || !menu) return null;
  return <ContextMenu at={m.at} label={menu.label} onClose={() => (automateMenu.value = null)} entries={menu.entries} />;
}
