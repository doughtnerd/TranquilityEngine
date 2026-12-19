/**
 * Sky maths shared by the renderer, the editor and tests (ADR 0112): where the sun and moon are for a
 * time of day, latitude and date; the light they cast through the atmosphere; the star field's
 * rotation; and when a baked sky is stale. Pure functions, no renderer types.
 *
 * World axes (left-handed, ADR 0164): Y up, +Z north (before `northOffset`), +X east, so an unrotated
 * camera, looking along +Z, faces north.
 */
import { hexToLinear, skyUnitScale, type SkySettings } from "./skyFormat";

export type Vec3 = [number, number, number];

const RAD = Math.PI / 180;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** Hermite smoothstep of `x` from `a` to `b`, clamped to 0..1 (the sky shader's `smoothstep`). */
export const smoothstep = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** A unit vector towards a point `elevation` degrees up and `azimuth` degrees clockwise from north. */
export function directionFromAngles(elevation: number, azimuth: number, northOffset = 0): Vec3 {
  const el = elevation * RAD;
  const az = (azimuth + northOffset) * RAD;
  return [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
}

/** The elevation and azimuth (degrees, 0–360) `directionFromAngles` makes the unit direction `d` from. */
export function anglesFromDirection(d: readonly number[], northOffset = 0): { elevation: number; azimuth: number } {
  const azimuth = Math.atan2(d[0]!, d[2]!) / RAD - northOffset;
  return { elevation: sunElevation(d), azimuth: ((azimuth % 360) + 360) % 360 };
}

/** `sky` turned `degrees` clockwise about the vertical, sun, moon and stars together (added to its north offset). */
export function turnSky(sky: SkySettings, degrees: number): SkySettings {
  return degrees ? { ...sky, sun: { ...sky.sun, northOffset: sky.sun.northOffset + degrees } } : sky;
}

/** The sun's declination in degrees on a day of the year. */
export function solarDeclination(dayOfYear: number): number {
  return -23.44 * Math.cos((2 * Math.PI * (dayOfYear + 10)) / 365);
}

/**
 * Elevation and azimuth (degrees) of a body at `declination`, seen from `latitude`, `hourAngle`
 * degrees past its highest point (negative before it).
 */
export function horizontalAngles(latitude: number, declination: number, hourAngle: number): { elevation: number; azimuth: number } {
  const phi = latitude * RAD;
  const dec = declination * RAD;
  const h = hourAngle * RAD;
  const sinEl = Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(h);
  const elevation = Math.asin(clamp(sinEl, -1, 1)) / RAD;
  // Azimuth from south, then from north (clockwise seen from above).
  const fromSouth = Math.atan2(Math.sin(h), Math.cos(h) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi)) / RAD;
  const azimuth = (((fromSouth + 180) % 360) + 360) % 360;
  return { elevation, azimuth };
}

/** The sun's elevation and azimuth for a sky's settings at `timeOfDay` (hours). */
export function sunAngles(sky: SkySettings, timeOfDay = sky.sun.timeOfDay): { elevation: number; azimuth: number } {
  const s = sky.sun;
  if (s.placement === "manual") return { elevation: s.elevation, azimuth: s.azimuth };
  return horizontalAngles(s.latitude, solarDeclination(s.dayOfYear), 15 * (timeOfDay - 12));
}

/** The length of a lunar month in days. */
export const SYNODIC_MONTH = 29.530588;

/** The moon's phase, 0–1 (0 new, 0.5 full). */
export function moonPhase(sky: SkySettings): number {
  if (!sky.moon.autoPhase) return sky.moon.phase;
  const p = (sky.sun.dayOfYear + 8) / SYNODIC_MONTH;
  return p - Math.floor(p);
}

/**
 * The moon's elevation and azimuth: it trails the sun by `phase` of a day (opposite it when full),
 * with its declination mirrored from the sun's as it goes round. In manual placement it sits opposite
 * the sun's azimuth, rotated by the phase.
 */
export function moonAngles(sky: SkySettings, timeOfDay = sky.sun.timeOfDay): { elevation: number; azimuth: number } {
  const p = moonPhase(sky);
  const s = sky.sun;
  if (s.placement === "manual") {
    const sun = sunAngles(sky, timeOfDay);
    return { elevation: -sun.elevation * Math.cos(2 * Math.PI * (p - 0.5)) + 0.0001, azimuth: sun.azimuth + 360 * p };
  }
  const dec = solarDeclination(s.dayOfYear) * Math.cos(2 * Math.PI * p);
  return horizontalAngles(s.latitude, dec, 15 * (timeOfDay - 12) - 360 * p);
}

/** Unit vectors towards the sun and the moon. */
export function bodyDirections(sky: SkySettings, timeOfDay = sky.sun.timeOfDay): { sun: Vec3; moon: Vec3 } {
  const sun = sunAngles(sky, timeOfDay);
  const moon = moonAngles(sky, timeOfDay);
  return { sun: directionFromAngles(sun.elevation, sun.azimuth, sky.sun.northOffset), moon: directionFromAngles(moon.elevation, moon.azimuth, sky.sun.northOffset) };
}

// --- Atmosphere --------------------------------------------------------------------------------------

/** Atmosphere constants shared with the sky shader (metres, per metre). */
export const ATMOSPHERE = {
  earthRadius: 6371e3,
  atmosphereRadius: 6471e3,
  viewerHeight: 1000,
  rayleigh: [5.5e-6, 13.0e-6, 22.4e-6] as Vec3,
  rayleighHeight: 8e3,
  mie: 21e-6,
  mieHeight: 1.2e3,
  /** Mie extinction over its scattering (aerosols absorb a little). */
  mieExtinction: 1.1,
  /** ADR 0727: ozone's absorption (no scattering) at the peak of its layer, as Bruneton's and Unreal's. */
  ozone: [0.65e-6, 1.881e-6, 0.085e-6] as Vec3,
  /** The ozone layer's tent profile: densest at 25 km, falling to nothing 15 km above and below. */
  ozoneCenter: 25e3,
  ozoneHalfWidth: 15e3,
} as const;

/** The ozone layer's density (0–1) at `height` metres above the ground: a tent centred on 25 km, 30 km wide. */
export const ozoneDensity = (height: number): number => Math.max(0, 1 - Math.abs(height - ATMOSPHERE.ozoneCenter) / ATMOSPHERE.ozoneHalfWidth);

/**
 * The air a sky's atmosphere integral uses (ADR 0727): its Rayleigh and Mie scales, the ozone layer's scale and
 * whether multiple scattering is added (both 1 with physical units only, so artistic skies keep their look), and the
 * ground's albedo (linear), which bounces light into the multiple scattering.
 */
export interface AtmosphereMedium {
  rayleigh: number;
  mie: number;
  ozone: number;
  multipleScattering: number;
  groundAlbedo: Vec3;
}

export function atmosphereMedium(sky: SkySettings): AtmosphereMedium {
  const physical = sky.physicalUnits ? 1 : 0;
  const g = hexToLinear(sky.atmosphere.groundColor);
  return { rayleigh: sky.atmosphere.rayleigh, mie: sky.atmosphere.mie, ozone: physical, multipleScattering: physical, groundAlbedo: [g[0]!, g[1]!, g[2]!] };
}

/**
 * How much sunlight gets through the atmosphere along a ray `elevation` degrees up from the viewer,
 * per channel (1 = all). Below the horizon the ray is held just above it (the light fades out
 * separately, see `skyLight`). `ozoneScale` (ADR 0727) scales the ozone layer's absorption (0: none).
 */
export function transmittance(elevation: number, rayleighScale = 1, mieScale = 1, ozoneScale = 0): Vec3 {
  const A = ATMOSPHERE;
  const el = Math.max(elevation, 0.5) * RAD;
  const dy = Math.sin(el);
  const dz = Math.cos(el);
  const oy = A.earthRadius + A.viewerHeight;
  // Distance to the top of the atmosphere from (0, oy) along (dz, dy).
  const b = oy * dy;
  const c = oy * oy - A.atmosphereRadius * A.atmosphereRadius;
  const t = -b + Math.sqrt(b * b - c);
  const steps = 32;
  const ds = t / steps;
  let odR = 0;
  let odM = 0;
  let odO = 0;
  for (let i = 0; i < steps; i++) {
    const s = (i + 0.5) * ds;
    const y = oy + dy * s;
    const z = dz * s;
    const h = Math.hypot(y, z) - A.earthRadius;
    odR += Math.exp(-h / A.rayleighHeight) * ds;
    odM += Math.exp(-h / A.mieHeight) * ds;
    odO += ozoneDensity(h) * ds;
  }
  const out: Vec3 = [0, 0, 0];
  for (let i = 0; i < 3; i++) out[i] = Math.exp(-(A.rayleigh[i] * rayleighScale * odR + A.mie * A.mieExtinction * mieScale * odM + A.ozone[i] * ozoneScale * odO));
  return out;
}

export interface SkyLight {
  /** Unit vector towards the light (the sun, or the moon at night). */
  direction: Vec3;
  /** Linear colour, brightest channel 1. */
  color: Vec3;
  intensity: number;
  /** Which body it is. */
  body: "sun" | "moon";
}

/** A direction's elevation above the horizon in degrees (-90..90): the sun's, from its unit direction. */
export const sunElevation = (dir: readonly number[]): number => Math.asin(clamp(dir[1]!, -1, 1)) / RAD;

/**
 * How the atmosphere tints the sun at `elevation` degrees, each channel relative to the noon sun (1 at the zenith):
 * the atmosphere's transmittance over the zenith's, or for gradient skies a warm tint near the horizon. `scale` is the
 * sun's brightness against noon. The sky shader's sun disc and the scene light both take it.
 */
function sunThrough(sky: SkySettings, elevation: number): { tint: Vec3; scale: number } {
  if (sky.mode === "atmosphere") {
    const air = atmosphereMedium(sky);
    const t = transmittance(elevation, air.rayleigh, air.mie, air.ozone);
    const t0 = transmittance(90, air.rayleigh, air.mie, air.ozone);
    return { tint: [t[0] / t0[0], t[1] / t0[1], t[2] / t0[2]], scale: (t[0] + t[1] + t[2]) / (t0[0] + t0[1] + t0[2]) };
  }
  const warm = 1 - smoothstep(0, 20, elevation);
  return { tint: [1, 1 - 0.3 * warm, 1 - 0.6 * warm], scale: 0.4 + 0.6 * smoothstep(0, 30, elevation) };
}

/** The sun's tint at `elevation` degrees, each channel relative to the noon sun (see {@link sunThrough}). */
export const sunTint = (sky: SkySettings, elevation: number): Vec3 => sunThrough(sky, elevation).tint;

/** The sky shader's sunlight in a sky without physical units: a clear noon zenith comes out near 0.4 (linear). */
const ARTISTIC_SUN_RADIANCE = 30;

/**
 * The sunlight the sky's atmosphere integral scatters (its `sunTint` w), in the sky's units. With physical units
 * (ADR 0721) it is the sun above the atmosphere that, through the noon zenith's transmittance, gives the scene light's
 * `sunIntensity`: one solar illuminance lights both the sky and the scene, as in HDRP and Unreal, so the sky's light
 * on the ground stands in the measured proportion to the sun's; the transmittance counts the ozone layer (ADR 0727).
 * Without physical units, the artistic constant.
 */
export function sunRadiance(sky: SkySettings): number {
  if (!sky.physicalUnits) return ARTISTIC_SUN_RADIANCE;
  const air = atmosphereMedium(sky);
  const t0 = transmittance(90, air.rayleigh, air.mie, air.ozone);
  return sky.lighting.sunIntensity / Math.max((t0[0] + t0[1] + t0[2]) / 3, 1e-3);
}

/**
 * The light the sky casts on the scene: the sun through the atmosphere, dimmed by cloud cover and
 * fading out at the horizon; the moon when it's brighter (at night). Gradient skies take the sun disc's
 * colour with a warm tint near the horizon.
 *
 * `volumetricShadow` (ADR 0689): when volumetric clouds are ray-marched, the sunlight their shadow map lets through
 * at the camera, 0–1. Volumetric layers then dim the light by it instead of by their coverage (flat layers still
 * dim by theirs). Left out, every layer dims by its coverage.
 */
export function skyLight(sky: SkySettings, timeOfDay = sky.sun.timeOfDay, volumetricShadow?: number): SkyLight {
  const { sun, moon } = bodyDirections(sky, timeOfDay);
  const sunEl = sunElevation(sun);
  const moonEl = sunElevation(moon);
  const marched = volumetricShadow !== undefined;
  const cover = sky.clouds.reduce((m, c) => (c.enabled && !(marched && c.type === "volumetric") ? Math.max(m, c.coverage * (0.4 + 0.6 * c.density)) : m), 0);
  const cloudDim = (1 - 0.75 * cover) * (marched ? Math.min(1, Math.max(0, volumetricShadow)) : 1);
  const through = sunThrough(sky, sunEl);
  const t = through.tint;
  const m = Math.max(t[0], t[1], t[2], 1e-6);
  // ADR 0721: an atmosphere's sun is its transmittance alone, per channel (intensity × colour = sunIntensity × t), as
  // HDRP and Unreal take it; the disc's colour only tints the drawn disc. A gradient sky has no transmittance: its sun
  // takes the disc's colour, brightened by its `scale`.
  let sunColor: Vec3;
  let sunScale: number;
  if (sky.mode === "atmosphere") {
    sunColor = [t[0] / m, t[1] / m, t[2] / m];
    sunScale = m;
  } else {
    const disc = hexToLinear(sky.sunDisc.color);
    sunColor = [(t[0] / m) * (0.5 + 0.5 * disc[0]), (t[1] / m) * (0.5 + 0.5 * disc[1]), (t[2] / m) * (0.5 + 0.5 * disc[2])];
    sunScale = through.scale;
  }
  const sunIntensity = sky.lighting.sunIntensity * sunScale * smoothstep(-2, 3, sunEl) * cloudDim;

  const p = moonPhase(sky);
  const lit = 0.5 * (1 - Math.cos(2 * Math.PI * p));
  const moonIntensity = sky.moon.enabled ? sky.lighting.moonIntensity * lit * smoothstep(-2, 5, moonEl) * cloudDim * (1 - smoothstep(-8, 0, sunEl)) : 0;
  const units = skyUnitScale(sky); // ADR 0686: lux with physical units
  if (moonIntensity > sunIntensity) {
    const mc = hexToLinear(sky.moon.color);
    const mm = Math.max(mc[0], mc[1], mc[2], 1e-6);
    return { direction: moon, color: [mc[0] / mm, mc[1] / mm, mc[2] / mm], intensity: moonIntensity * units, body: "moon" };
  }
  return { direction: sun, color: sunColor, intensity: sunIntensity * units, body: "sun" };
}

/**
 * The light on clouds (flat and volumetric, ADR 0112, 0689): `lit`, the direct light, follows the sky's light (the
 * sun's colour and strength by day, a faint moonlight at night); `ambient`, the sky's light from all around. Linear
 * RGB in the sky's units (before its physical scale).
 *
 * With physical units (ADR 0725) they are the sky's own: `lit` is the sun's illuminance through the atmosphere over
 * 4π (the march multiplies by the phase function × 4π, so a cloud's radiance is E · phase · transmittance), and
 * `ambient` the radiance of the sky's upper hemisphere, `skyAmbient`, read from the sky's bake as Unreal lights
 * clouds from its sky light; before the first bake, the artistic blue at the sky's scale. Without physical units, the
 * artistic values: about 0–1, a blue ambient that fades towards night.
 */
export function cloudLight(sky: SkySettings, timeOfDay = sky.sun.timeOfDay, skyAmbient?: readonly number[] | null): { lit: Vec3; ambient: Vec3 } {
  const { sun } = bodyDirections(sky, timeOfDay);
  const day = smoothstep(-6, 10, sunElevation(sun));
  if (sky.physicalUnits) {
    // The clouds' own light: no cloud cover dims it (`skyLight` dims by every layer's coverage).
    const light = skyLight({ ...sky, clouds: [] }, timeOfDay);
    const k = light.intensity / skyUnitScale(sky) / (4 * Math.PI);
    const art = sunRadiance(sky) / ARTISTIC_SUN_RADIANCE;
    return {
      lit: [light.color[0]! * k, light.color[1]! * k, light.color[2]! * k],
      ambient: skyAmbient ? [skyAmbient[0]!, skyAmbient[1]!, skyAmbient[2]!] : [(0.02 + 0.33 * day) * art, (0.025 + 0.39 * day) * art, (0.035 + 0.47 * day) * art],
    };
  }
  const light = skyLight(sky, timeOfDay);
  const sunScale = sky.lighting.sunIntensity > 0 ? light.intensity / (sky.lighting.sunIntensity * skyUnitScale(sky)) : day;
  const k = light.body === "sun" ? 0.9 * Math.min(1.5, sunScale) : 0.05;
  return {
    lit: [light.color[0]! * k, light.color[1]! * k, light.color[2]! * k],
    ambient: [0.02 + 0.33 * day, 0.025 + 0.39 * day, 0.035 + 0.47 * day],
  };
}

/**
 * The star field's rotation as a column-major 3×3 matrix taking a world direction into star-sphere
 * coordinates: the sky turns about the celestial pole (`latitude` degrees up, due north) once a
 * sidereal day, drifting about a degree a day through the year.
 */
export function starRotation(sky: SkySettings, timeOfDay = sky.sun.timeOfDay): number[] {
  const pole = directionFromAngles(sky.sun.placement === "manual" ? 50 : sky.sun.latitude, 0, sky.sun.northOffset);
  const angle = (-(timeOfDay * 15 + sky.sun.dayOfYear * 0.9856) * RAD) % (2 * Math.PI);
  // Rodrigues' rotation about the pole in star-sphere axes, which are the world's with z mirrored (so
  // the star field kept its picture when north moved from -Z to +Z, ADR 0164); then the mirror.
  const [x, y, z] = [pole[0], pole[1], -pole[2]];
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  return [t * x * x + c, t * x * y + s * z, t * x * z - s * y, t * x * y - s * z, t * y * y + c, t * y * z + s * x, -(t * x * z + s * y), -(t * y * z - s * x), -(t * z * z + c)];
}

/** The settings that change a bake, as text: everything but the time of day (and the rebake policy). */
function bakeSignature(sky: SkySettings): string {
  const { sun, lighting, ...rest } = sky;
  return JSON.stringify([rest, { ...sun, timeOfDay: 0 }, lighting.bakeSize]);
}

/** Hours between two times of day, the short way round the clock. */
export function hoursApart(a: number, b: number): number {
  const d = Math.abs((((a - b) % 24) + 24) % 24);
  return Math.min(d, 24 - d);
}

/**
 * When to rebake a sky (ADR 0112): at once the first time, then after its settings change or its time
 * of day moves `rebakeHours` from the last bake, no more often than once per `rebakeInterval` seconds.
 */
export class SkyBakeScheduler {
  private signature: string | null = null;
  private bakedTime = 0;
  private lastBake = -Infinity;
  private dirty = true;
  /** Hours the clock has run since the last bake, each step the short way round, and the time it was last seen at. */
  private travelled = 0;
  private seenTime = Number.NaN;

  /** Forget the last bake: the next `update` bakes. */
  invalidate(): void {
    this.dirty = true;
    this.lastBake = -Infinity;
  }

  /** Ask for a bake for something the settings don't hold (the World's Fog): as a settings change, no sooner than `rebakeInterval`. */
  request(): void {
    this.dirty = true;
  }

  /** Whether to bake now (`now` in seconds); counts the bake as done when it says yes. */
  update(now: number, sky: SkySettings, timeOfDay: number): boolean {
    const signature = bakeSignature(sky);
    if (signature !== this.signature) this.dirty = true;
    const hours = sky.lighting.rebakeHours;
    if (!Number.isNaN(this.seenTime)) this.travelled += hoursApart(timeOfDay, this.seenTime);
    this.seenTime = timeOfDay;
    // Up to 12 hours, how far the clock is from the bake's time; further than that the two clock times draw nearer again
    // (18 hours on is 6 hours back), so a longer threshold counts the hours the clock has run since the bake.
    const away = hours > 12 ? this.travelled : hoursApart(timeOfDay, this.bakedTime);
    const moved = sky.sun.placement === "timeOfDay" && hours > 0 && away >= hours;
    if (!this.dirty && !moved) return false;
    if (now - this.lastBake < sky.lighting.rebakeInterval) return false;
    this.signature = signature;
    this.bakedTime = timeOfDay;
    this.travelled = 0;
    this.lastBake = now;
    this.dirty = false;
    return true;
  }
}
