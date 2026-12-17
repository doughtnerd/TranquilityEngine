// ADR 0784 §5 (T28): a scene's probe volumes come from a source. While dynamic GI sets its world-probe clipmaps as the
// source, the light probe volume feature chooses from them (nearest first, at most four, their lookup values as
// published) and every reader of `sceneProbeVolumes` gets them; with the source cleared it goes back to the baked ones.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../../index";
import { PROBE_VOLUME_VEC4S, type ProbeVolumeEntry, type ProbeVolumeSource } from "../probeVolume/selection";
import { setProbeVolumeSource, sceneProbeVolumes } from "./probeVolumePlugin";
import { BabylonProbeVolumes } from "./probeVolumes";

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const d of disposers.splice(0)) d();
});

const volume = (name: string, size: number, spacing: number): ProbeVolumeEntry<BaseTexture> => ({
  box: { center: [0, 0, 0], size: [size, size / 2, size] },
  counts: [size / spacing, size / spacing / 2, size / spacing],
  blendDistance: spacing,
  normalBias: spacing * 0.3,
  intensity: 1,
  texture: { name } as unknown as BaseTexture,
});

describe("the probe-volume source (ADR 0784 §5, T28)", () => {
  it("chooses from a dynamic source's volumes while it is set, and from none once it is cleared", async () => {
    const engine = await Engine.create({ headless: true });
    const babylon = new NullEngine();
    const scene = new Scene(babylon);
    disposers.push(() => {
      scene.dispose();
      babylon.dispose();
      engine.dispose();
    });
    const camera = new TargetCamera("view", new Vector3(1, 2, 3), scene);
    const feature = new BabylonProbeVolumes(scene, () => {});
    const ctx = { view: null, viewCamera: camera, ready: true, probeMeshes: () => [] };
    const clipmaps = [volume("c0", 32, 2), volume("c1", 64, 4), volume("c2", 128, 8), volume("c3", 256, 16)];
    const source: ProbeVolumeSource<BaseTexture> = { kind: "dynamic", volumes: clipmaps, version: 1 };

    setProbeVolumeSource(scene, source);
    feature.sync(engine.world, ctx);
    const chosen = sceneProbeVolumes(scene)!;
    expect(chosen.count).toBe(4);
    expect(chosen.textures.map((t) => (t as unknown as { name: string }).name)).toEqual(["c0", "c1", "c2", "c3"]);
    // Slot 0 is the nearest clipmap's box: its minimum corner first, as `writeVolumeUniforms` packs it.
    expect(chosen.data.subarray(0, 3)).toEqual(new Float32Array([-16, -8, -16]));
    expect(chosen.data.subarray(PROBE_VOLUME_VEC4S * 4, PROBE_VOLUME_VEC4S * 4 + 3)).toEqual(new Float32Array([-32, -16, -32]));

    setProbeVolumeSource(scene, null);
    feature.sync(engine.world, ctx);
    expect(sceneProbeVolumes(scene)!.count).toBe(0);
  });
});
