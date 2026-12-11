/**
 * The sky a lightmap bake sees (ADR 0690 §3, 0727): an equirectangular radiance map in the bake core's layout
 * (`bakeCore.ts`: row 0 at the top, `u = 0.5 + atan2(x, −z)/2π`), made on the CPU from the scene's Environment:
 *
 * - **No Environment, or no map:** the studio room every such World is lit by (`render/studioRoom.ts`).
 * - **A sky asset** (`.sky.json`): the sky shader's own `skyColor`, run as JavaScript (`render/sky/cpuSky.ts`) for the
 *   frame the GPU's sky bake packs (`BabylonSky`): baking (no discs or stars), intensity 1, seconds 0, the volumetric
 *   layers drawn flat (as a tier without volumetric clouds draws them), the atmosphere's multiple scattering and ozone
 *   as drawn. The sun stands where the runtime puts it: the asset's time of day, or a directional Light flagged sun
 *   (`skyPlacedBySun`); the Environment's `rotation` turns the sky as it does when drawn. The World's Fog is left out
 *   (it is a view effect; a lit Fog's colour comes from the renderer's lights), and so is a Sky component's script
 *   time: the bake reads the scene as saved. The sun's disc isn't in the map: the sky drives a real-time sun Light,
 *   which the bake leaves out.
 * - **Any other map** (`.hdr`, `.env`, `.exr`, `.dds`, cubemaps) isn't decoded here: the studio room stands in, with a
 *   problem saying so, turned by the Environment's `rotation`.
 *
 * Then times the Environment's `intensity`. Small (64 × 32): the core samples it bilinearly and diffuse light needs no
 * detail.
 */
import type { World } from "../../../engine/core/World";
import { Environment } from "../../../engine/render/components";
import { cpuSky } from "../../../engine/render/sky/cpuSky";
import { studioRadiance } from "../../../engine/render/studioRoom";
import { skyPlacedBySun } from "../../../engine/render/sunLight";
import { Assets, normalizeAssetPath } from "../../../engine/scene/Assets";
import { parseSky, type SkySettings } from "../../../engine/sky/skyFormat";

export const ENVIRONMENT_WIDTH = 64;
export const ENVIRONMENT_HEIGHT = 32;

type Radiance = (x: number, y: number, z: number) => readonly [number, number, number];

/** A sky asset's radiance by world direction (see the module comment), rotation included. */
function skyRadiance(asset: SkySettings, env: Environment, world: World): Radiance {
  const settings = skyPlacedBySun(world, asset, false);
  const sky = cpuSky({ settings, time: settings.sun.timeOfDay, seconds: 0, rotation: env.rotation, intensity: 1, fog: null, baking: true, moonTexture: false, milkyWayTexture: false, cloudQuality: "off", clouds: null });
  const dir = [0, 0, 0];
  return (x, y, z) => {
    dir[0] = x;
    dir[1] = y;
    dir[2] = z;
    return sky(dir);
  };
}

/** The studio room turned by the Environment's `rotation` about +Y: the direction looked up turned back. */
function turned(radiance: Radiance, degrees: number): Radiance {
  if (!degrees) return radiance;
  const c = Math.cos((degrees * Math.PI) / 180), s = Math.sin((degrees * Math.PI) / 180);
  return (x, y, z) => radiance(x * c - z * s, y, x * s + z * c);
}

/** The radiance the Environment's map gives by direction, and why it isn't the map itself when it isn't. */
function radianceOf(env: Environment | null, world: World, problems: string[]): Radiance {
  if (!env?.map) return turned(studioRadiance, env?.rotation ?? 0);
  const p = normalizeAssetPath(env.map);
  const studio = turned(studioRadiance, env.rotation);
  if (/\.sky\.json$/i.test(p)) {
    try {
      if (Assets.has(p)) return skyRadiance(parseSky(Assets.json(p), p).settings, env, world);
    } catch (err) {
      problems.push(`Couldn't read the sky "${p}" (${err instanceof Error ? err.message : String(err)}): the bake lit the scene with the studio room instead.`);
      return studio;
    }
    problems.push(`The sky "${p}" isn't in the project: the bake lit the scene with the studio room instead.`);
    return studio;
  }
  problems.push(`The bake doesn't read environment maps like "${p}" yet (only sky assets): it lit the scene with the studio room instead.`);
  return studio;
}

/**
 * The bake core's environment for the scene's Environment (null: the studio room) in `world` (whose flagged sun Light
 * places a sky's sun), and what it couldn't read.
 */
export function bakeEnvironment(env: Environment | null, world: World): { environment: { width: number; height: number; data: Float32Array }; problems: string[] } {
  const problems: string[] = [];
  const radiance = radianceOf(env, world, problems);
  const intensity = env ? Math.max(0, env.intensity) : 1;
  const w = ENVIRONMENT_WIDTH, h = ENVIRONMENT_HEIGHT;
  const data = new Float32Array(w * h * 3);
  for (let row = 0; row < h; row++) {
    const theta = ((row + 0.5) / h) * Math.PI;
    const y = Math.cos(theta), r = Math.sin(theta);
    for (let col = 0; col < w; col++) {
      // The core's layout: u = 0.5 + atan2(x, −z) / 2π.
      const phi = ((col + 0.5) / w - 0.5) * 2 * Math.PI;
      const x = r * Math.sin(phi), z = -r * Math.cos(phi);
      const [cr, cg, cb] = radiance(x, y, z);
      const o = (row * w + col) * 3;
      data[o] = cr * intensity;
      data[o + 1] = cg * intensity;
      data[o + 2] = cb * intensity;
    }
  }
  return { environment: { width: w, height: h, data }, problems };
}
