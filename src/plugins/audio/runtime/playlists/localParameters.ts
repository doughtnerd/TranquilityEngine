/**
 * A playlist instance's local parameters (ADR 0343, ADR 0347): the root playlist's, then any embedded playlist's the
 * root doesn't name, in at most `MAX_LOCAL_SLOTS` slots on the instance's group; the zone's built-in `zoneDepth`; the
 * values the play started with; and the lookups the tree makes (local first, then global).
 */
import { isLabelled, parameterDefault, type ParameterDef } from "../../../../engine/audio/parameters";
import type { PlaylistBody } from "../../../../engine/audio/playlist/types";
import { instanceParameters } from "../../../../engine/audio/playlist/instanceParameters";
import { warnOnce } from "../core/handle";
import { MAX_LOCAL_SLOTS, type AutomationSink, type ParamRef } from "../automation";
import { parameterNumber } from "./parameterValue";

/** ADR 0347: the built-in local parameter an `AudioZone` sets on the instance it plays (0 at the edge, 1 at the centre). */
export const ZONE_DEPTH_PARAMETER = "zoneDepth";

/** What the locals read of the global parameters (the playlist host's). */
export interface GlobalParameters {
  globalParameter(name: string): { readonly slot: number; readonly def: ParameterDef; readonly value: number } | undefined;
  getGlobal(name: string): number | string | undefined;
}

/** One local parameter: its slot on the group and its definition. */
export interface LocalSlot {
  readonly slot: number;
  readonly def: ParameterDef;
}

/** The parameters an instance has: the root's, then any nested playlist's the root doesn't name (16 slots). */
function localDefsOf(asset: PlaylistBody, path: string): Map<string, LocalSlot> {
  const out = new Map<string, LocalSlot>();
  for (const def of instanceParameters(asset).values()) {
    if (out.size >= MAX_LOCAL_SLOTS) { warnOnce(`playlist:locals:${path}`, `[myco] ${path}: more than ${MAX_LOCAL_SLOTS} parameters across its playlists; the rest are ignored.`); break; }
    out.set(def.name, { slot: out.size, def });
  }
  return out;
}

export class LocalParameters {
  private readonly values: number[] = [];
  private readonly defs: Map<string, LocalSlot>;
  private shared: Record<string, number | string> | undefined;

  /**
   * `zone`: an `AudioZone` plays it, so it has `zoneDepth` even when the playlist doesn't declare it (a declared one keeps
   * its range). `initial`: the play's `parameters` (unknown names and bad values warn and are skipped).
   */
  constructor(
    body: PlaylistBody,
    private readonly path: string,
    private readonly group: number,
    private readonly globals: GlobalParameters,
    zone: boolean,
    initial: Readonly<Record<string, number | string>> | undefined,
  ) {
    this.defs = localDefsOf(body, path);
    if (zone && !this.defs.has(ZONE_DEPTH_PARAMETER) && this.defs.size < MAX_LOCAL_SLOTS) {
      this.defs.set(ZONE_DEPTH_PARAMETER, { slot: this.defs.size, def: { name: ZONE_DEPTH_PARAMETER, min: 0, max: 1, default: 0, seekSpeed: 0 } });
    }
    for (const { slot, def } of this.defs.values()) this.values[slot] = parameterDefault(def);
    if (initial) {
      for (const [name, v] of Object.entries(initial)) {
        const l = this.defs.get(name);
        if (!l) { warnOnce(`playlist:local:${path}:${name}`, `Audio.play("${path}"): the playlist has no parameter "${name}".`); continue; }
        const n = parameterNumber(l.def, v, `Audio.play("${path}") parameter "${name}"`, "playlist");
        if (n !== null) this.values[l.slot] = n;
      }
    }
  }

  has(name: string): boolean { return this.defs.has(name); }

  /** Every local's value on the group's slots, at once (the start, a backend change). Nothing without a group. */
  sendAll(sink: AutomationSink): void {
    if (this.group > 0) this.values.forEach((v, slot) => sink.setParam(this.group, slot, v, 0));
  }

  /**
   * The handle's `setParameter`: the local takes its new value (a label's index; `send` puts it on the group's slot).
   * Null when nothing changed: an unknown name (warned; a global one is named as such), a bad value, the same value.
   */
  set(name: string, value: number | string): (LocalSlot & { readonly value: number }) | null {
    const l = this.defs.get(name);
    if (!l) {
      if (this.globals.globalParameter(name)) warnOnce(`playlist:setlocal-global:${name}`, `AudioPlaylistHandle.setParameter: "${name}" is a global parameter; use Audio.setParameter.`);
      else warnOnce(`playlist:local:${this.path}:${name}`, `AudioPlaylistHandle.setParameter: the playlist "${this.path}" has no parameter "${name}".`);
      return null;
    }
    const v = parameterNumber(l.def, value, `setParameter("${name}")`, "playlist");
    if (v === null || v === this.values[l.slot]) return null;
    this.values[l.slot] = v;
    return { ...l, value: v };
  }

  /** Sends local `l`'s value to the group's slot, seeking at its speed (a labelled one jumps). Nothing without a group. */
  send(l: LocalSlot, sink: AutomationSink): void {
    if (this.group > 0) sink.setParam(this.group, l.slot, this.values[l.slot]!, isLabelled(l.def) ? 0 : l.def.seekSpeed);
  }

  /** A parameter's value as the game sees it (a label for a labelled one): the local's, else the global's. */
  get(name: string): number | string | undefined {
    const l = this.defs.get(name);
    if (l) return isLabelled(l.def) ? l.def.labels[this.values[l.slot]!] : this.values[l.slot];
    return this.globals.getGlobal(name);
  }

  /** Every local's value by name (a new record). */
  all(): Record<string, number | string> {
    const out: Record<string, number | string> = {};
    for (const name of this.defs.keys()) out[name] = this.get(name)!;
    return out;
  }

  /** Every local's value in one record reused (refilled per call): for per-keyframe readers. */
  allShared(): Readonly<Record<string, number | string>> {
    const out = (this.shared ??= {});
    for (const name of this.defs.keys()) out[name] = this.get(name)!;
    return out;
  }

  /** `NodeHost.param`: a parameter's value and definition (local, else global); null when there is none. */
  param(name: string): { value: number; def: ParameterDef } | null {
    const l = this.defs.get(name);
    if (l) return { value: this.values[l.slot]!, def: l.def };
    const g = this.globals.globalParameter(name);
    return g ? { value: g.value, def: g.def } : null;
  }

  /** `NodeHost.paramRef`: the slot a binding reads (a local needs a group); null, with one warning for an unknown name. */
  paramRef(name: string): ParamRef | null {
    const l = this.defs.get(name);
    if (l) return this.group > 0 ? { global: false, slot: l.slot } : null;
    const g = this.globals.globalParameter(name);
    if (g) return { global: true, slot: g.slot };
    if (name) warnOnce(`playlist:param:${this.path}:${name}`, `[myco] ${this.path}: the parameter "${name}" is neither the playlist's nor a global one; ignored.`);
    return null;
  }
}
