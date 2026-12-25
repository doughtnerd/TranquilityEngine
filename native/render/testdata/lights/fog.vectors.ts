// The fog values' oracle (ADR 0827, task B9: "equals `FogFeature`"). Drives the real `FogFeature`
// (`src/engine/render/babylon/fog.ts`) headless on Babylon's NullEngine, as `renderFeatureAdapters.test.ts` does, over
// seeded `Fog` components, and writes what it leaves on the scene as vectors (`fog.vectors.txt`, beside this file);
// `native/render/crates/render-core/tests/lights_fog_vectors.rs` writes the same `Fog` fields into a `FrameSettings`
// and holds `fog_values` against them, to the bit.
//
//   npx vitest run --config native/render/testdata/lights/vitest.config.mts native/render/testdata/lights/fog.vectors.ts            (checks)
//   MYCO_WRITE_VECTORS=1 npx vitest run --config native/render/testdata/lights/vitest.config.mts native/render/testdata/lights/fog.vectors.ts   (writes)
//
// **What the layout leaves out**, so the cases leave it out too: the `lit` colour mode (the light reaching the fog is
// not in the frame's settings) and `IndoorFog` (the camera's zone is not), so every case is `constant` with a share of
// 1; and `Fog.volumetric` runs here (tier High, a scene frame registered) in the cases that ask for it, where the host
// writes `fog_flags::VOLUMETRIC` only when it runs. `useExactSrgbConversions` is Babylon's default, off.
//
// The file's format, one case a line (every float as the bits of its f32 in hex; "-" a value the case does not read:
// the scene's own state cannot be read, or the layout cannot tell it from no Fog):
//   case NAME MODE FLAGS COLOR(3) DISTANCE(4) HEIGHT(3) VOLUMETRIC(4) ALBEDO(4) WIND(3)   the `FrameSettings` fields
//        fog_mode, fog_flags, fog_color, fog_distance, height_fog, volumetric_fog, fog_albedo, fog_wind
//   => MODE START END DENSITY COLOR(3) LINEAR(3) SKY HEIGHT_ON HEIGHT(3) HEIGHT_COLOR(3) VOL_ON VOLUMETRIC(3)
//      ALBEDO(3) GRAPH(16)                                                                 the `FogValues`
// MODE is decimal (the scene's `fogMode`), HEIGHT_ON and VOL_ON are 0 or 1.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import { World } from "../../../../src/engine/core/World";
import { Assets, Color, Engine, Fog, GameObject, Graphics, SceneManager, Vector3 } from "../../../../src/engine/index";
import { FogFeature } from "../../../../src/engine/render/babylon/fog";
import { registerSceneFrame } from "../../../../src/engine/render/babylon/sceneDepthRegistry";
import { volumetricFogSettings } from "../../../../src/engine/render/babylon/volumetricFog";
import { heightFogOn } from "../../../../src/engine/render/babylon/heightFog";
import { FOG_FLAGS } from "../../../../src/engine/render/core/abi.generated";

const OUT = fileURLToPath(new URL("./fog.vectors.txt", import.meta.url));

/** The Park-Miller sequence the core's seeded tests use. */
class Sequence {
  constructor(private seed: number) {}
  next(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }
  /** A number in [lo, hi), as an f32. */
  in(lo: number, hi: number): number {
    return Math.fround(lo + (hi - lo) * this.next());
  }
  pick<T>(...of: T[]): T {
    return of[Math.min(Math.floor(this.next() * of.length), of.length - 1)]!;
  }
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
const bits = (x: number): string => {
  f32[0] = x;
  return u32[0]!.toString(16);
};

type Mode = "none" | "linear" | "exponential";
const MODE_VALUE: Record<Mode, number> = { none: 0, linear: 1, exponential: 2 };

/** A case's `Fog` fields (every number an f32). */
interface Case {
  name: string;
  /** No Fog component at all. */
  absent?: boolean;
  mode: Mode;
  color: [number, number, number];
  near: number;
  far: number;
  density: number;
  affectsSkybox: boolean;
  skyboxFog: number;
  heightFog: boolean;
  heightFogDensity: number;
  heightFogBase: number;
  heightFogFalloff: number;
  volumetric: boolean;
  volumetricDistance: number;
  albedo: [number, number, number];
  anisotropy: number;
  ambient: number;
  noise: number;
  noiseScale: number;
  wind: [number, number, number];
}

const base = (name: string, over: Partial<Case> = {}): Case => ({
  name, mode: "linear", color: [0.7, 0.75, 0.8].map(Math.fround) as Case["color"], near: 10, far: 100, density: Math.fround(0.02),
  affectsSkybox: false, skyboxFog: 1, heightFog: false, heightFogDensity: Math.fround(0.05), heightFogBase: 0,
  heightFogFalloff: Math.fround(0.2), volumetric: false, volumetricDistance: 100, albedo: [1, 1, 1], anisotropy: Math.fround(0.2),
  ambient: 1, noise: 0.5, noiseScale: 12, wind: [1, 0, Math.fround(0.4)], ...over,
});
const f = Math.fround;

function seeded(): Case[] {
  const cases: Case[] = [
    { ...base("nofog"), absent: true },
    base("inert", { mode: "none" }),
    base("none-height", { mode: "none", heightFog: true }),
    base("none-height-sky", { mode: "none", heightFog: true, affectsSkybox: true, skyboxFog: f(0.6) }),
    base("linear"),
    base("linear-near-gt-far", { near: 80, far: 20 }),
    base("linear-near-eq-far", { near: 50, far: 50 }),
    base("linear-negative-near", { near: -15, far: 60 }),
    base("linear-negative-far", { near: 5, far: -3 }),
    base("exponential", { mode: "exponential", density: f(0.1) }),
    base("exponential-thick", { mode: "exponential", density: f(0.7), color: [f(0.2), f(0.9), f(0.05)] }),
    base("exponential-negative", { mode: "exponential", density: f(-0.3) }),
    base("sky-on", { mode: "exponential", affectsSkybox: true, skyboxFog: f(0.5) }),
    base("sky-off-amount-set", { mode: "exponential", affectsSkybox: false, skyboxFog: f(0.5) }),
    base("sky-over-one", { affectsSkybox: true, skyboxFog: f(3.5) }),
    base("sky-negative", { affectsSkybox: true, skyboxFog: f(-0.4) }),
    base("sky-zero", { affectsSkybox: true, skyboxFog: 0 }),
    base("height", { heightFog: true }),
    base("height-exponential", { mode: "exponential", heightFog: true, heightFogDensity: f(0.12), heightFogBase: f(-7.5), heightFogFalloff: f(0.35) }),
    base("height-negative-density", { heightFog: true, heightFogDensity: f(-0.2) }),
    base("height-falloff-zero", { heightFog: true, heightFogFalloff: 0 }),
    base("height-falloff-negative", { heightFog: true, heightFogFalloff: f(-0.5) }),
    base("height-falloff-tiny", { heightFog: true, heightFogFalloff: f(0.00005) }),
    base("height-off-values-set", { heightFog: false, heightFogDensity: f(0.3), heightFogBase: 12 }),
    base("black", { mode: "exponential", color: [0, 0, 0] }),
    base("white", { mode: "exponential", color: [1, 1, 1] }),
    base("volumetric", { mode: "exponential", volumetric: true }),
    base("volumetric-height", { mode: "exponential", volumetric: true, heightFog: true, heightFogDensity: f(0.08), heightFogBase: f(3), heightFogFalloff: f(0.5), albedo: [f(0.9), f(0.5), f(0.2)] }),
    base("volumetric-height-negative", { volumetric: true, heightFog: true, heightFogDensity: f(-1), heightFogFalloff: f(-2) }),
    base("volumetric-aniso-high", { volumetric: true, anisotropy: f(1.7) }),
    base("volumetric-aniso-low", { volumetric: true, anisotropy: f(-4) }),
    base("volumetric-ambient-over", { volumetric: true, ambient: f(2.5) }),
    base("volumetric-ambient-under", { volumetric: true, ambient: f(-1) }),
    base("volumetric-noise-over", { volumetric: true, noise: f(1.8) }),
    base("volumetric-noise-under", { volumetric: true, noise: f(-0.6) }),
    base("volumetric-noisescale-zero", { volumetric: true, noiseScale: 0 }),
    base("volumetric-noisescale-tiny", { volumetric: true, noiseScale: f(0.004) }),
    base("volumetric-distance-small", { volumetric: true, volumetricDistance: f(0.25) }),
    base("volumetric-distance-negative", { volumetric: true, volumetricDistance: f(-40) }),
    base("volumetric-wind", { volumetric: true, wind: [f(-3.25), f(0.5), f(8)] }),
    base("volumetric-none-mode", { mode: "none", volumetric: true, heightFog: true }),
  ];
  const r = new Sequence(20260101);
  for (let i = 0; i < 24; i++) {
    cases.push(base(`random-${i}`, {
      mode: r.pick<Mode>("none", "linear", "exponential"),
      color: [r.in(0, 1), r.in(0, 1), r.in(0, 1)],
      near: r.in(-20, 120), far: r.in(-20, 400), density: r.in(-0.2, 0.9),
      affectsSkybox: r.next() < 0.5, skyboxFog: r.in(-1, 2),
      heightFog: r.next() < 0.5, heightFogDensity: r.in(-0.3, 1), heightFogBase: r.in(-50, 50), heightFogFalloff: r.in(-0.5, 2),
      volumetric: r.next() < 0.5, volumetricDistance: r.in(-10, 400),
      albedo: [r.in(0, 1), r.in(0, 1), r.in(0, 1)],
      anisotropy: r.in(-2, 2), ambient: r.in(-1, 2), noise: r.in(-1, 2), noiseScale: r.in(-5, 40),
      wind: [r.in(-5, 5), r.in(-5, 5), r.in(-5, 5)],
    }));
  }
  return cases;
}

/** The scene's state a `heightFog` plugin binds (the only reader of the height fog's values), when it is on. */
function boundHeightFog(scene: Scene): { height: number[]; color: number[] } | null {
  if (!heightFogOn(scene)) return null;
  const plugin = new PBRMaterial("m", scene).pluginManager!.getPlugin("MycoHeightFog") as unknown as {
    bindForSubMesh(ubo: unknown, s: unknown, engine: unknown, subMesh: unknown): void;
  };
  let height: number[] = [], color: number[] = [];
  const ubo = {
    updateFloat4: (n: string, x: number, y: number, z: number) => {
      if (n === "mycoHeightFog") height = [x, y, z];
      else if (n === "mycoHeightFogColor") color = [x, y, z];
    },
    updateFloatArray() {},
  };
  plugin.bindForSubMesh(ubo, scene, scene.getEngine(), { effect: { defines: "#define MYCO_HEIGHT_FOG" } });
  return { height, color };
}

async function lines(): Promise<string[]> {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  const engine = await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  const babylon = new NullEngine();
  const scene = new Scene(babylon);
  Graphics.quality = "High";
  registerSceneFrame(scene, {} as never); // a frame graph to run the froxels on
  const fog = new FogFeature({ scene, lighting: { contribute: () => {} } });
  const out: string[] = [];
  try {
    for (const c of seeded()) {
      const node = c.absent ? null : GameObject.create("fog");
      node?.addBehavior(Fog, {
        mode: c.mode, color: new Color(...c.color, 1), near: c.near, far: c.far, density: c.density,
        affectsSkybox: c.affectsSkybox, skyboxFog: c.skyboxFog, heightFog: c.heightFog, heightFogDensity: c.heightFogDensity,
        heightFogBase: c.heightFogBase, heightFogFalloff: c.heightFogFalloff, volumetric: c.volumetric,
        volumetricDistance: c.volumetricDistance, albedo: new Color(...c.albedo, 1), anisotropy: c.anisotropy, ambient: c.ambient,
        noise: c.noise, noiseScale: c.noiseScale, wind: new Vector3(...c.wind),
      });
      engine.step(1 / 60);
      fog.sync(World.require());
      const v = volumetricFogSettings(scene);
      let flags = 0;
      if (c.heightFog) flags |= FOG_FLAGS.HEIGHT;
      if (c.affectsSkybox) flags |= FOG_FLAGS.AFFECTS_SKYBOX;
      if (v) flags |= FOG_FLAGS.VOLUMETRIC;
      const present = !c.absent;
      const inputs = [
        MODE_VALUE[present ? c.mode : "none"], flags,
        ...(present ? c.color : [0, 0, 0]).map(bits),
        ...(present ? [c.near, c.far, c.density, c.skyboxFog] : [0, 0, 0, 0]).map(bits),
        ...(present ? [c.heightFogDensity, c.heightFogBase, c.heightFogFalloff] : [0, 0, 0]).map(bits),
        ...(present ? [c.volumetricDistance, c.anisotropy, c.ambient, c.noise] : [0, 0, 0, 0]).map(bits),
        ...(present ? [...c.albedo, c.noiseScale] : [0, 0, 0, 0]).map(bits),
        ...(present ? c.wind : [0, 0, 0]).map(bits),
      ];
      // Where the layout cannot tell the Fog from none (no distance fog, height fog, sky fade or volumetric fog), the
      // values it leaves are unseen: only what the frame sees (mode, sky, height, volumetric) is held.
      const inert = !present || (c.mode === "none" && flags === 0);
      const sky = fog.skyFog()?.amount ?? 0;
      const dash = (n: number) => Array<string>(n).fill("-");
      const linear = scene.fogColor; // (sRGB, what Babylon is handed)
      const bound = boundHeightFog(scene);
      // The fog's linear colour is what height fog is given (non-lit): the scene's own state holds it only through that.
      const lin = bound ? bound.color.map(bits) : null;
      const expected = [
        scene.fogMode,
        ...(inert ? dash(9) : [bits(scene.fogStart), bits(scene.fogEnd), bits(scene.fogDensity), bits(linear.r), bits(linear.g), bits(linear.b), ...(lin ?? dash(3))]),
      ];
      // `linear` and `height_color` are the one colour: read from the height fog's binding, or "-" without height fog.
      expected.push(bits(sky), heightFogOn(scene) ? "1" : "0");
      if (inert || !bound) expected.push(...dash(6));
      else expected.push(...bound.height.map(bits), ...bound.color.map(bits));
      expected.push(v ? "1" : "0");
      if (v) {
        expected.push(bits(v.distance), bits(v.anisotropy), bits(v.ambient), ...v.albedo.map(bits), ...Array.from(v.fog, bits));
      } else expected.push(...dash(3 + 3 + 16).map(() => "0"));
      out.push(`case ${c.name} ${inputs.join(" ")} => ${expected.join(" ")}`);
      if (node) GameObject.destroy(node);
      engine.step(1 / 60);
    }
  } finally {
    fog.dispose();
    scene.dispose();
    babylon.dispose();
    engine.dispose();
    Graphics.quality = Graphics.defaultQuality;
  }
  return out;
}

describe("the fog values' vectors, from FogFeature (ADR 0827, task B9)", () => {
  it("are what FogFeature leaves on the scene for the seeded Fogs", async () => {
    const text = (await lines()).join("\n") + "\n";
    if (process.env.MYCO_WRITE_VECTORS === "1" || !existsSync(OUT)) {
      writeFileSync(OUT, text);
      return;
    }
    // A checkout may hold the file with Windows line endings (git's autocrlf): the lines are compared, not the endings.
    expect(readFileSync(OUT, "utf8").replace(/\r\n/g, "\n") === text, "the committed vectors are not what FogFeature leaves now").toBe(true);
  });
});
