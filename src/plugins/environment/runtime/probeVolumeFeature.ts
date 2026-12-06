// The Environment plugin's light probe volume render feature (ADR 0687 §1): `BabylonProbeVolumes` built from the
// renderer's scene. Loaded the first time a World has a LightProbeVolume (ADR 0083).
import type { BabylonFeatureFactory } from "../../../engine/render/babylon/feature";
import { BabylonProbeVolumes } from "../../../engine/render/babylon/probeVolumes";

/** @internal Builds the feature from the renderer's shared services. */
export const createProbeVolumeFeature: BabylonFeatureFactory = (host) => new BabylonProbeVolumes(host.scene, (key, message) => host.warnOnce(key, message));
