/**
 * @internal The core frame's ambient occlusion and contact shadows (task D11c of milestone CM4; ruling R163), without
 * Babylon: the row writer that says to the core which views darken their indirect light where it is shut out, and
 * whether the tier draws contact shadows.
 *
 * - **A view's occlusion** is one `AMBIENT_OCCLUSION` record: its camera's enabled PostProcessing with `ambientOcclusion`
 *   on, on a tier that runs it (`postEffects.ts`' `runsAmbientOcclusion`), with the component's intensity and radius and
 *   the tier's samples and size (`AO_SETTINGS`). A camera without it has no record.
 * - **The view's row** is worked out here (`frameCameras.ts`): the records go to the core with the frame's settings,
 *   before it plans the views.
 * - **`TIER_FLAGS.CONTACT_SHADOWS`** is the tier's `contactShadows`: which lights ask, and how far theirs reach, is in the
 *   lights' rows (`lightRows.ts`). **`TIER_FLAGS.AMBIENT_OCCLUSION`** is that the tier runs occlusion at all.
 *
 * A steady frame allocates nothing. Imports nothing of Babylon and nothing under `render/babylon/`
 * (`src/engine/tests/coreFramePath.test.ts`).
 */
import type { World } from "../../../core/World";
import type { Camera } from "../../camera";
import { PostProcessing } from "../../components";
import { Graphics } from "../../Graphics";
import { AO_SETTINGS, runsAmbientOcclusion, type AOQuality } from "../../postEffects";
import { AMBIENT_OCCLUSION, TIER_FLAGS } from "../abi";
import type { FrameCapacities, FrameInputs } from "../CoreHost";
import { frameCameras, viewRowOf } from "./frameCameras";
import type { RowWriter, RowWriterFactory } from "./hooks";

const FIELDS = AMBIENT_OCCLUSION.fields;

class OcclusionRows implements RowWriter {
  private readonly cameras: Camera[] = [];

  private world: World | null = null;

  sync(world: World): void {
    this.world = world;
  }

  prepare(_capacities: FrameCapacities, settings: FrameInputs): void {
    const world = this.world, tier = Graphics.tier;
    if (world === null) return;
    const occludes = tier.postProcessing && tier.ambientOcclusion !== "off";
    settings.tierFlags = (settings.tierFlags ?? 0) | (tier.contactShadows ? TIER_FLAGS.CONTACT_SHADOWS : 0) | (occludes ? TIER_FLAGS.AMBIENT_OCCLUSION : 0);
    if (!occludes) return;
    const { samples, ratio } = AO_SETTINGS[tier.ambientOcclusion as AOQuality];
    const cameras = this.cameras, records = settings.records!;
    frameCameras(world, cameras);
    for (let i = 0; i < cameras.length; i++) {
      const post = cameras[i]!.gameObject.getComponent(PostProcessing);
      if (!post?.isActiveAndEnabled || !post.enabled || !runsAmbientOcclusion(post, tier)) continue;
      const at = records.add(AMBIENT_OCCLUSION), data = records.data;
      data.setUint32(at + FIELDS.view.offset, viewRowOf(cameras, i), true);
      data.setFloat32(at + FIELDS.intensity.offset, post.aoIntensity, true);
      data.setFloat32(at + FIELDS.radius.offset, post.aoRadius, true);
      data.setFloat32(at + FIELDS.ratio.offset, ratio, true);
      data.setUint16(at + FIELDS.samples.offset, samples, true);
    }
  }

  releaseWorld(): void {
    this.world = null;
    this.cameras.length = 0;
  }
}

export const occlusionRows: RowWriterFactory = () => new OcclusionRows();
