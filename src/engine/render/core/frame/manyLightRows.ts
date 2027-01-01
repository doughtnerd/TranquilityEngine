/**
 * @internal The core frame's many lights (task D8c2 of milestone CM4; ADR 0783), without Babylon: the row writer that says
 * to the core what the tier runs them at (`lights/manyLightRules.ts`).
 *
 * - **`TIER_FLAGS.MANY_LIGHTS` and `FrameSettings.many_lights`**, on a tier that has them (`manyLightsLevel`) and in a
 *   World with a point, a spot or an area light, whether it is on or off: a lamp that is switched on again finds the
 *   pass's kernels and its pictures there.
 * - **Which lights the pass holds is the core's rule** (`render-core/src/passes/many_lights/rules.rs`), over the light
 *   table that `lightRows.ts` writes: there is no second feed. So is which camera it lights: a view along parallel lines,
 *   a probe's face, a mirror and a view into a texture are lit by the colour pass's own loop, light by light.
 * - A device that lacks what the kernels need draws every light in the loop, and the core says so by name.
 *
 * The distance field that the rays go on into is `distanceFieldRows.ts`' to ask for, by the same tier.
 *
 * A steady frame allocates nothing. Imports nothing of Babylon and nothing under `render/babylon/`
 * (`src/engine/tests/coreFramePath.test.ts`).
 */
import type { World } from "../../../core/World";
import { Light } from "../../components";
import { Graphics } from "../../Graphics";
import { manyLightsLevel, type ManyLightsContext, type ManyLightsLevel } from "../../lights/manyLightRules";
import { MANY_LIGHTS_HIGH, MANY_LIGHTS_LOW, MANY_LIGHTS_MEDIUM, TIER_FLAGS } from "../abi";
import type { FrameCapacities, FrameInputs } from "../CoreHost";
import type { RowWriter, RowWriterFactory } from "./hooks";

const LEVELS: Readonly<Record<ManyLightsLevel, number>> = { low: MANY_LIGHTS_LOW, medium: MANY_LIGHTS_MEDIUM, high: MANY_LIGHTS_HIGH };

/** Whether the World has a light of a kind the pass's table holds. */
function hasLamp(world: World): boolean {
  const lights = world._componentsOfType(Light);
  for (let i = 0; i < lights.length; i++) {
    const { type } = lights[i]!;
    if (type === "point" || type === "spot" || type === "area") return true;
  }
  return false;
}

class ManyLightRows implements RowWriter {
  private world: World | null = null;
  /** What the rule is asked with (made once: it is asked every frame). The core's device is WebGPU's kind of device. */
  private readonly asked: { -readonly [K in keyof ManyLightsContext]: ManyLightsContext[K] } = { quality: "off", antialias: "off", webgpu: true, eligibleCamera: true };

  sync(world: World): void {
    this.world = world;
  }

  prepare(_capacities: FrameCapacities, settings: FrameInputs): void {
    const { asked, world } = this;
    asked.quality = Graphics.tier.manyLights;
    asked.antialias = Graphics.tier.antialias;
    const level = manyLightsLevel(asked);
    if (world === null || level === null || !hasLamp(world)) return;
    settings.tierFlags = (settings.tierFlags ?? 0) | TIER_FLAGS.MANY_LIGHTS;
    settings.manyLights = LEVELS[level];
  }

  releaseWorld(): void {
    this.world = null;
  }
}

export const manyLightRows: RowWriterFactory = () => new ManyLightRows();
