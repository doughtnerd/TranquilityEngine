/**
 * Crowds in a World (ADR 0786 §4): the World service (`myco.crowds`) that starts each enabled `Crowd` once its crowd set
 * and lanes are loaded, steps it once a frame around the World's streaming sources, and writes its rows into the
 * World's `CrowdFrames` (`render/crowds/frames.ts`), the port the renderer draws from. Started by a scene with a Crowd;
 * runs in game and play Worlds and on the dedicated server (gameplay queries), not in the editor's World.
 *
 * - **Sources:** every enabled `StreamingSource`'s node, else the main camera (as world partition, §1.4), at most
 *   `MAX_SOURCES`.
 * - **The tier** (`Graphics.tier`, §4.8): `crowdDensity` multiplies the Crowd's density, `crowdTierDistances` scales its
 *   tier distances and promote distance, `crowdHeroes` sizes the hero pool, `crowdShadows` which tiers cast. Read when
 *   a crowd starts; a tier change restarts it.
 * - **Restart:** editing a running Crowd's fields or the tier's crowd fields stops it and starts it again (agents are
 *   not persisted, §4.3).
 *
 * The step allocates nothing once a crowd runs (the sources and rows are written in place). Internal to the plugin.
 */
import type { QualityTier } from "../../../engine/core/graphics";
import { SimulationSystemGroup, type EngineSystem, type SystemState } from "../../../engine/core/systems";
import type { World } from "../../../engine/core/World";
import type { WorldServiceDef } from "../../../engine/core/worldServices";
import { Camera } from "../../../engine/render/components";
import { CrowdFrame, crowdFramesOf, type CrowdFrameArchetype, type CrowdFrames } from "../../../engine/render/crowds/frames";
import { Graphics } from "../../../engine/render/Graphics";
import { withoutAssetScheme } from "../../../engine/scene/assetPath";
import { Assets, normalizeAssetPath } from "../../../engine/scene/Assets";
import { StreamingSource } from "../../../engine/scene/partition/components";
import { CrowdApi } from "./api";
import { Crowd } from "./Crowd";
import { parseCrowdLanes, parseCrowdSet } from "./format";
import { DEFAULT_PROMOTE_DISTANCE } from "./heroes";
import { PrefabHeroPort } from "./heroPrefabs";
import { buildLaneGraph } from "./lanes";
import type { SimArchetype } from "./sim";
import { CrowdUpload } from "./upload";
import type { CrowdSet } from "./types";

/** The World service's id. */
export const CROWDS = "myco.crowds";
/** The most streaming sources a crowd steps around. */
export const MAX_SOURCES = 16;

/** A crowd running in a World. */
interface Running {
  readonly api: CrowdApi;
  readonly frame: CrowdFrame;
  readonly upload: CrowdUpload;
  readonly heroes: PrefabHeroPort | null;
  /** What it was started from (a change restarts it): the numeric fields and the asset fields. */
  readonly capacity: number;
  readonly seed: number;
  readonly density: number;
  readonly range: number;
  readonly set: string;
  readonly lanes: string;
  readonly heroPrefab: string;
  readonly castsUpTo: number;
}

/** The archetypes the simulation reads, from a crowd set (clip durations from the bake; 1 s before one). */
export function simArchetypes(set: CrowdSet): SimArchetype[] {
  return set.archetypes.map((a) => ({
    weight: a.weight,
    radius: a.radius,
    clipSpeeds: Float32Array.from(a.clips, (c) => c.speed),
    clipDurations: Float32Array.from(a.clips, (c) => (c.duration && c.duration > 0 ? c.duration : 1)),
    variants: a.variants.length,
  }));
}

/** sRGB `#rrggbb` to linear RGB. */
function linear(hex: string, out: Float32Array, o: number): void {
  for (let k = 0; k < 3; k++) {
    const c = parseInt(hex.slice(1 + k * 2, 3 + k * 2), 16) / 255;
    out[o + k] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }
}

/** The bakes' paths for a model (§4.2): `<model>.crowdclips`, `.crowdvat`, `.crowdimpostor`. */
export function crowdBakePaths(model: string): { palettes: string; vat: string; impostor: string } {
  const base = withoutAssetScheme(model).replace(/#.*$/, "");
  return { palettes: `${base}.crowdclips`, vat: `${base}.crowdvat`, impostor: `${base}.crowdimpostor` };
}

/** What the renderer is told of each archetype. */
function frameArchetypes(set: CrowdSet): CrowdFrameArchetype[] {
  return set.archetypes.map((a) => {
    const slots = Math.max(1, ...a.variants.map((v) => v.length));
    const tints = new Float32Array(a.variants.length * slots * 3);
    a.variants.forEach((v, vi) => {
      for (let s = 0; s < slots; s++) linear(v[Math.min(s, v.length - 1)] ?? "#808080", tints, (vi * slots + s) * 3);
    });
    return { model: a.model, tints, variants: a.variants.length, slots, clips: a.clips.map((c) => c.clip), radius: a.radius, ...crowdBakePaths(a.model) };
  });
}

/** The JSON of an asset field, or undefined while it isn't loaded (or there is none). */
function jsonOf(ref: string): unknown {
  if (!ref) return undefined;
  try {
    const p = normalizeAssetPath(ref);
    return Assets.has(p) ? Assets.get(p) : undefined;
  } catch {
    return undefined;
  }
}

const warned = new Set<string>();
function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(`[myco] crowds: ${message}`);
}

/** One World's crowds. */
export class CrowdRunner {
  private readonly running = new Map<Crowd, Running>();
  private readonly sources = new Float64Array(MAX_SOURCES * 3);
  private readonly frames: CrowdFrames;
  private readonly seen = new Set<Crowd>();
  private readonly gone: Crowd[] = [];
  /** The tier's crowd fields the running crowds started with (a change restarts them). */
  private tierSeen: Readonly<QualityTier> | null = null;
  private tierDensity = NaN;
  private tierDistances = NaN;
  private tierHeroes = NaN;
  private tierShadows = "";

  constructor(private readonly world: World) {
    this.frames = crowdFramesOf(world);
  }

  /** The crowds running now (Profiler rows, tests through the components). */
  get crowds(): ReadonlyMap<Crowd, { readonly api: CrowdApi; readonly frame: CrowdFrame }> {
    return this.running;
  }

  /** One frame of `dt` seconds: starts, restarts and stops crowds, steps the running ones and writes their rows. */
  update(dt: number): void {
    const tier = Graphics.tier;
    // The same tier record: nothing to compare (reading its doubles in unoptimised code would box them).
    const tierChanged = tier !== this.tierSeen && this.tierFieldsChanged(tier);
    this.tierSeen = tier;
    const crowds = this.world._componentsOfType(Crowd);
    const count = this.readSources();
    this.stepAll(crowds, count, tierChanged, tier, dt);
  }

  private tierFieldsChanged(tier: Readonly<QualityTier>): boolean {
    const changed = tier.crowdDensity !== this.tierDensity || tier.crowdTierDistances !== this.tierDistances || tier.crowdHeroes !== this.tierHeroes || tier.crowdShadows !== this.tierShadows;
    if (changed) {
      this.tierDensity = tier.crowdDensity;
      this.tierDistances = tier.crowdTierDistances;
      this.tierHeroes = tier.crowdHeroes;
      this.tierShadows = tier.crowdShadows;
    }
    return changed;
  }

  private stepAll(crowds: readonly Crowd[], count: number, tierChanged: boolean, tier: Readonly<QualityTier>, dt: number): void {
    for (let i = 0; i < crowds.length; i++) {
      const c = crowds[i]!;
      if (!c.isActiveAndEnabled) continue;
      let r = this.running.get(c);
      if (r && (tierChanged || changed(c, r))) {
        this.stop(c, r);
        r = undefined;
      }
      if (!r) r = this.start(c, tier) ?? undefined;
      if (!r) continue;
      r.api.step(dt, this.sources, count);
      r.upload.write(r.api.sim.agents, r.frame, this.frames.origin, r.castsUpTo);
    }
    // Crowds disabled or removed since last frame stop (only when there are any: no Set walk otherwise).
    if (this.running.size === 0) return;
    let active = 0;
    for (let i = 0; i < crowds.length; i++) if (crowds[i]!.isActiveAndEnabled && this.running.has(crowds[i]!)) active++;
    if (active === this.running.size) return;
    this.seen.clear();
    for (let i = 0; i < crowds.length; i++) if (crowds[i]!.isActiveAndEnabled) this.seen.add(crowds[i]!);
    this.gone.length = 0;
    for (const c of this.running.keys()) if (!this.seen.has(c)) this.gone.push(c);
    for (const c of this.gone) this.stop(c, this.running.get(c)!);
  }

  dispose(): void {
    for (const [c, r] of [...this.running]) this.stop(c, r);
  }

  /** The sources' positions into `this.sources`; returns how many. */
  private readSources(): number {
    const w = this.world, s = this.sources;
    let n = 0;
    const list = w._componentsOfType(StreamingSource);
    for (let i = 0; i < list.length && n < MAX_SOURCES; i++) {
      const c = list[i]!;
      if (!c.isActiveAndEnabled || !w.hasTransform[c.node.entity]) continue;
      const m = w.worldMatrix64(c.node.entity), o = c.node.entity * 16;
      s[n * 3] = m[o + 12]!;
      s[n * 3 + 1] = m[o + 13]!;
      s[n * 3 + 2] = m[o + 14]!;
      n++;
    }
    if (n > 0) return n;
    let best: Camera | null = null;
    const cameras = w._componentsOfType(Camera);
    for (let i = 0; i < cameras.length; i++) {
      const c = cameras[i]!;
      if (c.isActiveAndEnabled && (!best || c.depth < best.depth)) best = c;
    }
    if (!best || !w.hasTransform[best.node.entity]) return 0;
    const m = w.worldMatrix64(best.node.entity), o = best.node.entity * 16;
    s[0] = m[o + 12]!;
    s[1] = m[o + 13]!;
    s[2] = m[o + 14]!;
    return 1;
  }

  private start(c: Crowd, tier: Readonly<QualityTier>): Running | null {
    const setJson = jsonOf(c.set), lanesJson = jsonOf(c.lanes);
    if (setJson === undefined || lanesJson === undefined) return null;
    const set = parseCrowdSet(setJson, c.set);
    const lanes = parseCrowdLanes(lanesJson, c.lanes);
    for (const p of [...set.problems, ...lanes.problems]) warnOnce(p.message);
    if (set.value.archetypes.length === 0 || lanes.value.edges.length === 0) {
      warnOnce(`"${c.node.name}" has ${set.value.archetypes.length === 0 ? "no archetypes in its crowd set" : "no lane edges"}; it stays empty`);
      return null;
    }
    const capacity = Math.max(1, Math.min(65536, Math.round(c.capacity) || 1));
    const scale = tier.crowdTierDistances > 0 ? tier.crowdTierDistances : 1;
    const first = set.value.archetypes[0]!.tierDistances;
    const tierDistances = first.map((d) => d * scale) as [number, number, number, number];
    const heroCount = c.heroPrefab ? Math.max(0, Math.round(tier.crowdHeroes)) : 0;
    const heroes = heroCount > 0 ? new PrefabHeroPort(c, normalizeAssetPath(c.heroPrefab), set.value.archetypes.map((a) => ({ names: a.clips.map((k) => k.clip), speeds: Float32Array.from(a.clips, (k) => k.speed) }))) : null;
    const frames = this.frames;
    const api = new CrowdApi(buildLaneGraph(lanes.value), simArchetypes(set.value), {
      capacity,
      seed: Math.round(c.seed) >>> 0,
      density: Math.max(0, c.density) * Math.max(0, tier.crowdDensity),
      range: c.range > 0 ? c.range : 256,
      tierDistances,
      inView: (x, y, z) => frames.view !== null && frames.view.inView(x, y, z),
      heroes: heroCount,
      heroPort: heroes,
      promoteDistance: DEFAULT_PROMOTE_DISTANCE * scale,
    });
    const frame = new CrowdFrame(capacity, frameArchetypes(set.value));
    frames.add(frame);
    c._api = api;
    const r: Running = { api, frame, upload: new CrowdUpload(capacity), heroes, ...startedFrom(c), castsUpTo: tier.crowdShadows === "all" ? 2 : 1 };
    this.running.set(c, r);
    return r;
  }

  private stop(c: Crowd, r: Running): void {
    r.api.heroes?.releaseAll();
    r.heroes?.dispose();
    this.frames.remove(r.frame);
    if (c._api === r.api) c._api = null;
    this.running.delete(c);
  }
}

/** What `c` starts from now. */
function startedFrom(c: Crowd): Pick<Running, "capacity" | "seed" | "density" | "range" | "set" | "lanes" | "heroPrefab"> {
  return { capacity: c.capacity, seed: c.seed, density: c.density, range: c.range, set: c.set, lanes: c.lanes, heroPrefab: c.heroPrefab };
}

/**
 * Whether `c`'s fields changed since `r` started (strings compared by identity first: no allocation). An asset edited
 * while the crowd runs takes effect at its next start (a field edit, a tier change, the scene loading again): looking
 * the assets up each frame would normalise their paths each frame.
 */
function changed(c: Crowd, r: Running): boolean {
  return r.capacity !== c.capacity || r.seed !== c.seed || r.density !== c.density || r.range !== c.range || r.set !== c.set || r.lanes !== c.lanes || r.heroPrefab !== c.heroPrefab;
}

const runnerOf = (world: World): CrowdRunner | null => world.service<CrowdRunner>(CROWDS);

/** @internal The crowds running in `world` (the editor's Profiler table). */
export const runningCrowds = (world: World): CrowdRunner | null => runnerOf(world);

/** @internal The World service. */
export const CROWDS_SERVICE: WorldServiceDef<null, CrowdRunner> = {
  id: CROWDS,
  load: () => Promise.resolve(null),
  create: (world) => new CrowdRunner(world),
  dispose: (runner) => runner.dispose(),
  neededBy: { components: ["engine.Crowd"] },
};

/** @internal Steps crowds once a frame, after behaviours' updates (gameplay moved the sources). */
export const CROWDS_SYSTEM: EngineSystem = {
  name: "crowds.Step",
  group: SimulationSystemGroup,
  onUpdate({ world, dt }: SystemState): void {
    runnerOf(world)?.update(dt);
  },
};
