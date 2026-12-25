// The Environment plugin's light probe volume render feature (ADR 0687 §1): the engine's `probeVolumes` drawer, asked of the
// host by key (ADR 0827 §2.3). Loaded the first time a World has a LightProbeVolume (ADR 0083).
import { defineRenderFeature, type RenderFeatureFactory } from "../../../engine/render/feature";

/** @internal Builds the feature from the renderer's shared services. */
export const createProbeVolumeFeature: RenderFeatureFactory = defineRenderFeature((host) => host.makeBuiltin("probeVolumes", {}));
