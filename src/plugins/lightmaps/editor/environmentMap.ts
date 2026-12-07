/**
 * The sky a lightmap bake sees (ADR 0690 §3): an equirectangular radiance map in the bake core's layout (`bakeCore.ts`:
 * row 0 at the top, `u = 0.5 + atan2(x, −z)/2π`), made on the CPU from the scene's Environment:
 *
 * - **No Environment, or no map:** the studio room every such World is lit by (`render/studioRoom.ts`).
 * - **A sky asset** (`.sky.json`): its gradient as the sky shader draws it (`gradient` mode, exactly), or for
 *   `atmosphere` mode an approximation (a zenith-to-horizon blue scaled by the sun's height and strength, the ground
 *   colour below). The sun itself isn't in the map: the sky drives a real-time sun Light, which the bake leaves out.
 * - **Any other map** (`.hdr`, `.env`, `.exr`, `.dds`, cubemaps) isn't decoded here: the studio room stands in, with a
 *   problem saying so.
 *
 * Then times the Environment's `intensity`, turned by its `rotation` about +Y. Small (64 × 32): the core samples it
 * bilinearly and diffuse light needs no detail.
 */
import { Environment } from "../../../engine/render/components";
import { studioRadiance } from "../../../engine/render/studioRoom";
import { Assets, normalizeAssetPath } from "../../../engine/scene/Assets";
import { hexToLinear, parseSky, skyUnitScale, type SkySettings } from "../../../engine/sky/skyFormat";
import { smoothstep, sunElevation, bodyDirections } from "../../../engine/sky/skyMath";

export const ENVIRONMENT_WIDTH = 64;
export const ENVIRONMENT_HEIGHT = 32;

type Radiance = (x: number, y: number, z: number) => readonly [number, number, number];

/** A sky asset's radiance by direction (see the module comment). */
function skyRadiance(sky: SkySettings): Radiance {
  const scale = 2 ** sky.exposure * skyUnitScale(sky);
  if (sky.mode === "gradient") {
    const zenith = hexToLinear(sky.gradient.zenith), horizon = hexToLinear(sky.gradient.horizon), ground = hexToLinear(sky.gradient.ground);
    const sharp = 1 / Math.max(sky.gradient.sharpness, 0.1);
    return (_x, y) => {
      const t = Math.min(1, Math.abs(y)) ** sharp;
      const far = y >= 0 ? zenith : ground;
      return [(horizon[0] + (far[0] - horizon[0]) * t) * scale, (horizon[1] + (far[1] - horizon[1]) * t) * scale, (horizon[2] + (far[2] - horizon[2]) * t) * scale];
    };
  }
  const day = smoothstep(-6, 10, sunElevation(bodyDirections(sky).sun));
  const strength = (sky.lighting.sunIntensity / 3) * day + 0.002;
  const groundColor = hexToLinear(sky.atmosphere.groundColor);
  const zenith = [0.06, 0.14, 0.38], horizon = [0.32, 0.4, 0.52];
  return (_x, y) => {
    if (y < 0) return [groundColor[0] * 0.3 * strength * scale, groundColor[1] * 0.3 * strength * scale, groundColor[2] * 0.3 * strength * scale];
    const t = Math.sqrt(Math.min(1, y));
    return [(horizon[0]! + (zenith[0]! - horizon[0]!) * t) * strength * scale, (horizon[1]! + (zenith[1]! - horizon[1]!) * t) * strength * scale, (horizon[2]! + (zenith[2]! - horizon[2]!) * t) * strength * scale];
  };
}

/** The radiance the Environment's map gives by direction, and why it isn't the map itself when it isn't. */
function radianceOf(env: Environment | null, problems: string[]): Radiance {
  if (!env?.map) return studioRadiance;
  const p = normalizeAssetPath(env.map);
  if (/\.sky\.json$/i.test(p)) {
    try {
      if (Assets.has(p)) return skyRadiance(parseSky(Assets.json(p), p).settings);
    } catch (err) {
      problems.push(`Couldn't read the sky "${p}" (${err instanceof Error ? err.message : String(err)}): the bake lit the scene with the studio room instead.`);
      return studioRadiance;
    }
    problems.push(`The sky "${p}" isn't in the project: the bake lit the scene with the studio room instead.`);
    return studioRadiance;
  }
  problems.push(`The bake doesn't read environment maps like "${p}" yet (only sky assets): it lit the scene with the studio room instead.`);
  return studioRadiance;
}

/** The bake core's environment for the scene's Environment (null: the studio room), and what it couldn't read. */
export function bakeEnvironment(env: Environment | null): { environment: { width: number; height: number; data: Float32Array }; problems: string[] } {
  const problems: string[] = [];
  const radiance = radianceOf(env, problems);
  const intensity = env ? Math.max(0, env.intensity) : 1;
  const turn = env ? (env.rotation * Math.PI) / 180 : 0;
  const c = Math.cos(turn), s = Math.sin(turn);
  const w = ENVIRONMENT_WIDTH, h = ENVIRONMENT_HEIGHT;
  const data = new Float32Array(w * h * 3);
  for (let row = 0; row < h; row++) {
    const theta = ((row + 0.5) / h) * Math.PI;
    const y = Math.cos(theta), r = Math.sin(theta);
    for (let col = 0; col < w; col++) {
      // The core's layout: u = 0.5 + atan2(x, −z) / 2π.
      const phi = ((col + 0.5) / w - 0.5) * 2 * Math.PI;
      const x = r * Math.sin(phi), z = -r * Math.cos(phi);
      // The map turned by `rotation` about +Y: look the direction up turned back.
      const [cr, cg, cb] = radiance(x * c - z * s, y, x * s + z * c);
      const o = (row * w + col) * 3;
      data[o] = cr * intensity;
      data[o + 1] = cg * intensity;
      data[o + 2] = cb * intensity;
    }
  }
  return { environment: { width: w, height: h, data }, problems };
}
