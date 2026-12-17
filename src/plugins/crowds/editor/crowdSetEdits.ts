/**
 * Edits of a crowd set (ADR 0786 §4.1, T27): what the crowd-set Inspector does to a `CrowdSet` value, each a new value
 * (the asset document writes it and keeps undo). Tier distances stay ascending and non-negative; a variant keeps at
 * least one colour; an archetype at least one clip. `withBakedClips` writes what Bake crowd measured (each clip's
 * duration and in-place speed) back into the set. Pure. Internal to the plugin.
 */
import { defaultArchetype } from "../runtime/format";
import type { CrowdArchetype, CrowdClipRef, CrowdSet } from "../runtime/types";

type Patch = { model?: string; weight?: number; radius?: number };

const at = <T>(list: readonly T[], i: number, value: T): T[] => list.map((v, j) => (j === i ? value : v));
const without = <T>(list: readonly T[], i: number): T[] => list.filter((_, j) => j !== i);
const archetype = (set: CrowdSet, a: number, change: (arch: CrowdArchetype) => CrowdArchetype): CrowdSet =>
  set.archetypes[a] ? { ...set, archetypes: at(set.archetypes, a, change(set.archetypes[a]!)) } : set;

export const addArchetype = (set: CrowdSet, model = ""): CrowdSet => ({ ...set, archetypes: [...set.archetypes, defaultArchetype(model)] });
export const removeArchetype = (set: CrowdSet, a: number): CrowdSet => ({ ...set, archetypes: without(set.archetypes, a) });

/** Model, weight (≥ 0) and radius (> 0, at least 5 cm). */
export function patchArchetype(set: CrowdSet, a: number, patch: Patch): CrowdSet {
  const p: Patch = { ...patch };
  if (p.weight !== undefined) p.weight = Number.isFinite(p.weight) ? Math.max(0, p.weight) : 1;
  if (p.radius !== undefined) p.radius = Number.isFinite(p.radius) ? Math.max(0.05, p.radius) : 0.3;
  return archetype(set, a, (arch) => ({ ...arch, ...p }));
}

export const addVariant = (set: CrowdSet, a: number): CrowdSet =>
  archetype(set, a, (arch) => ({ ...arch, variants: [...arch.variants, [...(arch.variants[arch.variants.length - 1] ?? ["#808080"])]] }));
export const removeVariant = (set: CrowdSet, a: number, v: number): CrowdSet =>
  archetype(set, a, (arch) => (arch.variants.length > 1 ? { ...arch, variants: without(arch.variants, v) } : arch));

/** One slot's colour (`#rrggbb`); a slot past the end is added. */
export function setVariantColor(set: CrowdSet, a: number, v: number, slot: number, color: string): CrowdSet {
  if (!/^#[0-9a-fA-F]{6}$/.test(color)) return set;
  return archetype(set, a, (arch) => {
    const variant = arch.variants[v];
    if (!variant) return arch;
    const next = slot < variant.length ? at(variant, slot, color.toLowerCase()) : [...variant, color.toLowerCase()];
    return { ...arch, variants: at(arch.variants, v, next) };
  });
}

/** Adds a slot to every variant (each copies its own last colour), so variants keep one slot count. */
export const addSlot = (set: CrowdSet, a: number): CrowdSet =>
  archetype(set, a, (arch) => ({ ...arch, variants: arch.variants.map((v) => [...v, v[v.length - 1] ?? "#808080"]) }));
export const removeSlot = (set: CrowdSet, a: number, slot: number): CrowdSet =>
  archetype(set, a, (arch) => ({ ...arch, variants: arch.variants.map((v) => (v.length > 1 ? without(v, slot) : v)) }));

export const addClip = (set: CrowdSet, a: number): CrowdSet =>
  archetype(set, a, (arch) => {
    const names = new Set(arch.clips.map((c) => c.name));
    let n = 1;
    while (names.has(`clip ${n}`)) n++;
    return { ...arch, clips: [...arch.clips, { name: `clip ${n}`, clip: "", speed: 0 }] };
  });
export const removeClip = (set: CrowdSet, a: number, c: number): CrowdSet =>
  archetype(set, a, (arch) => (arch.clips.length > 1 ? { ...arch, clips: without(arch.clips, c) } : arch));

/**
 * A clip's name (non-empty, unique in the archetype), reference (a new clip drops the measured duration) or speed
 * (≥ 0).
 */
export function patchClip(set: CrowdSet, a: number, c: number, patch: Partial<Pick<CrowdClipRef, "name" | "clip" | "speed">>): CrowdSet {
  return archetype(set, a, (arch) => {
    const old = arch.clips[c];
    if (!old) return arch;
    let next: CrowdClipRef = { ...old };
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (name && !arch.clips.some((o, j) => j !== c && o.name === name)) next = { ...next, name };
    }
    if (patch.speed !== undefined && Number.isFinite(patch.speed)) next = { ...next, speed: Math.max(0, patch.speed) };
    if (patch.clip !== undefined && patch.clip !== old.clip) {
      const { duration: _dropped, ...rest } = next;
      next = { ...rest, clip: patch.clip };
    }
    return { ...arch, clips: at(arch.clips, c, next) };
  });
}

/** Tier `t`'s start distance (0–3), clamped between its neighbours so the tiers stay in order. */
export function setTierDistance(set: CrowdSet, a: number, t: number, metres: number): CrowdSet {
  if (!Number.isFinite(metres) || t < 0 || t > 3) return set;
  return archetype(set, a, (arch) => {
    const d = [...arch.tierDistances] as [number, number, number, number];
    const lo = t > 0 ? d[t - 1]! : 0, hi = t < 3 ? d[t + 1]! : Infinity;
    d[t] = Math.min(hi, Math.max(lo, metres));
    return { ...arch, tierDistances: d };
  });
}

/** What a bake measured for one clip reference. */
export interface BakedClipInfo {
  readonly duration: number;
  readonly speed: number;
}

/**
 * Bake crowd's results into the set: each clip of archetype `a` whose reference `baked` names gets its duration and,
 * for a moving clip (speed above 1 cm/s), its baked speed; an idle clip keeps speed 0.
 */
export function withBakedClips(set: CrowdSet, a: number, baked: ReadonlyMap<string, BakedClipInfo>): CrowdSet {
  return archetype(set, a, (arch) => ({
    ...arch,
    clips: arch.clips.map((c) => {
      const b = baked.get(c.clip);
      if (!b) return c;
      return { ...c, duration: b.duration, speed: b.speed > 0.01 ? Math.round(b.speed * 1000) / 1000 : c.speed };
    }),
  }));
}
