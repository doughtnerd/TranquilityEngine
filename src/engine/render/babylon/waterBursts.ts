// Internal (ADR 0663 §3, 0153, 0057): plays the water's one-shot particle bursts, entry splashes and impact spray, on
// the Babylon backend. Each frame it takes the World's bursts (`takeWaterBursts`, laid in late update by the Water
// plugin's `water.Events`) and plays each through an effect player (`effectPlayer.ts`, the one thing that builds a
// particle effect) at the burst's point:
// - which effect: the surface's `splashEffect` / `impactEffect` asset, or, when empty (or naming the built-in ref),
//   the engine's own (`render/water/effects/*.particles.json`, shipped inside this module);
// - oriented: a splash's +Y is up; an impact's +Y leans `IMPACT_TILT` from up out along the obstacle's normal and its
//   X runs along the wall;
// - scaled by the burst's `size`: the matrix by `√size` (the emitters' spread and the particles' speed, so taller
//   spray), the emission by `size` (count), and an effect's number property `burstSize` by `√size` (the engine's
//   effects multiply their start sizes by it), each within caps; and the emission by the tier's particle budget
//   (`PARTICLE_SCALE`, ADR 0057), as every ParticleSystem is.
// Players are pooled per effect and reused once their burst has died out, so a storm firing dozens of impacts a second
// builds no new players after the first few; at most `MAX_BURSTS` play at once (`MAX_PER_EFFECT` of one effect), and
// a burst over the cap is dropped. Before that, each burst asks its effect type (ADR 0671: the effect's own
// `settings.effectType`, else the built-in burst type) at the tier's particle quality whether it may start: one further
// from the active camera than the level's `maxDistance`, or past its `maxInstances` playing, is culled at spawn
// (`admit`), and the level's spawn scale multiplies its emission. Babylon types stay inside this folder (ADR 0010).
import type { ParticleQuality } from "../../core/graphics";
import type { World } from "../../core/World";
import { BURST_EFFECT_TYPE, effectTypeLevel, effectTypeResolver, type EffectType } from "../../scene/effectType";
import { admit } from "../particles/scalability";
import { Assets } from "../../scene/Assets";
import { normalizeAssetPath } from "../../scene/assetPath";
import type { ParticleProgram } from "../../scene/particleCompile";
import { takeWaterBursts, type WaterBurst } from "../water/waterEvents";
import impactEffect from "../water/effects/impact.particles.json";
import splashEffect from "../water/effects/splash.particles.json";
import { EffectPlayer, EffectResources, type EffectHost } from "./effectPlayer";
import { OriginFollower, renderSpace, type RenderOriginFrame } from "../renderOrigin";

/** The engine's own splash and impact effects, as `splashEffect`/`impactEffect` may also name them. */
export const WATER_SPLASH_EFFECT = "builtin:water/splash.particles.json";
export const WATER_IMPACT_EFFECT = "builtin:water/impact.particles.json";

/** Most bursts playing at once, and of one effect. */
const MAX_BURSTS = 32;
const MAX_PER_EFFECT = 24;
/** Caps on how a burst's size scales it: the matrix (spread, speed), the emission (count), the start size. */
const SPEED_SCALE: readonly [number, number] = [0.6, 1.6];
const COUNT_SCALE: readonly [number, number] = [0.25, 3];
const SIZE_SCALE: readonly [number, number] = [0.6, 1.8];
/** How far an impact's spray leans from straight up out along the normal (radians). */
const IMPACT_TILT = (35 * Math.PI) / 180;

/** What the bursts need from the renderer: an effect host plus the tier's particle budget. */
export interface WaterBurstHost extends EffectHost {
  /** The quality tier's particle scale (`PARTICLE_SCALE[Graphics.tier.particles]`). */
  tierScale(): number;
  /** The quality tier's particle quality (`Graphics.tier.particles`): the effect type level the bursts read (ADR 0671). Optional: "high". */
  particleQuality?(): ParticleQuality;
  /** Logs a warning once per key. Optional: the console otherwise. */
  warnOnce?(key: string, message: string): void;
}

/** What is playing (`RenderDiagnostics.features.water.bursts`). */
export interface WaterBurstStats {
  /** Bursts alive now, and players built (pooled, alive or not). */
  playing: number;
  pooled: number;
  /** Particles alive across them. */
  particles: number;
  /** Bursts started since the feature was made, and dropped over the caps (or while an effect couldn't be built). */
  started: number;
  dropped: number;
  /** Bursts their effect types culled at spawn (ADR 0671) since the feature was made: too far from the camera, or past the type's instance cap. */
  culled: { distance: number; instances: number };
  /** Bursts alive now, by effect (`builtin:water/…` or the asset path). */
  byEffect: Record<string, number>;
}

interface Burst {
  player: EffectPlayer;
  /** Its world matrix at the burst's point (world space, doubles), and that matrix in render space (each step). */
  matrix: Float64Array;
  drawn: Float64Array;
  playing: boolean;
}

interface Pool {
  raw: unknown;
  program: ParticleProgram | null;
  /** The effect type its bursts play under (ADR 0671). */
  type: string;
  bursts: Burst[];
}

const clamp = (v: number, [lo, hi]: readonly [number, number]) => (Number.isFinite(v) ? Math.min(Math.max(v, lo), hi) : lo);

/** @internal The water's particle bursts on one scene (see the module comment). */
export class WaterBursts {
  private readonly resources: EffectResources;
  private readonly pools = new Map<string, Pool>();
  private started = 0;
  private dropped = 0;
  private readonly culled = { distance: 0, instances: 0 };
  /** Effect type references read as types (ADR 0671). */
  private readonly effectType: (ref: string) => EffectType;
  /** The render origin bursts are placed relative to (ADR 0786 §3.2): bursts are world points, drawing is render space. */
  private readonly origin = new OriginFollower();

  constructor(private readonly host: WaterBurstHost) {
    this.resources = new EffectResources(host, host.warnOnce ? (m) => host.warnOnce!(`waterBurst|${m}`, m) : undefined);
    this.effectType = effectTypeResolver((ref) => Assets.json(ref), (key, message) => this.resources.warnOnce(key, message));
  }

  /** Plays `world`'s bursts for this frame and steps every burst alive by the World's frame time. */
  sync(world: World): void {
    const dt = world.time.deltaTime;
    const o = this.origin;
    // A rebase: the bursts playing keep their world-space particles where they are (their matrices follow below).
    if (o.follow(renderSpace(world).frame)) {
      for (const pool of this.pools.values()) for (const burst of pool.bursts) if (burst.playing) burst.player.rebase(o.dx, o.dy, o.dz);
    }
    const f = renderSpace(world).frame;
    for (const b of takeWaterBursts(world)) this.play(b, f);
    for (const pool of this.pools.values()) {
      for (const burst of pool.bursts) {
        if (!burst.playing) continue;
        const m = burst.matrix, d = burst.drawn;
        for (let i = 0; i < 12; i++) d[i] = m[i]!;
        d[12] = m[12]! - f.x;
        d[13] = m[13]! - f.y;
        d[14] = m[14]! - f.z;
        d[15] = 1;
        burst.player.step(dt, d);
        if (!burst.player.alive) burst.playing = false;
      }
    }
  }

  /** What is playing. */
  state(): WaterBurstStats {
    let playing = 0, pooled = 0, particles = 0;
    const byEffect: Record<string, number> = {};
    for (const [ref, pool] of this.pools) {
      for (const b of pool.bursts) {
        pooled++;
        if (!b.playing) continue;
        playing++;
        particles += b.player.count;
        byEffect[ref] = (byEffect[ref] ?? 0) + 1;
      }
    }
    return { playing, pooled, particles, started: this.started, dropped: this.dropped, culled: { ...this.culled }, byEffect };
  }

  dispose(): void {
    for (const pool of this.pools.values()) for (const b of pool.bursts) b.player.dispose();
    this.pools.clear();
    this.resources.dispose();
  }

  private play(b: WaterBurst, origin: RenderOriginFrame): void {
    const ref = effectRef(b);
    const pool = this.pool(ref);
    if (!pool.program) {
      this.dropped++;
      return;
    }
    // Its effect type's say (ADR 0671): culled at spawn when too far or past the type's instance cap.
    const level = effectTypeLevel(this.effectType(pool.type), this.host.particleQuality?.() ?? "high");
    const at = this.resources.cameraPosition();
    // The camera is in render space, the burst a world point.
    const verdict = admit(level, at ? Math.hypot(b.x - origin.x - at.x, b.y - origin.y - at.y, b.z - origin.z - at.z) : 0, this.playingOfType(pool.type));
    if (!verdict.run) {
      if (verdict.reason !== "offscreen") this.culled[verdict.reason]++;
      return;
    }
    let burst = pool.bursts.find((x) => !x.playing);
    if (!burst) {
      if (pool.bursts.length >= MAX_PER_EFFECT || this.playing() >= MAX_BURSTS) {
        this.dropped++;
        return;
      }
      burst = { player: new EffectPlayer(this.resources, pool.program, { name: `waterBurst:${ref}:${pool.bursts.length}`, state: "stopped" }), matrix: new Float64Array(16), drawn: new Float64Array(16), playing: false };
      pool.bursts.push(burst);
    } else if (this.playing() >= MAX_BURSTS) {
      this.dropped++;
      return;
    }
    const player = burst.player;
    if (!player.build()) {
      this.dropped++; // a texture or model it draws with is still loading
      return;
    }
    const size = Math.max(0, b.size);
    burstMatrix(b, clamp(Math.sqrt(size), SPEED_SCALE), burst.matrix);
    player.scale = this.host.tierScale() * clamp(size, COUNT_SCALE) * verdict.spawnScale;
    player.setOverrides({ burstSize: clamp(Math.sqrt(size), SIZE_SCALE) });
    player.restart();
    burst.playing = true;
    this.started++;
  }

  /** Bursts playing under effect type `type`. */
  private playingOfType(type: string): number {
    let n = 0;
    for (const pool of this.pools.values()) if (pool.type === type) for (const b of pool.bursts) if (b.playing) n++;
    return n;
  }

  private playing(): number {
    let n = 0;
    for (const pool of this.pools.values()) for (const b of pool.bursts) if (b.playing) n++;
    return n;
  }

  /** The pool for `ref`, its effect (re)compiled when the asset's JSON changed (its players then rebuilt). */
  private pool(ref: string): Pool {
    const raw = effectJSON(ref);
    let pool = this.pools.get(ref);
    if (pool && pool.raw === raw) return pool;
    if (pool) for (const b of pool.bursts) b.player.dispose();
    let program: ParticleProgram | null = null;
    if (raw === undefined) this.resources.warnOnce(`missing|${ref}`, `water: particle effect "${ref}" isn't in the project; its bursts don't play.`);
    else program = this.resources.compile(raw, ref)?.program ?? null;
    pool = { raw, program, type: program?.effectType || BURST_EFFECT_TYPE, bursts: [] };
    this.pools.set(ref, pool);
    return pool;
  }
}

/** The effect a burst plays: the surface's asset, or the engine's own when the field is empty or names it. */
function effectRef(b: WaterBurst): string {
  const builtin = b.kind === "splash" ? WATER_SPLASH_EFFECT : WATER_IMPACT_EFFECT;
  if (!b.effect || b.effect === WATER_SPLASH_EFFECT || b.effect === WATER_IMPACT_EFFECT) return b.effect || builtin;
  return normalizeAssetPath(b.effect);
}

/** An effect's JSON: the engine's own, or the project asset's (its identity changes when the file does); undefined when missing. */
function effectJSON(ref: string): unknown {
  if (ref === WATER_SPLASH_EFFECT) return splashEffect;
  if (ref === WATER_IMPACT_EFFECT) return impactEffect;
  try {
    return Assets.has(ref) ? Assets.json(ref) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A burst's world matrix (column-major) at its point, scaled by `scale`: a splash upright; an impact with +Y leaning
 * out along the normal and X along the wall (Z = X × Y).
 */
function burstMatrix(b: WaterBurst, scale: number, out: Float64Array): void {
  let xx = 1, xy = 0, xz = 0, yx = 0, yy = 1, yz = 0, zx = 0, zy = 0, zz = 1;
  const len = Math.hypot(b.nx, b.nz);
  if (b.kind === "impact" && len > 0) {
    const nx = b.nx / len, nz = b.nz / len;
    const s = Math.sin(IMPACT_TILT), c = Math.cos(IMPACT_TILT);
    yx = nx * s; yy = c; yz = nz * s;
    // Along the wall: the normal turned a quarter about up.
    xx = -nz; xy = 0; xz = nx;
    // Z = X × Y.
    zx = xy * yz - xz * yy; zy = xz * yx - xx * yz; zz = xx * yy - xy * yx;
  }
  out[0] = xx * scale; out[1] = xy * scale; out[2] = xz * scale; out[3] = 0;
  out[4] = yx * scale; out[5] = yy * scale; out[6] = yz * scale; out[7] = 0;
  out[8] = zx * scale; out[9] = zy * scale; out[10] = zz * scale; out[11] = 0;
  out[12] = b.x; out[13] = b.y; out[14] = b.z; out[15] = 1;
}
