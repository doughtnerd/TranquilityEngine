/**
 * A playlist instance's submixes (ADR 0345, ABI 4.9): the one its root playlist's (or sequence's) enabled effects run on,
 * feeding the bus its voices play on, and one per level with effects of its own, all on the instance's group (the
 * playlist runtime frees them with it).
 */
import { mixer } from "../../../../engine/audio/mixer";
import type { PlaylistAsset } from "../../../../engine/audio/playlist/types";
import type { Effect } from "../../../../engine/audio/effects/types";
import { audioBackend, type SubmixLevel } from "../backend";
import { instanceChain } from "./effects";
import type { CtxSubmix } from "./liveNode";

/** The root's submix: the effects it runs (the root's list, by identity) and, when the backend has levels, the root level. */
export interface InstanceSubmix {
  readonly effects: readonly Effect[];
  readonly root: CtxSubmix | null;
}

/** The mixer bus a level's `output` (undefined: inherited, Master) resolves to (what `clipRequest` plays voices on). */
export function resolveBus(bus: string | undefined): string {
  return mixer.resolveOutput(bus);
}

/**
 * A submix of group `group` for `asset`'s enabled effects, feeding the bus its voices play on (the root's output, else
 * the play's bus `playBus`). Null when it has none to run, there is no group, the backend has no submixes, or the pool is
 * full (the voices then map them, `effects.ts`).
 */
export function openInstanceSubmix(group: number, asset: PlaylistAsset, playBus: string | undefined, path: string): InstanceSubmix | null {
  const chain = instanceChain(asset.effects);
  const submixes = group > 0 && chain.length > 0 ? audioBackend().submixes : undefined;
  if (!submixes) return null;
  const bus = resolveBus(asset.output !== null ? asset.output : playBus);
  if (!submixes.open(group, bus, chain, path)) return null;
  // ABI 4.9: nested levels' submixes on the same bus feed it.
  const level = audioBackend().submixes?.levelOf(group) ?? null;
  return { effects: asset.effects, root: level ? { level, bus, root: true } : null };
}

/** ADR 0345 levels: a submix of group `group` for one level's `effects` (`key` names it), feeding `parent`; null when none opens. */
export function openLevelSubmix(group: number, key: string, effects: readonly Effect[], bus: string, parent: SubmixLevel | null, where: string): SubmixLevel | null {
  if (group <= 0 || effects.length === 0) return null;
  return audioBackend().submixes?.openLevel(group, key, bus, effects, parent, where) ?? null;
}
