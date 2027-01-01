/**
 * @internal The core frame's global illumination (task D8c3 of milestone CM4; ADR 0784), without Babylon: what runs of it
 * for a World, and the row writer that says so to the core.
 *
 * - **{@link giRulesOf}** is the one rule of it on the core frame (`gi/giRules.ts`): the tier's settings, the scene's
 *   `Environment.indirectLighting`, and whether the device can run its kernels. The field's writer
 *   (`distanceFieldRows.ts`) asks it for the field and writes the sizes of all of it (the `GlobalIllumination` record).
 * - **`TIER_FLAGS.GLOBAL_ILLUMINATION`** while the World is lit by it. The core takes the lightmaps and the baked probes
 *   away with it, and the lights' writer leaves the `baked` lights on (`lightRows.ts`): a light is in one of the two.
 *   So it is not set where the device cannot run it: that World keeps its bake, as with the setting off, and it is said
 *   once by name. A core that draws in a worker has its device there: one that lacks the buffers is named by the core.
 *
 * A steady frame allocates nothing. Imports nothing of Babylon and nothing under `render/babylon/`
 * (`src/engine/tests/coreFramePath.test.ts`).
 */
import type { World } from "../../../core/World";
import { Environment } from "../../components";
import { Graphics } from "../../Graphics";
import { giRules, type GiContext, type GiRules } from "../../gi/giRules";
import { TIER_FLAGS } from "../abi";
import type { CoreHost, FrameCapacities, FrameInputs } from "../CoreHost";
import type { RowWriter, RowWriterFactory } from "./hooks";

/** The storage buffers a compute stage that its kernels read and write at once (WebGPU's own least is 8; ruling R171). */
const STORAGE_BUFFERS = 9;

/** (Made once: this is asked every frame.) By the scene's indirect lighting and many lights. */
const CONTEXTS: readonly GiContext[] = ([false, true] as const).flatMap((manyLights) => (["auto", "baked"] as const).map((indirectLighting) => ({ webgpu: true, manyLights, indirectLighting })));

/** Whether the scene keeps its bake: its first `Environment` that is on says so. */
function keepsBake(world: World): boolean {
  const all = world._componentsOfType(Environment);
  for (let i = 0; i < all.length; i++) if (all[i]!.isActiveAndEnabled) return all[i]!.indirectLighting === "baked";
  return false;
}

/** The storage buffers the device of `host` gives a stage too few for the kernels; 0 when it gives enough, or none can say. */
function tooFew(host: CoreHost | null): number {
  const given = host?.deviceLimit("maxStorageBuffersPerShaderStage") ?? 0;
  return given < STORAGE_BUFFERS ? given : 0;
}

/** What the tier runs of global illumination and the distance field for `world` on the device of `host` (null: on one that can). */
export function giRulesOf(world: World, host: CoreHost | null): GiRules {
  const tier = Graphics.tier, baked = keepsBake(world) || tooFew(host) > 0;
  return giRules(tier.globalIllumination, tier.tracedReflections, CONTEXTS[(tier.manyLights !== "off" ? 2 : 0) + (baked ? 1 : 0)]!);
}

class GlobalIlluminationRows implements RowWriter {
  private world: World | null = null;
  private said = false;

  constructor(private readonly host: CoreHost) {}

  sync(world: World): void {
    this.world = world;
  }

  prepare(_capacities: FrameCapacities, settings: FrameInputs): void {
    const { host, world } = this;
    if (world === null) return;
    if (giRulesOf(world, host).world !== null) settings.tierFlags = (settings.tierFlags ?? 0) | TIER_FLAGS.GLOBAL_ILLUMINATION;
    else if (!this.said && Graphics.tier.globalIllumination !== "off" && tooFew(host) > 0 && !keepsBake(world)) {
      this.said = true;
      console.warn(`[myco] globalIllumination is off on this device: it needs ${STORAGE_BUFFERS} storage buffers a shader stage, and the device allows ${tooFew(host)}. The scene is lit by its baked light and its environment.`);
    }
  }

  releaseWorld(): void {
    this.world = null;
  }
}

export const globalIlluminationRows: RowWriterFactory = (context) => new GlobalIlluminationRows(context.host);
