/**
 * The sun's virtual shadow task (ADR 0782, T12), through its seam: the lighting rig's request builder, the WebGPU gate
 * and the per-view registration. WebGL2 (NullEngine here) adds no task and leaves the cascades alone.
 */
import { describe, expect, it } from "vitest";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { VIRTUAL_SHADOW_TIERS } from "../lights/virtualShadowRules";
import { allocationsIn } from "../../tests/allocationProfile";
import { addVirtualShadowView, setVirtualShadowRequests, virtualShadowLocalMap, virtualShadowMapsFor, virtualShadowRequest, virtualShadowsRun } from "./virtualShadowTask";

const SUN = { direction: { x: 0, y: -1, z: 0 }, uniqueId: 7 };
const LIGHT = { type: "directional", shadowQuality: "pcss" as const, shadowNormalBias: 0.02, shadowSoftness: 2, lightSize: 0.5 };

describe("virtual shadow task", () => {
  it("builds the sun's request from the Light", () => {
    const r = virtualShadowRequest(SUN, LIGHT, true, true);
    expect([r.light, r.kind, r.drawn, r.slot, r.filter, r.normalBias, r.softness]).toEqual([7, "directional", true, -1, "pcss", 0.02, 1]);
    expect(r.babylonLight).toBe(SUN);
    // The tier's soft shadows off: PCF; the default sun size (0.53°); a Light that is off is not drawn.
    const hard = virtualShadowRequest(SUN, { ...LIGHT, lightSize: undefined }, false, false);
    expect([hard.filter, hard.softness, hard.drawn]).toEqual(["pcf", 1.06, false]);
    expect(virtualShadowRequest(SUN, { ...LIGHT, type: "spot" }, true, true).softness).toBe(0);
  });

  it("builds a spot or point light's request: SMRT's sphere from its source radius, scaled as PCSS (0.3 physical), else hard (wave 4)", () => {
    const lamp = { uniqueId: 12, position: { x: 1, y: 2, z: 3 }, range: 8 };
    const spot = { type: "spot", shadowQuality: "pcss" as const, shadowNormalBias: 0.03, shadowSoftness: 0.3, sourceRadius: 0.1 };
    const r = virtualShadowRequest(lamp, spot, true, true);
    expect([r.light, r.kind, r.slot, r.filter, r.normalBias]).toEqual([12, "spot", -1, "pcss", 0.03]);
    expect(r.softness).toBeCloseTo(0.1, 12);
    expect(virtualShadowRequest(lamp, { ...spot, shadowSoftness: 0.6 }, true, true).softness).toBeCloseTo(0.2, 12);
    // A point light traces too (SMRT has no cube-map limit; Babylon's PCSS keeps point lights on PCF).
    const point = virtualShadowRequest(lamp, { ...spot, type: "point" }, true, true);
    expect([point.kind, point.filter]).toEqual(["point", "pcss"]);
    expect(point.softness).toBeCloseTo(0.1, 12);
    // Hard: the Light asks for PCF, or the tier has no soft shadows.
    expect([virtualShadowRequest(lamp, { ...spot, shadowQuality: "pcf" }, true, true).softness, virtualShadowRequest(lamp, spot, true, false).filter]).toEqual([0, "pcf"]);
    expect(virtualShadowRequest(lamp, spot, true, false).softness).toBe(0);
  });

  it("marks a local light the many-lights pass samples, with its Light's shadowMethod; auto otherwise (ADR 0783 T22)", () => {
    const lamp = { uniqueId: 12, position: { x: 1, y: 2, z: 3 }, range: 8 };
    const spot = { type: "spot", shadowQuality: "pcf" as const, shadowNormalBias: 0.03, shadowSoftness: 0.3, shadowMethod: "shadowMap" as const };
    const sampled = virtualShadowRequest(lamp, spot, true, true, undefined, true);
    expect([sampled.sampled, sampled.shadowMethod]).toEqual([true, "shadowMap"]);
    const plain = virtualShadowRequest(lamp, spot, true, true);
    expect([plain.sampled, plain.shadowMethod]).toEqual([false, "auto"]);
    // Kept requests follow it both ways; the sun is never sampled.
    expect(virtualShadowRequest(lamp, { ...spot, shadowMethod: "traced" }, true, true, plain, true)).toMatchObject({ sampled: true, shadowMethod: "traced" });
    expect(virtualShadowRequest(lamp, spot, true, true, plain)).toMatchObject({ sampled: false, shadowMethod: "auto" });
    expect(virtualShadowRequest(SUN, LIGHT, true, true, undefined, true)).toMatchObject({ sampled: false, shadowMethod: "auto" });
  });

  it("gives the many-lights pass no maps where the camera has no virtual shadow task or the scene no maps (T22)", () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const camera = new FreeCamera("c", new Vector3(0, 1, -5), scene);
    expect(virtualShadowMapsFor(camera)).toBeNull();
    expect(virtualShadowLocalMap(scene, 12)).toBe(-1);
    scene.dispose();
    engine.dispose();
  });

  it("updates the rig's kept request in place, allocating nothing (W1-A)", async () => {
    const kept = virtualShadowRequest(SUN, LIGHT, true, true);
    const other = { direction: { x: 0, y: -1, z: 0 }, uniqueId: 9 };
    // Every field rewritten from the Light, as a new request would have them.
    expect(virtualShadowRequest(other, { ...LIGHT, shadowQuality: "pcf", shadowNormalBias: 0.05, lightSize: undefined }, false, true, kept)).toBe(kept);
    expect(kept).toEqual(virtualShadowRequest(other, { ...LIGHT, shadowQuality: "pcf", shadowNormalBias: 0.05, lightSize: undefined }, false, true));
    expect(virtualShadowRequest(SUN, LIGHT, true, true, kept)).toEqual(virtualShadowRequest(SUN, LIGHT, true, true));
    // Before, a new request (about 80 B) a frame: the lighting rig now keeps one per light.
    const light = { ...LIGHT, shadowSoftness: 1.75 };
    const run = () => {
      for (let i = 0; i < 400; i++) virtualShadowRequest(SUN, light, (i & 1) === 0, true, kept);
    };
    for (let i = 0; i < 50; i++) run();
    let found = await allocationsIn(/babylon\/virtualShadowTask\.ts/, run);
    for (let i = 0; i < 4 && found.length; i++) {
      // A busy machine (other test files in parallel) optimises later: give V8's concurrent compiler time, and more runs.
      await new Promise((r) => setTimeout(r, 50));
      for (let j = 0; j < 5; j++) run();
      found = await allocationsIn(/babylon\/virtualShadowTask\.ts/, run);
    }
    expect(found).toEqual([]);
  });

  it("runs on WebGPU with a device only", () => {
    const engine = new NullEngine();
    expect(virtualShadowsRun(engine)).toBe(false);
    expect(virtualShadowsRun({ isWebGPU: true } as unknown as AbstractEngine)).toBe(false);
    expect(virtualShadowsRun({ isWebGPU: true, _device: {} } as unknown as AbstractEngine)).toBe(true);
    engine.dispose();
  });

  it("adds no task off WebGPU, and requests there change nothing", () => {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const camera = new FreeCamera("c", new Vector3(0, 1, -5), scene);
    const graph = new FrameGraph(scene);
    const before = graph.tasks.length;
    setVirtualShadowRequests(scene, VIRTUAL_SHADOW_TIERS.high, 200, [virtualShadowRequest(SUN, LIGHT, true, true)]);
    expect(addVirtualShadowView(graph, scene, { index: 0, camera, depth: 0 as never, casters: [] })).toBeNull();
    expect(graph.tasks.length).toBe(before);
    scene.dispose();
    engine.dispose();
  });
});
