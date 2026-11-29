/**
 * Which World each handle stands for (ADR 0032, 0503): the registry behind `_worldOf`, kept in the core so engine
 * internals that take a handle (`Lobby.host`, ADR 0068; `worldService(handle, key)`, ADR 0135) find its World without
 * importing the Engine that made it. The Engine's handle class registers each handle it makes.
 */
import type { World } from "./World";
import type { WorldHandle } from "./worlds";

const worldsByHandle = new WeakMap<WorldHandle, World>();

/** @internal The Engine's handle class: `handle` stands for `world`. */
export function _registerWorldHandle(handle: WorldHandle, world: World): void {
  worldsByHandle.set(handle, world);
}

/** @internal The World behind a handle made by an Engine, or null (a destroyed World's handle, or another object). */
export function _worldOf(handle: WorldHandle): World | null {
  return handle.alive ? (worldsByHandle.get(handle) ?? null) : null;
}
