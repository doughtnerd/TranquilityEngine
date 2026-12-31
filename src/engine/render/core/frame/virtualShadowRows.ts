/**
 * @internal The core frame's virtual shadow maps (task D8b2 of milestone CM4; ADR 0782), without Babylon: the row writer
 * that says to the core what the tier gives them (`lights/virtualShadowRules.ts`).
 *
 * - **One `VIRTUAL_SHADOWS` record a frame**, with `TIER_FLAGS.VIRTUAL_SHADOWS`, on a tier that has them
 *   (`virtualShadowTier`) and in a World with a light that casts shadows, whether it is on or off: a light that is off
 *   keeps its pages for when it is on again (ADR 0699).
 * - Which lights cast, where they stand and how soft their shadows are is in their rows (`lightRows.ts`), which writes how
 *   far the sun's shadows reach too. Which light has which slot, and what is drawn again, is the core's
 *   (`render-core/src/passes/virtual_shadows/`).
 *
 * **Not registered in `parts.ts` until the pages are drawn** (task D8b3): no light reads them, and they would cost a frame
 * their time and memory for nothing.
 *
 * A steady frame allocates nothing. Imports nothing of Babylon and nothing under `render/babylon/`
 * (`src/engine/tests/coreFramePath.test.ts`).
 */
import type { World } from "../../../core/World";
import { Light } from "../../components";
import { Graphics } from "../../Graphics";
import { virtualShadowTier } from "../../lights/virtualShadowRules";
import { TIER_FLAGS, VIRTUAL_SHADOWS, VSM_RASTER_CLIP_CLIP_DISTANCES, VSM_RASTER_CLIP_DISCARD } from "../abi";
import type { FrameCapacities, FrameInputs } from "../CoreHost";
import type { RowWriter, RowWriterFactory } from "./hooks";

const FIELDS = VIRTUAL_SHADOWS.fields;

/** The lights whose shadows are maps of their own; an area light's are none (`lightRules.ts`). */
function hasCaster(world: World): boolean {
  const lights = world._componentsOfType(Light);
  for (let i = 0; i < lights.length; i++) {
    const { castShadows, type } = lights[i]!;
    if (castShadows && type !== "area") return true;
  }
  return false;
}

class VirtualShadowRows implements RowWriter {
  private world: World | null = null;

  sync(world: World): void {
    this.world = world;
  }

  prepare(_capacities: FrameCapacities, settings: FrameInputs): void {
    const { shadows, virtualShadows } = Graphics.tier;
    const tier = virtualShadowTier(shadows, virtualShadows ?? false);
    if (this.world === null || tier === null || !hasCaster(this.world)) return;
    settings.tierFlags = (settings.tierFlags ?? 0) | TIER_FLAGS.VIRTUAL_SHADOWS;
    const records = settings.records!;
    const at = records.add(VIRTUAL_SHADOWS), data = records.data;
    data.setUint16(at + FIELDS.staticPages.offset, tier.staticPages, true);
    data.setUint16(at + FIELDS.staticPoolWidth.offset, tier.staticPool.width, true);
    data.setUint16(at + FIELDS.staticPoolHeight.offset, tier.staticPool.height, true);
    data.setUint16(at + FIELDS.compositePages.offset, tier.compositePages, true);
    data.setUint16(at + FIELDS.compositePoolWidth.offset, tier.compositePool.width, true);
    data.setUint16(at + FIELDS.compositePoolHeight.offset, tier.compositePool.height, true);
    data.setUint16(at + FIELDS.pagesPerFrame.offset, tier.pagesPerFrame, true);
    data.setUint8(at + FIELDS.sunRays.offset, tier.sunRays);
    data.setUint8(at + FIELDS.sunSteps.offset, tier.sunSteps);
    data.setUint8(at + FIELDS.localRays.offset, tier.localRays);
    data.setUint8(at + FIELDS.localSteps.offset, tier.localSteps);
    data.setUint8(at + FIELDS.markStride.offset, tier.markStride);
    data.setUint8(at + FIELDS.slots.offset, tier.slots);
    data.setUint8(at + FIELDS.firstLevel.offset, tier.firstLevel);
    data.setUint8(at + FIELDS.lastLevel.offset, tier.lastLevel);
    data.setUint8(at + FIELDS.rasterClip.offset, tier.rasterClip === "discard" ? VSM_RASTER_CLIP_DISCARD : VSM_RASTER_CLIP_CLIP_DISTANCES);
    data.setFloat32(at + FIELDS.lodBias.offset, tier.lodBias, true);
    data.setFloat32(at + FIELDS.localLodBias.offset, tier.localLodBias, true);
    data.setUint32(at + FIELDS.pairs.offset, tier.pairs, true);
    data.setFloat32(at + FIELDS.shadowMovesDistance.offset, tier.shadowMovesDistance, true);
  }

  releaseWorld(): void {
    this.world = null;
  }
}

export const virtualShadowRows: RowWriterFactory = () => new VirtualShadowRows();
