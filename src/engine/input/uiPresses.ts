/**
 * ADR 0668: presses from the UI. A view's `commands.perform("leave")` presses an action for a player in the next input
 * evaluation, as if a control bound to it was pressed for one frame, so game code reads it like any press
 * (`input.performed("leave")`), and recording and networked action sets (ADR 0337) carry it. Not public API.
 */
import type { World } from "../core/World";
import { actionKey, resolveAction } from "./actionNames";

const pending = new WeakMap<World, Map<number, Set<string>>>();

/** Press `action` (a name, or `set.Id:action`) for local player `player` at the World's next evaluation. False when no action has that name. */
export function pressFromUI(world: World, player: number, action: string): boolean {
  const found = resolveAction(action);
  if (!found) return false;
  let byPlayer = pending.get(world);
  if (!byPlayer) pending.set(world, (byPlayer = new Map()));
  let keys = byPlayer.get(player);
  if (!keys) byPlayer.set(player, (keys = new Set()));
  keys.add(actionKey(found.set, found.action));
  return true;
}

/** The actions pressed from the UI for `player` since the last evaluation (by `actionKey`), taken: the next evaluation sees none. */
export function takeUIPresses(world: World, player: number): ReadonlySet<string> | null {
  const keys = pending.get(world)?.get(player);
  if (!keys?.size) return null;
  pending.get(world)!.delete(player);
  return keys;
}
