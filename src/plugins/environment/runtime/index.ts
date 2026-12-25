// The Environment plugin's runtime half (ADR 0140): claims the Environment component. Its drawing (image
// lighting, the skybox) is the renderer core's lighting rig, which gives every World the studio lighting
// and carries the Sky plugin's bake into the scene with or without an Environment, so it registers no
// render feature for it: with the plugin off, the rig finds no Environment and lights with the studio map.
// It also claims LightProbeVolume (ADR 0687 §1) and registers its lazy render feature, which bakes the probes
// and replaces the environment's diffuse light inside each volume.
// `myco` exports its public parts (`./public.ts`).
import { Environment } from "../../../engine/render/components";
import { LightProbeVolume } from "../../../engine/render/probeVolume/LightProbeVolume";
import type { RenderFeatureSpec } from "../../../engine/render/renderFeatures";
import type { RuntimePlugin } from "../../runtimeContext";
import { environmentManifest } from "../manifest";

export * from "./public";

/**
 * In `capture`, where the scene has loaded and the meshes probes capture are known; loaded the first time a World has
 * a volume, and holding its first frame meanwhile so lit materials compile with the volumes from the start.
 */
const LIGHT_PROBE_VOLUMES_SPEC: RenderFeatureSpec = { name: "lightProbeVolumes", phase: "capture", types: [LightProbeVolume], lazy: true, holdsFirstFrame: true };

export const environmentRuntimePlugin: RuntimePlugin = {
  manifest: environmentManifest,
  activate(context) {
    context.registerComponents([Environment, LightProbeVolume]);
    context.registerRenderFeature({ spec: LIGHT_PROBE_VOLUMES_SPEC, builtins: ["probeVolumes"], load: () => import("./probeVolumeFeature").then((m) => m.createProbeVolumeFeature) });
  },
};
