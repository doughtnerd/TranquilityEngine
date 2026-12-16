// ADR 0785 §3.4: an area Light's `areaShape` reaches the bake core. Each shape (rectangle, disc, tube) gets its own type
// code with its size and axes, the input hash changes with the shape, and the committed wasm core bakes each shape's
// record to the real-time shading's Lambert form factor (`areaShapes.ts`'s `ltcIntegrate` with the identity) times the
// same radiance, so a baked and a real-time area light agree in intensity.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Assets, Engine, SceneManager } from "../../../engine/index";
import { Light } from "../../../engine/render/components";
import { DEFAULT_LIGHTMAP_SETTINGS } from "../../../engine/render/lightmaps/settings";
import { ltcIntegrate, type AreaShape } from "../../../engine/render/lights/areaShapes";
import { closeTestProject, openTestProject } from "../../../editor/testing";
import { LIGHT_FLOATS, LightType, MATERIAL_FLOATS, loadWasmBakeCore, type BakeScene } from "./bakeCore";
import { sceneInputs } from "./sceneInputs";

const SCENE = "scenes/lamps.scene.json";
const DOWN = [Math.SQRT1_2, 0, 0, Math.SQRT1_2]; // +Z turned to −Y: X stays +X, Y becomes +Z
const CENTER: [number, number, number] = [0.3, 1, -0.2];
const SIZES: Record<AreaShape, [number, number]> = { rectangle: [1.2, 0.8], disc: [1.4, 0.8], tube: [1.5, 0.2] };

/** A scene of one baked area light of `shape`, 1 m above the ground, facing down. */
function scene(shape: AreaShape) {
  const [width, height] = SIZES[shape];
  return {
    format: "myco.scene@5",
    nodes: [
      {
        id: "lamp",
        name: "lamp",
        components: [
          { type: "engine.Transform", data: { position: CENTER, rotation: DOWN } },
          { type: "engine.Light", data: { type: "area", areaShape: shape, intensity: 2, width, height, bakeMode: "baked" } },
        ],
      },
    ],
  };
}

/** A 4 m quad on y = 0 facing +Y, its UV2 over the whole atlas (u along +X, v along +Z). */
function ground(light: Float32Array): BakeScene {
  const material = new Float32Array(MATERIAL_FLOATS);
  material.set([0.5, 0.5, 0.5, 1]);
  return {
    positions: Float32Array.of(-2, 0, -2, 2, 0, -2, 2, 0, 2, -2, 0, 2),
    normals: Float32Array.of(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0),
    uv2: Float32Array.of(0, 0, 1, 0, 1, 1, 0, 1),
    indices: Uint32Array.of(0, 1, 2, 0, 2, 3),
    triangles: Uint32Array.of(0, 0, 0, 0),
    materials: material,
    lights: light,
    environment: { width: 0, height: 0, data: new Float32Array(0) },
  };
}

describe("area light shapes in the bake's inputs (ADR 0785 §3.4)", () => {
  let engine: Engine | undefined;

  const open = async (shape: AreaShape) => {
    const { project } = await openTestProject({ [SCENE]: JSON.stringify(scene(shape)) });
    Assets.clearSources();
    Assets.addSource(project.assets);
    engine = await Engine.create({ headless: true });
    await SceneManager.load(SCENE);
    engine.step(1 / 60);
    return engine;
  };
  const inputs = (e: Engine) => sceneInputs(e.world, e.world.sceneNodes[0]!, DEFAULT_LIGHTMAP_SETTINGS);

  beforeEach(() => {
    Assets.clearSources();
  });
  afterEach(() => {
    engine?.dispose();
    engine = undefined;
    Assets.clearSources();
    closeTestProject();
  });

  const codes: Record<AreaShape, number> = { rectangle: LightType.rect, disc: LightType.disc, tube: LightType.tube };

  for (const shape of ["rectangle", "disc", "tube"] as const) {
    it(`a ${shape} light's record: its type code, radiance, centre, facing, width axis and size`, async () => {
      const e = await open(shape);
      const { lights, problems } = inputs(e);
      expect(problems).toEqual([]);
      expect(lights).toHaveLength(1);
      const f = lights[0]!.values;
      expect(f).toHaveLength(LIGHT_FLOATS);
      expect(f[0]).toBe(codes[shape]);
      // White at intensity 2 in the legacy unit: radiance 2, as the real-time light's.
      expect([...f.slice(1, 4)]).toEqual([2, 2, 2]);
      for (let k = 0; k < 3; k++) {
        expect(f[4 + k]).toBeCloseTo(CENTER[k]!, 5);
        expect(f[7 + k]).toBeCloseTo([0, -1, 0][k]!, 5);
        expect(f[10 + k]).toBeCloseTo([1, 0, 0][k]!, 5);
      }
      expect(f[17]).toBeCloseTo(SIZES[shape][0], 6);
      expect(f[18]).toBeCloseTo(SIZES[shape][1], 6);
      expect(f[19]).toBe(0);
    });
  }

  it("the input hash changes with the shape", async () => {
    const e = await open("rectangle");
    const hashes = new Set<string>();
    const light = e.world._componentsOfType(Light)[0]!;
    for (const shape of ["rectangle", "disc", "tube"] as const) {
      light.areaShape = shape;
      hashes.add(inputs(e).inputHash);
    }
    expect(hashes.size).toBe(3);
  });

  for (const shape of ["rectangle", "disc", "tube"] as const) {
    it(`the wasm core bakes a ${shape} light to the real-time shading's form factor times its radiance`, async () => {
      const e = await open(shape);
      const f = inputs(e).lights[0]!.values;
      const core = await loadWasmBakeCore();
      const loaded = await core.loadScene(ground(f));
      const n = 8;
      const r = await loaded.bakeAtlas({ atlas: 0, width: n, height: n, samples: shape === "tube" ? 65536 : 16384, bounces: 0, directional: false, denoise: false, seed: 3 });
      loaded.dispose();
      const [width, height] = SIZES[shape];
      // The real-time frame: the texel at the origin, its normal (+Y) as +Z; world (x, y, z) → (x, −z, y), right-handed.
      const toFrame = (v: readonly number[]): [number, number, number] => [v[0]!, -v[2]!, v[1]!];
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const px = -2 + (4 * (x + 0.5)) / n, pz = -2 + (4 * (y + 0.5)) / n;
          const form = ltcIntegrate(
            {
              shape,
              center: toFrame([CENTER[0] - px, CENTER[1], CENTER[2] - pz]),
              axisX: toFrame([1, 0, 0]),
              // The node's +Y after DOWN: +Z in the world.
              axisY: toFrame([0, 0, 1]),
              halfWidth: width / 2,
              halfHeight: height / 2,
            },
            [1, 0, 0, 0, 1, 0, 0, 0, 1],
          );
          const expected = 2 * form;
          const got = r.irradiance[(y * n + x) * 3]!;
          // Monte Carlo noise, plus, for the tube, the real-time side's thin-cylinder approximation: about 4 % under the
          // exact integral beneath this 0.2 m tube (the baker matches the exact one, lb-core's area_shapes tests).
          const rel = shape === "tube" ? 0.06 : 0.04;
          expect(Math.abs(got - expected), `${shape} texel (${x}, ${y}): ${got} vs ${expected}`).toBeLessThanOrEqual(rel * expected + 2e-3);
        }
      }
    });
  }
});
