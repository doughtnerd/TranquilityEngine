/**
 * Water surfaces (ADR 0072): a grid displaced by a Gerstner wave sum, drawn by the render backend
 * (`WaterRenderer`) and sampled on the CPU from the same maths (`gerstner.ts`), so objects float
 * on the waves you see. Engine-native: no renderer here, so servers sample water headless.
 */
import { Component } from "../../core/Component";
import { Color, Vector3 } from "../../core/math";
import { AssetRef, PlainObject, component, field } from "../../core/registry";
import { World } from "../../core/World";
import { WATER_INTERACTIONS, type WaterInteraction } from "./waterQuality";
import { MAX_WAVES, WATER_PRESET, WAVE_MASK_DEPTH, cleanMaskDepth, cleanWaves, createPackedWaves, packWaves, sampleWavesInto, type LocalWaterSample, type PackedWaves, type WaterWave, type WaveDepthLookup } from "./gerstner";
import { sampleDepthMapAt, sampleShoreSiteAt, surfaceDepthMap, type DepthMapSample, type ShoreSite, type WaterDepthMap } from "./depthMap";
import { SWASH_HEIGHT, swashLevelAt, swashUniformOf, type SwashResult } from "./swash";

declare module "../../core/waterEvents" {
  /** `onWaterSplash` and `onWaterImpact` events (ADR 0663 §3) name the `WaterSurface` they happened on. */
  interface WaterEventSurface extends WaterSurface {}
}

/** The water surface at a point, in world space. */
/** Where `_pack` hands its time to `_packAt`. */
const PACK_AT = { time: 0.5 };

export interface WaterSample {
  /** World-space height of the surface above (x, z). */
  height: number;
  /** World-space unit normal of the surface there. */
  normal: Vector3;
  /** World-space velocity of the water there (units per second): the waves' orbital motion (ADR 0663). */
  velocity: Vector3;
  /** Crest-to-trough height the waves reach there, in world units (twice their summed amplitudes, after shoaling). */
  waveHeight: number;
  /** 0–1: how much the waves break there, where a baked depth map makes them shoal (ADR 0663); 0 in deep water. */
  breaking: number;
}

/**
 * The water clock (ADR 0072): the World's scaled time, or in a networked World the server tick
 * (`Time.network.serverTick / tickRate`, plus the progress to the next fixed step), so a server and
 * its clients see the same waves.
 */
export function waterTime(world: World): number {
  const net = world.time.network;
  if (net && net.tickRate > 0) return (net.serverTick + world.time.fixedAlpha) / net.tickRate;
  return world.time.time;
}

/**
 * A moving water surface: a square grid of `size` world units centred on its node, in the node's
 * XZ plane, displaced by up to 8 Gerstner waves. `sample(x, z)` (and `Water.sample`) returns the
 * height and normal of the drawn surface, for buoyancy and gameplay.
 *
 * Keep the node level (turn it about Y only): sampling assumes the water's up is the world's.
 */
@component("engine.WaterSurface")
export class WaterSurface extends Component {
  /** Side of the square grid, in the node's local units. */
  @field(Number) size = 100;
  /** Vertices per side (2–1024). Quality tiers with the "low" shader level use half. */
  @field(Number) resolution = 128;
  /** Up to 8 waves: `direction` (degrees, 0 = +X), `wavelength`, `steepness` 0–1, `speed` (0: deep-water speed; negative: backward). */
  @field([PlainObject]) waves: WaterWave[] = WATER_PRESET.map((w) => ({ ...w }));
  /** Multiplies every wave's amplitude; raise it at runtime for a storm. */
  @field(Number) waveScale = 1;
  /** Colour looking straight down into the water and in troughs. */
  @field(Color) deepColor = Color.from("#0b3a5a");
  /** Colour at grazing angles and on crests. */
  @field(Color) shallowColor = Color.from("#2a8c9a");
  @field(Color) foamColor = Color.from("#f2f6f7");
  /** 0 (none) to 1: how readily foam forms where crests fold. */
  @field(Number) foamAmount = 0.5;
  /** Strength of the scrolling ripple normals on top of the waves (0 = none). */
  @field(Number) normalDetail = 0.5;
  @field(Number) roughness = 0.08;
  /** Below 1 the surface is drawn transparent. */
  @field(Number) opacity = 1;
  /** Strength of the Fresnel reflection of the environment (0–1). */
  @field(Number) reflectivity = 0.5;
  /**
   * How much the water reacts to what is in it (ADR 0663 §4): the wake field around the camera that `WaterWake` hulls
   * and moving bodies press into, splash and impact spray, and contact foam. "auto" follows the graphics tier's water
   * quality; "low", "medium" and "high" fix it; "off" turns them all off. The World's first enabled surface decides it
   * for every surface. Shoaling and shore foam from `depthMap` don't follow it: buoyancy mustn't change with settings.
   * (Replaces ADR 0459's `wakeMode`; older scenes load "off" as "off" and its other values as "auto".)
   */
  @field(String, { choices: WATER_INTERACTIONS }) interaction: WaterInteraction = "auto";
  /**
   * Draw wakes beyond the field as trails along their sterns' paths (ADR 0459's far LOD; how many: the water quality's
   * `farWakes`). Off, wakes end at the field's edge. The World's first enabled surface decides it, as with `interaction`.
   */
  @field(Boolean) farWakes = true;
  /**
   * The baked shore map (ADR 0663 §2, asset kind "waterDepth"): the depth to the ground and the distance to the shore
   * over the surface, and the wall points waves throw spray off. It makes waves shoal and break into surf, lays foam
   * along shores and makes wake ripples bounce off walls. Made by the inspector's "Bake shoreline"; empty: open water.
   */
  @field(AssetRef, { kind: "waterDepth" }) depthMap = "";
  /** Texels per side of the shore map when it is baked (ADR 0663 §2). */
  @field(Number) shoreResolution = 256;
  /**
   * Depth (m) over which the waves fade out to nothing at the shore line (ADR 0755), like Unreal's water "wave
   * attenuation" depth. With `depthMap`, the waves near shore are capped at breaking as a whole and fade over the last
   * this many metres, so troughs never dip below the sand and crests don't run through it. 0: no fade (the cap only).
   */
  @field(Number) waveMaskDepth = WAVE_MASK_DEPTH;
  /**
   * How high (m above rest level, at `waveScale` 1) each wave runs up the shore before it drains back (ADR 0765): with
   * `depthMap`, the water near shores rises and falls with the arrival of the largest wave's crests, a fast run-up and
   * a slower backwash, so the waterline advances up the beach and retreats (on a 1:25 beach 0.2 m is about 5 m). It
   * scales with `waveScale`; buoyancy floats on it. 0: the waterline stays put.
   */
  @field(Number) swash = SWASH_HEIGHT;
  /**
   * Foam along the shore line, out to this many metres from it (ADR 0663 §2; 0: none). Needs `depthMap`. With a
   * run-up (`swash` above 0) it is the breaking waves' foam instead, coming in with each wave out to this many metres
   * and riding up the beach with the sheet (ADR 0772).
   */
  @field(Number) shoreFoam = 1.5;
  /**
   * Foam where things not in the shore map (hulls, moving bodies) meet the water, within this many metres of the
   * scene's depth (ADR 0663 §2; 0: none). Medium and high water quality only.
   */
  @field(Number) contactFoam = 0.4;
  /** The particle effect played where something falls into the water (ADR 0663 §3); empty: the engine's own splash. */
  @field(AssetRef, { kind: "particles" }) splashEffect = "";
  /** The particle effect played where waves strike a wall or a hull (ADR 0663 §3); empty: the engine's own spray. */
  @field(AssetRef, { kind: "particles" }) impactEffect = "";

  private readonly packed: PackedWaves = createPackedWaves();
  /** What `packed` was made from: time, waveScale, wave count, then 4 numbers per wave. */
  private readonly packedFrom = new Float64Array(3 + MAX_WAVES * 4).fill(NaN);
  /** The waves `packed` was last made from, cleaned: made again only when a wave changes, not each frame's time. */
  private cleaned: WaterWave[] = [];
  /** The `waveMaskDepth` `packed.maskDepth` was cleaned from. */
  private readonly maskFrom = new Float64Array(1).fill(NaN);

  /** @internal The waves packed at `time` (shared with the renderer so both draw from the same numbers). */
  _pack(time: number): PackedWaves {
    PACK_AT.time = time;
    return this._packAt(PACK_AT);
  }

  /**
   * @internal `_pack` at `at.time`: a sampler packs for every sample, and a number handed across a call is boxed, so it
   * hands the time in a field.
   */
  _packAt(at: { readonly time: number }): PackedWaves {
    const time = at.time;
    const raw = Array.isArray(this.waves) ? this.waves : [];
    const n = Math.min(raw.length, MAX_WAVES);
    const from = this.packedFrom;
    let sameWaves = from[2] === n;
    for (let i = 0; sameWaves && i < n; i++) {
      const w = raw[i] as Partial<WaterWave> | null;
      sameWaves = from[3 + i * 4] === w?.direction && from[4 + i * 4] === w?.wavelength && from[5 + i * 4] === w?.steepness && from[6 + i * 4] === w?.speed;
    }
    const same = sameWaves && from[0] === time && from[1] === this.waveScale;
    if (!same) {
      if (!sameWaves) this.cleaned = cleanWaves(raw);
      packWaves(this.cleaned, this.waveScale, time, this.packed);
      from.fill(NaN);
      from[0] = time;
      from[1] = this.waveScale;
      from[2] = n;
      for (let i = 0; i < n; i++) {
        const w = raw[i] as Partial<WaterWave> | null;
        from[3 + i * 4] = w?.direction ?? NaN;
        from[4 + i * 4] = w?.wavelength ?? NaN;
        from[5 + i * 4] = w?.steepness ?? NaN;
        from[6 + i * 4] = w?.speed ?? NaN;
      }
    }
    // Cleaned only when it changes: `_pack` runs for every sample, and a number a call returns is boxed.
    const mask = this.waveMaskDepth;
    if (mask !== this.maskFrom[0]) {
      this.maskFrom[0] = mask;
      this.packed.maskDepth = cleanMaskDepth(mask);
    }
    return this.packed;
  }

  /**
   * The surface's height and normal at world (x, z), at the water clock's current time: the same
   * waves, `waveScale` and time the renderer draws, with the waves' sideways motion undone. The
   * waves continue past the edge of the drawn grid.
   */
  sample(x: number, z: number): WaterSample {
    return sampleSurface(this, x, z, waterTime(this._world));
  }

  override _onDetach(): void {
    this._world.render?.release(this);
  }
}

const depthScratch: DepthMapSample = { depth: 0.5, shore: 0.5, gx: 0.5, gz: 0.5 };
let depthSource: WaterDepthMap | null = null;
/** The depth and shore distance under a rest position, from the map being sampled (`depthSource`), as `sampleWavesInto` asks. */
const depthLookup: WaveDepthLookup = {
  px: 0.5,
  pz: 0.5,
  depth: 0.5,
  shore: 0.5,
  at() {
    sampleDepthMapAt(depthSource!, this, depthScratch);
    this.depth = depthScratch.depth;
    this.shore = depthScratch.shore;
  },
};
/** The local sample `sampleSurfaceInto` works in. */
const local: LocalWaterSample = { height: 0.5, nx: 0.5, ny: 0.5, nz: 0.5, px: 0.5, pz: 0.5, vx: 0.5, vy: 0.5, vz: 0.5, waveHeight: 0.5, breaking: 0.5, depth: 0.5 };

const siteScratch: ShoreSite = { depth: 0, shore: 0, sx: 0, sz: 0 };
const swashScratch: SwashResult = { level: 0, rate: 0 };
const swashUniformScratch = [0, 0, 0, 0];

/** The run-up (ADR 0765) at local rest position (`local.px`, `local.pz`), as the shader raises the vertex there; 0 without a map. */
function runUp(surface: WaterSurface, packed: PackedWaves, map: WaterDepthMap | null): SwashResult {
  swashScratch.level = swashScratch.rate = 0;
  if (!map) return swashScratch;
  const uniform = swashUniformOf(packed, surface, swashUniformScratch);
  if (!(uniform[0] > 0)) return swashScratch;
  return swashLevelAt(packed, uniform, local, sampleShoreSiteAt(map, local, siteScratch), swashScratch);
}

/**
 * @internal `surface.sample` at an explicit water time. With a depth map loaded (`setSurfaceDepthMap`), the waves are
 * shoaled over its depth and kept off its shore (ADR 0755) and the water runs up the shore (ADR 0765), as the shader
 * does, so buoyancy floats on the drawn surf.
 */
export function sampleSurface(surface: WaterSurface, x: number, z: number, time: number): WaterSample {
  const s = sampleSurfaceInto(surface, { x, z, time }, flatSample());
  return { height: s.height, normal: new Vector3(s.nx, s.ny, s.nz), velocity: new Vector3(s.vx, s.vy, s.vz), waveHeight: s.waveHeight, breaking: s.breaking };
}

/**
 * @internal `WaterSample` with its vectors as numbers: what `sampleSurfaceInto` writes (a `Vector3`'s setter and getters
 * are calls, and a number handed across one is boxed).
 */
export interface FlatWaterSample {
  height: number;
  nx: number;
  ny: number;
  nz: number;
  vx: number;
  vy: number;
  vz: number;
  waveHeight: number;
  breaking: number;
}

/** @internal A `FlatWaterSample` to reuse. */
export function flatSample(): FlatWaterSample {
  return { height: 0.5, nx: 0.5, ny: 0.5, nz: 0.5, vx: 0.5, vy: 0.5, vz: 0.5, waveHeight: 0.5, breaking: 0.5 };
}

/** @internal Where and when `sampleSurfaceInto` samples (world x, z; water time). */
export interface SurfaceQuery {
  x: number;
  z: number;
  time: number;
}

/**
 * @internal `sampleSurface` written into `out` (its vectors as numbers), asked through `query`: a sampler called many
 * times a frame (impacts, splashes, buoyancy) allocates nothing. Numbers go in and out through records, since V8 boxes
 * one handed across a call it doesn't inline.
 */
export function sampleSurfaceInto(surface: WaterSurface, query: SurfaceQuery, out: FlatWaterSample): FlatWaterSample {
  const packed = surface._packAt(query);
  const map = surfaceDepthMap(surface);
  depthSource = map;
  const lookup = map ? depthLookup : null;
  const node = surface.node;
  if (!node.transform) {
    local.px = query.x;
    local.pz = query.z;
    const s = sampleWavesInto(packed, 6, lookup, local);
    const run = runUp(surface, packed, map);
    out.height = s.height + run.level;
    out.nx = s.nx;
    out.ny = s.ny;
    out.nz = s.nz;
    out.vx = s.vx;
    out.vy = s.vy + run.rate;
    out.vz = s.vz;
    out.waveHeight = s.waveHeight;
    out.breaking = s.breaking;
    return out;
  }
  const e = node.entity;
  const m = surface._world.worldMatrix(e);
  const o = e * 16;
  // World XZ to local XZ through the matrix's horizontal part (the node is level).
  const a = m[o], b = m[o + 8], c = m[o + 2], d = m[o + 10];
  const det = a * d - b * c;
  const rx = query.x - m[o + 12], rz = query.z - m[o + 14];
  const lx = det ? (d * rx - b * rz) / det : rx;
  const lz = det ? (-c * rx + a * rz) / det : rz;
  local.px = lx;
  local.pz = lz;
  const s = sampleWavesInto(packed, 6, lookup, local);
  const run = runUp(surface, packed, map);
  const ly = s.height + run.level, lvy = s.vy + run.rate;
  const height = m[o + 1] * lx + m[o + 5] * ly + m[o + 9] * lz + m[o + 13];
  // Normals transform by the cofactor matrix (the inverse transpose up to scale).
  const c0x = m[o + 5] * m[o + 10] - m[o + 6] * m[o + 9], c0y = m[o + 6] * m[o + 8] - m[o + 4] * m[o + 10], c0z = m[o + 4] * m[o + 9] - m[o + 5] * m[o + 8];
  const c1x = m[o + 9] * m[o + 2] - m[o + 10] * m[o + 1], c1y = m[o + 10] * m[o] - m[o + 8] * m[o + 2], c1z = m[o + 8] * m[o + 1] - m[o + 9] * m[o];
  const c2x = m[o + 1] * m[o + 6] - m[o + 2] * m[o + 5], c2y = m[o + 2] * m[o + 4] - m[o] * m[o + 6], c2z = m[o] * m[o + 5] - m[o + 1] * m[o + 4];
  let nx = c0x * s.nx + c1x * s.ny + c2x * s.nz;
  let ny = c0y * s.nx + c1y * s.ny + c2y * s.nz;
  let nz = c0z * s.nx + c1z * s.ny + c2z * s.nz;
  const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  const sign = ny < 0 ? -1 : 1; // a mirrored node still faces up
  nx = (nx / len) * sign; ny = (ny / len) * sign; nz = (nz / len) * sign;
  // Velocities are directions: the matrix's linear part.
  out.vx = m[o] * s.vx + m[o + 4] * lvy + m[o + 8] * s.vz;
  out.vy = m[o + 1] * s.vx + m[o + 5] * lvy + m[o + 9] * s.vz;
  out.vz = m[o + 2] * s.vx + m[o + 6] * lvy + m[o + 10] * s.vz;
  out.height = height;
  out.nx = nx;
  out.ny = ny;
  out.nz = nz;
  out.waveHeight = Math.abs(m[o + 5]) * s.waveHeight;
  out.breaking = s.breaking;
  return out;
}

/** Water queries for the current World (ADR 0072). */
export class Water {
  /** The World's first enabled WaterSurface, or null. */
  static get surface(): WaterSurface | null {
    return firstSurface(World.require());
  }

  /** The water clock of the current World, in seconds: what the waves are drawn and sampled at. */
  static get time(): number {
    return waterTime(World.require());
  }

  /** The height and normal of the World's first enabled WaterSurface at world (x, z); null without one. */
  static sample(x: number, z: number): WaterSample | null {
    return Water.surface?.sample(x, z) ?? null;
  }
}

/** @internal The World's first enabled WaterSurface. */
export function firstSurface(world: World): WaterSurface | null {
  for (const s of world._componentsOfType(WaterSurface)) if (s.isActiveAndEnabled) return s;
  return null;
}
