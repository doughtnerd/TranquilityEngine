/**
 * Whether two skies' settings say the same (CM4, task D12b): asked each frame, for a script changes a live Sky's settings
 * in place. Each value is read by its name, since a walk over an object's keys boxes every fraction it meets.
 * `sameSky.test.ts` holds it to every value of the format.
 */
import type { SkyCloudLayer, SkySettings } from "../../../sky/skyFormat";

export function sameSky(a: SkySettings, b: SkySettings): boolean {
  if (a.mode !== b.mode || a.exposure !== b.exposure || a.physicalUnits !== b.physicalUnits || a.clouds.length !== b.clouds.length) return false;
  for (let i = 0; i < a.clouds.length; i++) if (!sameLayer(a.clouds[i]!, b.clouds[i]!)) return false;
  return sameLight(a, b) && sameAir(a, b) && sameNight(a, b);
}

function sameLight({ sun: a, sunDisc: c, lighting: e }: SkySettings, { sun: b, sunDisc: d, lighting: f }: SkySettings): boolean {
  return (
    a.placement === b.placement && a.timeOfDay === b.timeOfDay && a.latitude === b.latitude && a.dayOfYear === b.dayOfYear &&
    a.northOffset === b.northOffset && a.elevation === b.elevation && a.azimuth === b.azimuth &&
    c.enabled === d.enabled && c.size === d.size && c.glow === d.glow && c.color === d.color && c.intensity === d.intensity &&
    e.driveSunLight === f.driveSunLight && e.sunIntensity === f.sunIntensity && e.moonIntensity === f.moonIntensity && e.bake === f.bake &&
    e.bakeSize === f.bakeSize && e.rebakeHours === f.rebakeHours && e.rebakeInterval === f.rebakeInterval
  );
}

function sameAir({ atmosphere: a, gradient: c, horizon: e }: SkySettings, { atmosphere: b, gradient: d, horizon: f }: SkySettings): boolean {
  return (
    a.rayleigh === b.rayleigh && a.mie === b.mie && a.mieAnisotropy === b.mieAnisotropy && a.groundColor === b.groundColor &&
    c.zenith === d.zenith && c.horizon === d.horizon && c.ground === d.ground && c.sharpness === d.sharpness &&
    e.fogBlend === f.fogBlend && e.height === f.height && e.color === f.color
  );
}

function sameNight({ moon: a, stars: c }: SkySettings, { moon: b, stars: d }: SkySettings): boolean {
  return (
    a.enabled === b.enabled && a.size === b.size && a.glow === b.glow && a.color === b.color && a.intensity === b.intensity &&
    a.autoPhase === b.autoPhase && a.phase === b.phase && a.texture === b.texture &&
    c.enabled === d.enabled && c.density === d.density && c.brightness === d.brightness && c.twinkle === d.twinkle &&
    c.milkyWay === d.milkyWay && c.milkyWayIntensity === d.milkyWayIntensity
  );
}

function sameLayer(a: SkyCloudLayer, b: SkyCloudLayer): boolean {
  return (
    a.enabled === b.enabled && a.type === b.type && a.coverage === b.coverage && a.density === b.density && a.scale === b.scale &&
    a.speed === b.speed && a.direction === b.direction && a.altitude === b.altitude && a.bottom === b.bottom && a.top === b.top &&
    a.cloudType === b.cloudType && a.color === b.color
  );
}
