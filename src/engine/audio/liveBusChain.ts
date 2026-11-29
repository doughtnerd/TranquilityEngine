/**
 * A bus's live effects and sends (ADR 0344, ABI 4.7; ADR 0529): what the mixer hands the backends for one bus or return
 * as it runs now. The effects are the backends' view (`audioSettings`) with the snapshot blend's parameter overrides
 * in; the sends are the view's at their level, muted while the bus is muted. An unchanged effect keeps its object and an
 * unchanged list its list, so a backend can compare by identity (the core writes a `BUS_SLOT` or a `BUS_SENDS` only when
 * one moved).
 *
 * Pure; no plugin, no DOM.
 */
import { deepEqual } from "../core/deepEqual";
import { toBusEffect } from "./project/legacyEffects";
import { coreShown } from "./project/runtimeView";
import type { ResolvedMix } from "./project/snapshots";
import type { AudioProject, Bus, Return } from "./project/types";
import type { BusEffect, BusSettings } from "./settings";

/**
 * @internal ADR 0344 (ABI 4.7): one post-fader send of a bus as it runs now (`Mixer._busSends`): into bus `to` (a return),
 * at linear `level` (the authored send and its automation, 0..`MAX_SEND_LEVEL`), `muted` while the sending bus is muted
 * (the project, a script or a monitor control): the send goes silent and keeps its level.
 */
export interface LiveBusSend {
  readonly to: string;
  readonly level: number;
  readonly muted: boolean;
}

export const NO_SENDS: readonly LiveBusSend[] = Object.freeze([]);

/** The blend's overrides of one bus's effects: effect id → param → { value, from }. */
export type BusEffectOverrides = ResolvedMix["effects"][string];

/**
 * The live effects of bus `owner` (the project's bus or return of that name, undefined for a bus the project doesn't
 * hold): `base` (the view's chain) with, for each effect the view shows of the owner's, the blend's `overrides` in (a
 * catalogue effect also names them in `held`, so the core's automation of those parameters waits while the override is
 * in force, ABI 4.8). `base` itself when nothing is overridden, `prev` when the result equals it.
 */
export function liveEffectsOf(
  project: Pick<AudioProject, "snapshots" | "automation">,
  owner: Bus | Return | undefined,
  base: BusEffect[],
  overrides: BusEffectOverrides | undefined,
  prev: BusEffect[],
): BusEffect[] {
  if (!owner) return base;
  const shown = owner.effects.filter((e) => coreShown(project, owner.name, e));
  let k = 0;
  let moved = false;
  const out = base.map((e): BusEffect => {
    if (e.type === "reverb") return e; // an old section's reverb send (the view never holds one)
    const ne = shown[k++];
    if (!ne) return e;
    const over = overrides?.[ne.id];
    if (!over) return e;
    const params = { ...ne.params };
    for (const [p, v] of Object.entries(over)) params[p] = v.value;
    // The authored shape stays (a legacy filter or compressor stays legacy while an override moves it).
    const live: BusEffect = e.type === "fx" ? { ...e, params, held: Object.keys(over) } : toBusEffect({ ...ne, params }, []);
    if (deepEqual(live, e)) return e;
    moved = true;
    return live;
  });
  if (!moved) return base;
  if (prev.length === out.length && prev.every((e, i) => deepEqual(e, out[i]))) return prev;
  return out;
}

/** The live sends of a bus whose view sends are `view`: each at its level, all `muted` or not; `prev` when nothing moved. */
export function liveSendsOf(view: BusSettings["sends"], muted: boolean, prev: readonly LiveBusSend[]): readonly LiveBusSend[] {
  if (!view || view.length === 0) return NO_SENDS;
  // The view's level: a send's automation (`send:<return>`, dB added) runs in the core (ABI 4.8).
  const out = view.map((v): LiveBusSend => ({ to: v.to, level: v.level, muted }));
  return prev.length === out.length && prev.every((p, i) => p.to === out[i]!.to && p.level === out[i]!.level && p.muted === out[i]!.muted) ? prev : out;
}
