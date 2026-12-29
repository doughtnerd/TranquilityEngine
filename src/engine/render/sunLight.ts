/**
 * The World's sun Light, and the sky it places (ADR 0393, 0539). Renderer-neutral: the lighting rig, the sky's drawing and
 * the `Sky` component ask the same questions here.
 */
import { srgbToLinear } from "../core/colorSpace";
import type { World } from "../core/World";
import { anglesFromDirection, turnSky, type Vec3 } from "../sky/skyMath";
import type { SkySettings } from "../sky/skyFormat";
import { Light } from "./components";
import { worldEnvironment } from "./worldSky";

/**
 * How bright a Light looks, to pick the sun (ADR 0393): intensity × the luminance (Rec. 709) of its colour
 * in linear space by the exact sRGB curve, as the render core ranks its main light (ruling R131; `lights/mod.rs`), so
 * the sky's sun and the core's are one Light. Babylon's rig lights by the 2.2 power (`toLinearSpace`): two Lights
 * within the few percent the curves differ by can rank the other way round there.
 */
function brightness(l: Light): number {
  const { r, g, b } = l.color;
  return Math.max(0, l.intensity) * (0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b));
}

/**
 * @internal The World's sun (ADR 0393): the enabled directional Light flagged `sun`, else the brightest enabled
 * directional one. Several flagged: the brightest of them. Ties go to the first. `flagged` counts the flagged ones.
 */
export function worldSun(world: World): { light: Light | null; flagged: number } {
  let flagged: Light | null = null;
  let count = 0;
  let brightest: Light | null = null;
  for (const l of world._componentsOfType(Light)) {
    if (l.type !== "directional" || !l.isActiveAndEnabled) continue;
    if (!brightest || brightness(l) > brightness(brightest)) brightest = l;
    if (!l.sun) continue;
    count++;
    if (!flagged || brightness(l) > brightness(flagged)) flagged = l;
  }
  return { light: flagged ?? brightest, flagged: count };
}

/** @internal A unit vector towards where a directional Light's light comes from: its node's backward axis, in the world. */
export function towardLight(world: World, light: Light): Vec3 {
  const e = light.node.entity;
  const m = world.worldMatrix(e), o = e * 16;
  const x = m[o + 8]!, y = m[o + 9]!, z = m[o + 10]!;
  const n = Math.hypot(x, y, z) || 1;
  return [-x / n, -y / n, -z / n];
}

/**
 * @internal A sky's settings with its sun where the World's flagged sun Light puts it (ADR 0539): its rotation is the sun's
 * place, as `manual` placement. The settings as given when no Light is flagged, or while the sky runs its own clock
 * (`timed`: a `Sky` component's time of day).
 */
export function skyPlacedBySun(world: World, settings: SkySettings, timed: boolean): SkySettings {
  if (timed) return settings;
  const { light, flagged } = worldSun(world);
  if (!light || !flagged) return settings;
  // Placed in the World's frame (the Environment turns the whole sky): the sun lands on the light's own direction.
  const { elevation, azimuth } = anglesFromDirection(towardLight(world, light), skyInWorld(world, settings).sun.northOffset);
  return { ...settings, sun: { ...settings.sun, placement: "manual", elevation, azimuth } };
}

/**
 * @internal A sky's settings in the World's frame: the Environment's `rotation` turns the dome, so it turns the sun and
 * moon with it (ADR 0112). The sky's light and the `Sky` component's directions are in this frame; the dome is drawn
 * from the settings unturned, rotated as a whole.
 */
export function skyInWorld(world: World, settings: SkySettings): SkySettings {
  return turnSky(settings, worldEnvironment(world)?.rotation ?? 0);
}
