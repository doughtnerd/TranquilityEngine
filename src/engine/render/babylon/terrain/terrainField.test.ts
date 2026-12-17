// ADR 0784 §2: a terrain is in the scene's global distance field as a heightmap row (the feed's `setTerrain`, which
// the terrain drawing reaches through `setSceneFieldTerrain`). Driven through `BabylonTerrainDrawing` (what the Terrain
// plugin's feature calls each frame) and `distanceFieldFrame` (the renderer's call), on a NullEngine dressed as WebGPU
// with a recording device (the field's kernels only run in a browser).
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { patchIndices, patchPositions } from "../../../../plugins/terrain/runtime/patchIndices";
import { Engine } from "../../../index";
import { INSTANCE, INSTANCE_SOURCE } from "../../distanceField/layout";
import { FIELD_FEATURE, type FieldDevice } from "../../distanceField/merge";
import type { GpuBuffer } from "../../gpuKernels/webgpu";
import { distanceFieldFrame, sceneDistanceFieldFeed } from "../distanceFieldTask";
import type { DistanceFieldFeed } from "../distanceFieldFeed";
import { BabylonTerrainDrawing } from "./terrainDrawing";

const geometry = { positions: patchPositions(), indices: (mask: number) => patchIndices(mask) };

/** A device that makes inert objects: enough for the field to be made and its feed to run. */
function device(): FieldDevice {
  const made = <T>(d: T) => ({ ...d, destroy() {}, createView: (v: unknown) => ({ view: v }) });
  return {
    features: new Set([FIELD_FEATURE]),
    createBuffer: (d) => made(d) as unknown as GpuBuffer,
    createTexture: (d) => made(d),
    createSampler: (d) => d,
    createShaderModule: (d) => ({ code: d.code, getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: (d) => d,
    createPipelineLayout: (d) => d,
    createComputePipeline: (d) => d,
    createBindGroup: (d) => d,
    createCommandEncoder: () => {
      throw new Error("the field records into the caller's encoder");
    },
    queue: { writeBuffer() {}, writeTexture() {}, submit() {} },
  } as FieldDevice;
}

const kindOf = (feed: DistanceFieldFeed, row: number) => feed.table.u32[row * INSTANCE.WORDS + INSTANCE.SOURCE]! >>> INSTANCE_SOURCE.KIND_SHIFT;
const heightmapRows = (feed: DistanceFieldFeed) => [...Array(feed.table.capacity).keys()].filter((row) => kindOf(feed, row) === INSTANCE_SOURCE.HEIGHTMAP);
const boxOf = (feed: DistanceFieldFeed, row: number) => {
  const out = [0, 0, 0, 0, 0, 0];
  feed.table.worldBox(row, out);
  return out.map((v) => +v.toFixed(3));
};
const at = (x: number, y: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];

describe("terrain in the global distance field (ADR 0784 §2)", () => {
  let game: Engine;
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(async () => {
    game = await Engine.create({ headless: true });
    engine = new NullEngine();
    Object.assign(engine, { _device: device(), _uploadEncoder: {} });
    Object.defineProperty(engine, "isWebGPU", { value: true });
    scene = new Scene(engine);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
    game.dispose();
  });

  /** A 64 × 32 m terrain of 5 × 5 samples rising along x to 20 m, at `matrix`. */
  const terrain = (matrix = at(0, 0, 0)) => {
    const d = new BabylonTerrainDrawing(scene, "t", geometry, () => Promise.resolve(null));
    d.setShape(64, 32, 20, 0, 20);
    d.setHeights(5, Uint16Array.from({ length: 25 }, (_, k) => Math.round(((k % 5) / 4) * 65535)));
    d.setMatrix(matrix);
    d.setVisible(true);
    return d;
  };
  /** The renderer's frame with a field view shown: the field (and its feed) runs. */
  const frame = (): DistanceFieldFeed => {
    distanceFieldFrame(scene, game.world, "fieldDistance", false);
    return sceneDistanceFieldFeed(scene)!;
  };

  it("puts a shown terrain in as a heightmap row over its samples, even one drawn before the field ran", () => {
    terrain(at(100, 5, -10));
    const feed = frame();
    const [row] = heightmapRows(feed);
    expect(heightmapRows(feed)).toHaveLength(1);
    // x spans 64 m, z 32 m, heights 0–20 m with the band below the lowest sample (4 cells of the smaller spacing, 8 m).
    expect(boxOf(feed, row!)).toEqual([100, 5 - 32, -10, 164, 25, 22]);
  });

  it("moves its row when its node moves, and takes it out when hidden or disposed", () => {
    const d = terrain();
    const feed = frame();
    d.setMatrix(at(0, 0, 50));
    d.setVisible(true);
    const [row] = heightmapRows(feed);
    expect(boxOf(feed, row!)).toEqual([0, -32, 50, 64, 20, 82]);
    d.setVisible(false);
    expect(heightmapRows(feed)).toEqual([]);
    d.setVisible(true);
    expect(heightmapRows(feed)).toHaveLength(1);
    d.dispose();
    expect(heightmapRows(feed)).toEqual([]);
  });

  it("follows new heights", () => {
    const d = terrain();
    const feed = frame();
    d.setHeights(5, new Uint16Array(25).fill(65535));
    d.setVisible(true);
    const [row] = heightmapRows(feed);
    expect(heightmapRows(feed)).toHaveLength(1);
    expect(boxOf(feed, row!)).toEqual([0, 20 - 32, 0, 64, 20, 32]);
  });
});
