/**
 * The sky a lightmap bake sees (ADR 0690 §3, 0727): an equirectangular radiance map in the bake core's layout
 * (`bakeCore.ts`: row 0 at the top, `u = 0.5 + atan2(x, −z)/2π`), made on the CPU from the scene's Environment:
 *
 * - **No Environment, or no map:** the studio room every such World is lit by (`render/studioRoom.ts`).
 * - **A sky asset** (`.sky.json`): the sky shader's own `skyColor`, run as JavaScript (`render/sky/cpuSky.ts`) for the
 *   frame the GPU's sky bake packs (`BabylonSky`): baking (no discs or stars), intensity 1, seconds 0, the volumetric
 *   layers drawn flat (as a tier without volumetric clouds draws them), the atmosphere's multiple scattering and ozone
 *   as drawn. The sun stands where the runtime puts it: the asset's time of day, or a directional Light flagged sun
 *   (`skyPlacedBySun`); the Environment's `rotation` turns the sky as it does when drawn. ADR 0809: the World's Fog
 *   fogs it as it fogs the runtime's sky bake (Unreal's sky light captures the height fog too), seen from the
 *   Environment's node; a lit Fog is lit as the renderer lights it (`fogLight`): the sky's own mean radiance, the
 *   ambient Lights and each directional Light (the sun as the sky drives it) through an isotropic phase, found by
 *   iterating to the fixed point the runtime's rebakes settle at. A Sky component's script time is left out: the bake
 *   reads the scene as saved. The sun's disc isn't in the map: the sun is a Light, which the bake traces as one.
 * - **Any other map** (`.hdr`, `.env`, `.exr`, `.dds`, cubemaps) isn't decoded here: the studio room stands in, with a
 *   problem saying so, turned by the Environment's `rotation`.
 *
 * Then times the Environment's `intensity`. Small (64 × 32): the core samples it bilinearly and diffuse light needs no
 * detail.
 */
import { srgbToLinear } from "../../../engine/core/colorSpace";
import type { World } from "../../../engine/core/World";
import { Environment, Fog, Light } from "../../../engine/render/components";
import { lightIntensityScale } from "../../../engine/render/exposure";
import { cpuSky } from "../../../engine/render/sky/cpuSky";
import { skyFog } from "../../../engine/render/sky/skyFog";
import type { SkyFrame } from "../../../engine/render/sky/skyUniforms";
import { studioRadiance } from "../../../engine/render/studioRoom";
import { skyInWorld, skyPlacedBySun, worldSun } from "../../../engine/render/sunLight";
import { environmentHeight } from "../../../engine/render/worldSky";
import { Assets, normalizeAssetPath } from "../../../engine/scene/Assets";
import { parseSky, skyUnitScale, type SkySettings } from "../../../engine/sky/skyFormat";
import { skyLight, type SkyLight } from "../../../engine/sky/skyMath";

export const ENVIRONMENT_WIDTH = 64;
export const ENVIRONMENT_HEIGHT = 32;

type Radiance = (x: number, y: number, z: number) => readonly [number, number, number];

/** The sky asset an Environment names, or null (none, not a sky, not in the project, unreadable). */
function skyAssetOf(env: Environment | null): SkySettings | null {
  if (!env?.map) return null;
  const p = normalizeAssetPath(env.map);
  if (!/\.sky\.json$/i.test(p) || !Assets.has(p)) return null;
  try {
    return parseSky(Assets.json(p), p).settings;
  } catch {
    return null;
  }
}

/**
 * The light a sky that drives the sun (`lighting.driveSunLight`) gives the World's sun Light (`worldSun`), as the
 * runtime sets it (`BabylonSky`, `lighting.ts` `applySun`): the sun through the atmosphere, dimmed by cloud cover (the
 * volumetric layers by their coverage, as the bake's sky draws them flat). Null when the Environment's map isn't a
 * sky asset that drives it.
 */
export function skyDrivenSun(env: Environment | null, world: World): SkyLight | null {
  const asset = skyAssetOf(env);
  if (!asset?.lighting.driveSunLight) return null;
  const settings = skyPlacedBySun(world, asset, false);
  return skyLight(skyInWorld(world, settings), settings.sun.timeOfDay);
}

const skyOf = (settings: SkySettings, env: Environment, fog: SkyFrame["fog"], skyAmbient: readonly number[] | null) =>
  cpuSky({ settings, time: settings.sun.timeOfDay, seconds: 0, rotation: env.rotation, intensity: 1, fog, baking: true, moonTexture: false, milkyWayTexture: false, cloudQuality: "off", clouds: null, skyAmbient });

/** A radiance function sampled into the core's map (unscaled). */
function sample(radiance: Radiance): Float32Array<ArrayBuffer> {
  const w = ENVIRONMENT_WIDTH, h = ENVIRONMENT_HEIGHT;
  const data = new Float32Array(w * h * 3);
  for (let row = 0; row < h; row++) {
    const theta = ((row + 0.5) / h) * Math.PI;
    const y = Math.cos(theta), r = Math.sin(theta);
    for (let col = 0; col < w; col++) {
      // The core's layout: u = 0.5 + atan2(x, −z) / 2π.
      const phi = ((col + 0.5) / w - 0.5) * 2 * Math.PI;
      const [cr, cg, cb] = radiance(r * Math.sin(phi), y, -r * Math.cos(phi));
      const o = (row * w + col) * 3;
      data[o] = cr;
      data[o + 1] = cg;
      data[o + 2] = cb;
    }
  }
  return data;
}

/**
 * A map's mean radiance over every direction (what Babylon's irradiance polynomial averages to, `ambientRadiance`) and
 * over the upper hemisphere weighted by its cosine (a level surface's irradiance over π, ADR 0725's `skyAmbient`).
 */
function mapMeans(data: Float32Array): { all: number[]; up: number[] } {
  const w = ENVIRONMENT_WIDTH, h = ENVIRONMENT_HEIGHT;
  const all = [0, 0, 0], up = [0, 0, 0];
  let total = 0;
  for (let row = 0; row < h; row++) {
    const theta = ((row + 0.5) / h) * Math.PI;
    const dw = Math.sin(theta) * (Math.PI / h) * ((2 * Math.PI) / w);
    const cos = Math.max(0, Math.cos(theta));
    for (let col = 0; col < w; col++) {
      const o = (row * w + col) * 3;
      for (let c = 0; c < 3; c++) {
        all[c]! += data[o + c]! * dw;
        up[c]! += (data[o + c]! * cos * dw) / Math.PI;
      }
      total += dw;
    }
  }
  return { all: all.map((v) => v / total), up };
}

/**
 * The light reaching the fog that isn't the environment's (`fogLight` without `ambientRadiance`'s environment part):
 * the ambient Lights, and each directional Light (the sky-driven sun as the sky sets it) through an isotropic phase.
 */
function fogLightFromLights(world: World, sun: SkyLight | null): number[] {
  const out = [0, 0, 0];
  const driven = sun ? worldSun(world).light : null;
  for (const l of world._componentsOfType(Light)) {
    if (!l.isActiveAndEnabled || !(l.intensity > 0)) continue;
    if (l.type === "ambient") {
      // A Babylon HemisphericLight with sky and ground both the colour: the same from every direction.
      for (let c = 0; c < 3; c++) out[c]! += srgbToLinear([l.color.r, l.color.g, l.color.b][c]!) * l.intensity;
    } else if (l.type === "directional") {
      const k = 1 / (4 * Math.PI);
      if (l === driven && sun) for (let c = 0; c < 3; c++) out[c]! += sun.color[c]! * sun.intensity * k;
      else {
        const i = l.intensity * lightIntensityScale(l.type, l.unit ?? "legacy") * k;
        for (let c = 0; c < 3; c++) out[c]! += srgbToLinear([l.color.r, l.color.g, l.color.b][c]!) * i;
      }
    }
  }
  return out;
}

/**
 * What fogs a sky asset's map besides the sky (for the bake's input hash): the World's Fog, the Environment node's
 * height it is seen from, and, for a lit Fog, the light from the Lights that reaches it. Empty without a Fog.
 */
export function skyFogInputs(env: Environment, world: World): number[] {
  const fog = world._componentsOfType(Fog).find((f) => f.isActiveAndEnabled) ?? null;
  if (!fog) return [];
  const c = fog.color;
  const lit = fog.colorMode === "lit" ? fogLightFromLights(world, skyDrivenSun(env, world)) : [];
  return [c.r, c.g, c.b, fog.colorMode === "lit" ? 1 : 0, fog.affectsSkybox ? fog.skyboxFog : 0, fog.heightFog ? 1 : 0, fog.heightFogDensity, fog.heightFogBase, fog.heightFogFalloff, environmentHeight(world, env), ...lit];
}

/** Rounds of the clouds' ambient light (ADR 0725) at most: it is a small share of the sky it comes from. */
const AMBIENT_ROUNDS = 4;

/**
 * A sky asset's map (see the module comment): the sky shader for the bake's frame, fogged by the World's Fog lit as the
 * renderer lights it. The renderer lights a lit Fog from the sky bake it fogs, rebaking until the fog stops changing
 * (`BabylonSky`, ADR 0809). The sky mixes toward the fog's colour by weights that don't depend on it, so that fixed
 * point is solved outright: with the map A drawn with a black fog and the weights W (a white fog's map less A), the
 * fog's colour is F = c (L + I mean(A + W F)), c the Fog's colour, L the Lights' share and I the Environment's
 * intensity, so F = c (L + I mean A) / (1 − c I mean W), and the map is A + W F.
 */
function skyMap(asset: SkySettings, env: Environment, world: World): Float32Array<ArrayBuffer> {
  const settings = skyPlacedBySun(world, asset, false);
  const fog = world._componentsOfType(Fog).find((f) => f.isActiveAndEnabled) ?? null;
  const eye = environmentHeight(world, env);
  const lights = fog?.colorMode === "lit" ? fogLightFromLights(world, skyDrivenSun(env, world)) : null;
  const toSky = 1 / (skyUnitScale(settings) * 2 ** settings.exposure);
  const clouded = settings.clouds.some((c) => c.enabled);
  const intensity = Math.max(0, env.intensity);
  let ambient: number[] | null = null;
  let data = new Float32Array(0);
  for (let round = 0; round < AMBIENT_ROUNDS; round++) {
    if (!lights) data = sample(dir4(skyOf(settings, env, skyFog(fog, null, eye), ambient)));
    else {
      const base = skyFog(fog, [1, 1, 1], eye)!; // lit: the colour is the Fog's own, linear, until lit
      const black = sample(dir4(skyOf(settings, env, { ...base, color: [0, 0, 0] }, ambient)));
      const white = sample(dir4(skyOf(settings, env, { ...base, color: [1, 1, 1] }, ambient)));
      for (let i = 0; i < white.length; i++) white[i]! -= black[i]!;
      const meanA = mapMeans(black).all, meanW = mapMeans(white).all;
      const f = [0, 1, 2].map((c) => (base.color[c]! * (lights[c]! + intensity * meanA[c]!)) / Math.max(1e-6, 1 - base.color[c]! * intensity * meanW[c]!));
      for (let i = 0; i < black.length; i++) black[i]! += white[i]! * f[i % 3]!;
      data = black;
    }
    // ADR 0725: what lights the clouds, from the sky's own map (its polynomial in the runtime), in the sky's units.
    if (!settings.physicalUnits || !clouded) break;
    const next = mapMeans(data).up.map((v) => v * toSky);
    const settled = ambient && next.every((v, c) => Math.abs(v - ambient![c]!) <= 1e-3 * Math.max(v, 1e-9));
    ambient = next;
    if (settled) break;
  }
  return data;
}

const dir4 = (sky: (dir: readonly number[]) => readonly [number, number, number]): Radiance => {
  const dir = [0, 0, 0];
  return (x, y, z) => {
    dir[0] = x;
    dir[1] = y;
    dir[2] = z;
    return sky(dir);
  };
};

/** The studio room turned by the Environment's `rotation` about +Y: the direction looked up turned back. */
function turned(radiance: Radiance, degrees: number): Radiance {
  if (!degrees) return radiance;
  const c = Math.cos((degrees * Math.PI) / 180), s = Math.sin((degrees * Math.PI) / 180);
  return (x, y, z) => radiance(x * c - z * s, y, x * s + z * c);
}

/** The Environment's map, unscaled (see the module comment), and why it isn't the map itself when it isn't. */
function mapOf(env: Environment | null, world: World, problems: string[]): Float32Array<ArrayBuffer> {
  if (!env?.map) return sample(turned(studioRadiance, env?.rotation ?? 0));
  const p = normalizeAssetPath(env.map);
  const studio = () => sample(turned(studioRadiance, env.rotation));
  if (/\.sky\.json$/i.test(p)) {
    try {
      if (Assets.has(p)) return skyMap(parseSky(Assets.json(p), p).settings, env, world);
    } catch (err) {
      problems.push(`Couldn't read the sky "${p}" (${err instanceof Error ? err.message : String(err)}): the bake lit the scene with the studio room instead.`);
      return studio();
    }
    problems.push(`The sky "${p}" isn't in the project: the bake lit the scene with the studio room instead.`);
    return studio();
  }
  problems.push(`The bake doesn't read environment maps like "${p}" yet (only sky assets): it lit the scene with the studio room instead.`);
  return studio();
}

/**
 * The bake core's environment for the scene's Environment (null: the studio room) in `world` (whose flagged sun Light
 * places a sky's sun, and whose Fog fogs it), and what it couldn't read.
 */
export function bakeEnvironment(env: Environment | null, world: World): { environment: { width: number; height: number; data: Float32Array }; problems: string[] } {
  const problems: string[] = [];
  const data = mapOf(env, world, problems);
  const intensity = env ? Math.max(0, env.intensity) : 1;
  for (let i = 0; i < data.length; i++) data[i]! *= intensity;
  return { environment: { width: ENVIRONMENT_WIDTH, height: ENVIRONMENT_HEIGHT, data }, problems };
}
