import { describe, expect, it } from "vitest";
import { Assets } from "../scene/Assets";
import { Environment, Light } from "../render/components";
import { SKY_PRESETS, skyPreset } from "../sky/presets";
import { Sky } from "../../plugins/sky/runtime/Sky";
import { GameObject, Vector3 } from "../index";
import { World } from "../core/World";
import { defaultSky, formatSky, hexToLinear, isSkyPath, parseSky, SKY_FORMAT } from "../sky/skyFormat";
import { anglesFromDirection, bodyDirections, directionFromAngles, hoursApart, moonPhase, SkyBakeScheduler, skyLight, starRotation, sunAngles, sunElevation, sunTint, transmittance } from "../sky/skyMath";

const near = (a: number, b: number, eps = 1e-3) => expect(Math.abs(a - b)).toBeLessThan(eps);

describe("sky format", () => {
  it("round-trips the default sky and every preset", () => {
    for (const s of [defaultSky(), ...SKY_PRESETS.map((p) => skyPreset(p.id))]) {
      const text = formatSky(s);
      expect(JSON.parse(text).format).toBe(SKY_FORMAT);
      const back = parseSky(JSON.parse(text), "x.sky.json");
      expect(back.problems).toEqual([]);
      expect(back.settings).toEqual(s);
    }
  });

  it("reads bad values as defaults with warnings, and clamps numbers", () => {
    const { settings, problems } = parseSky({ mode: "plasma", sun: { timeOfDay: 30, latitude: "north" }, sunDisc: { color: "red" }, exposure: 99, lighting: { bakeSize: 100 }, clouds: [{ coverage: 2 }, {}, {}] }, "a.sky.json");
    expect(settings.mode).toBe("atmosphere");
    expect(settings.sun.timeOfDay).toBe(24);
    expect(settings.sun.latitude).toBe(defaultSky().sun.latitude);
    expect(settings.sunDisc.color).toBe(defaultSky().sunDisc.color);
    expect(settings.exposure).toBe(16);
    expect(settings.lighting.bakeSize).toBe(128);
    expect(settings.clouds).toHaveLength(2);
    expect(settings.clouds[0].coverage).toBe(1);
    expect(problems.map((p) => p.message).join("\n")).toMatch(/mode.*sun\.latitude.*sunDisc\.color|mode/s);
    expect(problems.length).toBeGreaterThanOrEqual(4);
  });

  it("reads volumetric cloud layers (ADR 0689): flat by default, the shell kept at least 100 m thick, bad types reported", () => {
    expect(defaultSky().clouds[0]).toMatchObject({ type: "flat", bottom: 1500, top: 4000 });
    const { settings, problems } = parseSky({ format: SKY_FORMAT, clouds: [{ type: "volumetric", bottom: 2000, top: 6000, cloudType: 2 }, { type: "puffy", bottom: 3000, top: 3010 }] }, "c.sky.json");
    expect(settings.clouds[0]).toMatchObject({ type: "volumetric", bottom: 2000, top: 6000, cloudType: 1 });
    expect(settings.clouds[1]).toMatchObject({ type: "flat", bottom: 3000, top: 3100 });
    const text = problems.map((p) => p.message).join("\n");
    expect(text).toMatch(/clouds\[1\]\.type isn't one of flat, volumetric/);
    expect(text).toMatch(/clouds\[1\]\.top is less than 100 m above its bottom/);
    expect(problems).toHaveLength(2);
    // A sky written before volumetric layers reads them as flat, without problems.
    const old = parseSky({ format: SKY_FORMAT, clouds: [{ coverage: 0.5, altitude: 3 }] });
    expect(old.problems).toEqual([]);
    expect(old.settings.clouds[0]).toMatchObject({ type: "flat", coverage: 0.5, altitude: 3 });
  });

  it("reads a non-object as the default sky with an error", () => {
    const r = parseSky(42, "b.sky.json");
    expect(r.settings).toEqual(defaultSky());
    expect(r.problems[0].severity).toBe("error");
  });

  it("knows sky paths, bake sizes and colours", () => {
    expect(isSkyPath("skies/Day.SKY.JSON")).toBe(true);
    expect(isSkyPath("skies/day.json")).toBe(false);
    const bakeSize = (size: number) => parseSky({ format: SKY_FORMAT, lighting: { bakeSize: size } }).settings.lighting.bakeSize;
    expect(bakeSize(100)).toBe(128);
    expect(bakeSize(1000)).toBe(512);
    expect(bakeSize(1)).toBe(32);
    expect(hexToLinear("#ffffff")).toEqual([1, 1, 1]);
    near(hexToLinear("#808080")[0], 0.2159);
  });
});

describe("sky maths", () => {
  it("points directions with +Z north and +X east (left-handed, ADR 0164)", () => {
    const north = directionFromAngles(0, 0);
    near(north[2], 1);
    const east = directionFromAngles(0, 90);
    near(east[0], 1);
    near(directionFromAngles(90, 0)[1], 1);
    near(directionFromAngles(0, 0, 90)[0], 1); // north turned to +X
  });

  it("puts the sun due south at noon in the north, east in the morning, below at midnight", () => {
    const sky = defaultSky();
    sky.sun.latitude = 45;
    sky.sun.dayOfYear = 80; // equinox-ish
    const noon = sunAngles(sky, 12);
    near(noon.azimuth, 180, 0.5);
    near(noon.elevation, 45, 1.5);
    const morning = sunAngles(sky, 9);
    expect(morning.azimuth).toBeGreaterThan(90);
    expect(morning.azimuth).toBeLessThan(180);
    expect(sunAngles(sky, 0).elevation).toBeLessThan(-30);
    sky.sun.placement = "manual";
    sky.sun.elevation = 10;
    sky.sun.azimuth = 270;
    expect(sunAngles(sky, 3)).toEqual({ elevation: 10, azimuth: 270 });
  });

  it("puts a full moon opposite the sun", () => {
    const sky = defaultSky();
    sky.moon.phase = 0.5;
    const { sun, moon } = bodyDirections(sky, 12);
    expect(sun[1]).toBeGreaterThan(0);
    expect(moon[1]).toBeLessThan(0);
    sky.moon.autoPhase = true;
    const p = moonPhase(sky);
    expect(p).toBeGreaterThanOrEqual(0);
    expect(p).toBeLessThan(1);
  });

  it("reddens and dims sunlight near the horizon", () => {
    const high = transmittance(90);
    const low = transmittance(2);
    expect(low[2] / low[0]).toBeLessThan(high[2] / high[0]);
    expect(low[1]).toBeLessThan(high[1]);
  });

  it("lights the scene with the sun by day and the moon at night", () => {
    const sky = defaultSky();
    const day = skyLight(sky, 12);
    expect(day.body).toBe("sun");
    near(day.intensity, sky.lighting.sunIntensity, 0.8);
    expect(day.direction[1]).toBeGreaterThan(0.5);
    sky.clouds = [];
    sky.moon.phase = 0.5;
    const night = skyLight(sky, 0);
    expect(night.body).toBe("moon");
    expect(night.intensity).toBeGreaterThan(0);
    expect(night.intensity).toBeLessThanOrEqual(sky.lighting.moonIntensity);
    sky.moon.enabled = false;
    expect(skyLight(sky, 0).intensity).toBe(0);
  });

  it("dims the sun by marched volumetric clouds' shadow instead of their coverage (ADR 0689)", () => {
    const sky = defaultSky();
    sky.clouds = [{ ...sky.clouds[0]!, type: "volumetric", coverage: 1, density: 1 }];
    const byCover = skyLight(sky, 12).intensity;
    const clear = skyLight({ ...sky, clouds: [] }, 12).intensity;
    near(byCover, clear * 0.25);
    near(skyLight(sky, 12, 1).intensity, clear);
    near(skyLight(sky, 12, 0.4).intensity, clear * 0.4);
    // Flat layers still dim by their coverage.
    sky.clouds.push({ ...sky.clouds[0]!, type: "flat", coverage: 1, density: 1 });
    near(skyLight(sky, 12, 1).intensity, clear * 0.25);
  });

  it("turns the stars about the pole", () => {
    const sky = defaultSky();
    const m = starRotation(sky, 3);
    // Orthonormal columns.
    for (let c = 0; c < 3; c++) near(Math.hypot(m[c * 3], m[c * 3 + 1], m[c * 3 + 2]), 1);
    const pole = directionFromAngles(sky.sun.latitude, 0);
    const out = [0, 1, 2].map((r) => m[r] * pole[0] + m[3 + r] * pole[1] + m[6 + r] * pole[2]);
    // Star-sphere axes are the world's mirrored in z (the star field kept its picture, ADR 0164).
    for (let i = 0; i < 3; i++) near(out[i], i === 2 ? -pole[i] : pole[i]);
    // The determinant is -1: a turn after a mirror.
    const det = m[0] * (m[4] * m[8] - m[7] * m[5]) - m[3] * (m[1] * m[8] - m[7] * m[2]) + m[6] * (m[1] * m[5] - m[4] * m[2]);
    near(det, -1);
  });

  it("schedules bakes on change and after the clock moves, throttled", () => {
    const sky = defaultSky();
    sky.lighting.rebakeInterval = 1;
    sky.lighting.rebakeHours = 0.5;
    const s = new SkyBakeScheduler();
    expect(s.update(0, sky, 10)).toBe(true);
    expect(s.update(0.1, sky, 10)).toBe(false);
    expect(s.update(5, sky, 10.4)).toBe(false); // under the threshold
    expect(s.update(5, sky, 10.6)).toBe(true);
    sky.exposure = 1;
    expect(s.update(5.5, sky, 10.6)).toBe(false); // throttled
    expect(s.update(6.1, sky, 10.6)).toBe(true);
    s.invalidate();
    expect(s.update(6.2, sky, 10.6)).toBe(true);
    expect(hoursApart(23.5, 0.5)).toBe(1);
    sky.sun.timeOfDay = 3; // the asset's time of day isn't a setting that rebakes; the clock passed in is
    expect(s.update(10, sky, 10.6)).toBe(false);
    s.request(); // ADR 0809: something outside the settings (the World's Fog) changed: a bake, still throttled
    expect(s.update(10.5, sky, 10.6)).toBe(true);
    s.request();
    expect(s.update(10.8, sky, 10.6)).toBe(false);
    expect(s.update(11.6, sky, 10.6)).toBe(true);
    expect(s.update(13, sky, 10.6)).toBe(false);
  });

  it("rebakes after the clock runs a threshold over 12 hours, which two clock times are never apart", () => {
    const sky = defaultSky();
    sky.lighting.rebakeInterval = 0;
    sky.lighting.rebakeHours = 18;
    const s = new SkyBakeScheduler();
    let bakes = 0;
    // A day cycle at an hour a second, sampled eight times a second (exact in binary), over a day and a half.
    for (let i = 0; i <= 288; i++) if (s.update(i / 8, sky, (6 + i / 8) % 24)) bakes++;
    expect(bakes).toBe(3); // the first, then 18 and 36 hours on
    // Backwards, the same.
    const back = new SkyBakeScheduler();
    bakes = 0;
    for (let i = 0; i <= 288; i++) if (back.update(i / 8, sky, (((6 - i / 8) % 24) + 24) % 24)) bakes++;
    expect(bakes).toBe(3);
  });
});

describe("Sky component", () => {
  it("follows the asset's time until timeOfDay is set, then runs the day cycle from it", () => {
    const sky = new Sky();
    sky.settings = skyPreset("night");
    expect(sky.currentTime).toBe(23.5);
    sky.settings = skyPreset("sunset");
    expect(sky.currentTime).toBeCloseTo(19.3);
    sky.timeOfDay = 18.5;
    expect(sky.currentTime).toBe(18.5);
    sky.timeOfDay = 25; // wraps
    expect(sky.currentTime).toBe(1);
    expect(sky.sunDirection.y).toBeLessThan(0);
    sky.timeOfDay = 12;
    expect(sky.sunDirection.y).toBeGreaterThan(0);
    expect(sky.light.body).toBe("sun");
    const before = sky._rebakes;
    sky.rebake();
    expect(sky._rebakes).toBe(before + 1);
  });

  it("carries on from where the sky is when the day speed changes, at the speed it ran at until then", () => {
    const world = new World("runtime", { time: { fixedDeltaTime: 1 / 60, maxSubSteps: 5, maxFrameTime: 1000 } });
    const previous = World.active;
    World.active = world;
    try {
      const sky = GameObject.create("Sky").addComponent(Sky);
      sky.timeOfDay = 12;
      expect(sky.currentTime).toBe(12);
      world.step(100); // stopped (daySpeed 0) for 100 s
      expect(sky.currentTime).toBe(12);
      sky.daySpeed = 0.1;
      expect(sky.currentTime).toBeCloseTo(12);
      world.step(10);
      expect(sky.currentTime).toBeCloseTo(13);
      sky.daySpeed = 0.2; // 13 h after 10 s at 0.1, then 0.2 from there
      expect(sky.currentTime).toBeCloseTo(13);
      world.step(5);
      expect(sky.currentTime).toBeCloseTo(14);
    } finally {
      World.active = previous;
    }
  });

  it("keeps script edits while the Environment names a sky that isn't there, and copies the asset once it is", () => {
    const world = new World("runtime");
    const previous = World.active;
    World.active = world;
    const PATH = "skies/later.sky.json";
    const BAD = "skies/bad.sky.json";
    const sources = [Assets.fromObject({ [BAD]: "not a sky" })];
    Assets.addSource(sources[0]);
    try {
      const env = GameObject.create("Env").addComponent(Environment);
      env.map = `asset:${PATH}`;
      const sky = GameObject.create("Sky").addComponent(Sky);
      sky.settings.exposure = 2;
      expect(sky.settings.exposure).toBe(2);

      // The asset arrives: the sky takes it as saved.
      sources.push(Assets.fromObject({ [PATH]: JSON.parse(formatSky(skyPreset("night"))) }));
      Assets.addSource(sources[1]);
      expect(sky.settings.sun.timeOfDay).toBe(23.5);
      sky.settings.exposure = 3;
      expect(sky.settings.exposure).toBe(3);

      // A sky asset that isn't a JSON object reads as the default sky; edits to it stay too.
      env.map = `asset:${BAD}`;
      sky.settings.exposure = 4;
      expect(sky.settings.exposure).toBe(4);
    } finally {
      for (const s of sources) Assets.removeSource(s);
      World.active = previous;
    }
  });
});


describe("sky uniforms and cubemaps", async () => {
  const { packSkyUniforms } = await import("../render/sky/skyUniforms");
  const { SKY_UNIFORMS } = await import("../render/sky/skySource");
  const { parseCubemap, formatCubemap } = await import("../sky/cubemapFormat");
  const { environmentKind } = await import("../render/babylon/environmentRig");
  const at = (u: Float32Array, name: string) => Array.from(u.slice(SKY_UNIFORMS.indexOf(name as never) * 4, SKY_UNIFORMS.indexOf(name as never) * 4 + 4));
  const frame = (over = {}) => ({ settings: defaultSky(), time: 12, seconds: 0, rotation: 0, intensity: 1, fog: null, baking: false, moonTexture: false, milkyWayTexture: false, ...over });

  it("lights the ground below the horizon like a level surface: its albedo times the sky's light (ADR 0705)", () => {
    const s = defaultSky();
    s.mode = "atmosphere";
    s.physicalUnits = true;
    s.exposure = 1;
    const albedo = hexToLinear(s.atmosphere.groundColor);
    const ground = (time: number) => at(packSkyUniforms(frame({ settings: s, time, baking: true })), "groundCol").slice(0, 3);
    expect(at(packSkyUniforms(frame({ settings: s })), "groundAlb").slice(0, 3).map((v) => +v.toFixed(5))).toEqual(albedo.map((v) => +v.toFixed(5)));
    // At noon: the driven light on a level surface, over π, in the atmosphere's units (no physical scale, no exposure).
    const light = skyLight(s, 12);
    const noon = ground(12);
    for (let i = 0; i < 3; i++) expect(noon[i]).toBeCloseTo((albedo[i]! * light.color[i]! * (light.intensity / 33333.333) * light.direction[1]!) / Math.PI / 2, 4);
    // A low sun lights it far less; the physical sky's scale doesn't reach it (a 100,000 lux sun isn't 100,000 times brighter ground).
    expect(ground(18.5)[0]!).toBeLessThan(noon[0]! / 3);
    expect(noon[0]!).toBeLessThan(1);
  });

  it("takes a lit Fog's colour as nits, and scales a constant one by the physical sky's scale (ADR 0701, 0686)", () => {
    const s = defaultSky();
    s.physicalUnits = true;
    const fogCol = (lit: boolean) => at(packSkyUniforms(frame({ settings: s, fog: { color: [0.5, 0.4, 0.3], amount: 0.3, lit } })), "fogCol").slice(0, 3);
    expect(fogCol(true).map((v) => +v.toFixed(4))).toEqual([0.5, 0.4, 0.3]);
    expect(fogCol(false)[0]).toBeCloseTo(0.5 * (100000 / 3), 0);
  });

  it("packs the sun, mode, exposure, fog and bake flags", () => {
    const u = packSkyUniforms(frame());
    expect(u).toHaveLength(SKY_UNIFORMS.length * 4);
    expect(at(u, "sunDir")[1]).toBeGreaterThan(0.5);
    expect(at(u, "sunDir")[3]).toBe(0);
    expect(at(u, "skyOut")).toEqual([1, 0, 0, 0]);
    const baked = packSkyUniforms(frame({ baking: true, intensity: 3, fog: { color: [1, 0, 0], amount: 0.5 } }));
    expect(at(baked, "skyOut")).toEqual([1, 0, 0, 0]); // no skybox intensity; no z flip in the left-handed scene (ADR 0164)
    expect(at(baked, "moonDir")[3]).toBe(1);
    expect(at(baked, "fogCol").slice(0, 3)).toEqual([1, 0, 0]);
    expect(at(baked, "fogShape")[1]).toBe(0.5);
    const s = defaultSky();
    s.mode = "gradient";
    s.exposure = 1;
    s.clouds = [];
    const g = packSkyUniforms(frame({ settings: s, intensity: 2 }));
    expect(at(g, "sunDir")[3]).toBe(1);
    expect(at(g, "skyOut")[0]).toBe(4);
    expect(at(g, "cloudADrift")[2]).toBe(0);
  });

  it("tints the drawn sun as the scene light's sun: one elevation and tint (ADR 0493)", () => {
    for (const mode of ["atmosphere", "gradient"] as const) {
      const s = defaultSky();
      s.mode = mode;
      s.sunDisc.color = "#ffffff";
      for (const time of [6.5, 8, 12]) {
        const el = sunElevation(bodyDirections(s, time).sun);
        const tint = sunTint(s, el);
        expect(at(packSkyUniforms(frame({ settings: s, time })), "sunTint").slice(0, 3)).toEqual(Array.from(new Float32Array(tint)));
        // The scene light's sun colour is the same tint, normalised to its brightest channel.
        const light = skyLight(s, time);
        if (light.body === "sun") light.color.forEach((c, i) => near(c, tint[i]! / Math.max(...tint)));
      }
    }
    expect(sunElevation([0, 1, 0])).toBe(90);
    expect(sunElevation([0, 2, 0])).toBe(90); // clamped
    const g = defaultSky();
    g.mode = "gradient";
    expect(sunTint(g, 45)).toEqual([1, 1, 1]);
    expect(sunTint(g, 0)).toEqual([1, 0.7, 0.4]);
  });

  it("lights the sky and the scene with one sun when physical: the sky's sun is the light's through the zenith (ADR 0721)", () => {
    const s = defaultSky();
    s.mode = "atmosphere";
    s.physicalUnits = true;
    s.sunDisc.color = "#ff8000"; // the disc's colour tints only the drawn disc
    const t0 = transmittance(90, s.atmosphere.rayleigh, s.atmosphere.mie, 1); // with the ozone layer (ADR 0727)
    const top = s.lighting.sunIntensity / ((t0[0] + t0[1] + t0[2]) / 3);
    expect(at(packSkyUniforms(frame({ settings: s })), "sunTint")[3]).toBeCloseTo(top, 4);
    expect(top).toBeGreaterThan(s.lighting.sunIntensity);
    expect(top).toBeLessThan(s.lighting.sunIntensity * 1.6); // a clear sky lets most of the sun through
    // The scene light is the transmittance alone, per channel: intensity × colour = sunIntensity × the tint.
    s.clouds = [];
    for (const time of [8, 12, 18.5]) {
      const light = skyLight(s, time);
      const tint = sunTint(s, sunElevation(light.direction));
      expect(sunElevation(light.direction)).toBeGreaterThan(3); // past the horizon fade
      for (let i = 0; i < 3; i++) near((light.intensity / 33333.333) * light.color[i]!, s.lighting.sunIntensity * tint[i]!);
    }
    // An artistic sky keeps its constant.
    s.physicalUnits = false;
    expect(at(packSkyUniforms(frame({ settings: s })), "sunTint")[3]).toBe(30);
  });

  it("lights a physical sky's clouds in its own units: the sun over 4π and the bake's sky light (ADR 0725)", async () => {
    const { cloudLight } = await import("../sky/skyMath");
    const s = defaultSky();
    s.mode = "atmosphere";
    s.physicalUnits = true;
    const light = skyLight({ ...s, clouds: [] }, 12);
    const { lit, ambient } = cloudLight(s, 12, [0.02, 0.03, 0.05]);
    for (let i = 0; i < 3; i++) near(lit[i]!, (light.intensity / 33333.333) * light.color[i]! / (4 * Math.PI));
    expect(ambient).toEqual([0.02, 0.03, 0.05]);
    // Before the first bake: the artistic blue at the sky's scale (its sun over the artistic one).
    const early = cloudLight(s, 12).ambient;
    expect(early[2]).toBeGreaterThan(early[0]!);
    expect(early[2]).toBeLessThan(0.5 * 0.2);
    // An artistic sky keeps its values, whatever the bake says.
    s.physicalUnits = false;
    expect(cloudLight(s, 12, [9, 9, 9]).ambient[0]).toBeLessThan(1);
  });

  it("takes fewer steps on lower quality tiers, but always bakes at full quality", async () => {
    const { SKY_QUALITY } = await import("../render/sky/skyUniforms");
    expect(at(packSkyUniforms(frame()), "quality").slice(0, 3)).toEqual([12, 6, 5]);
    expect(at(packSkyUniforms(frame({ level: "low" })), "quality").slice(0, 3)).toEqual([6, 3, 3]);
    expect(at(packSkyUniforms(frame({ level: "low", baking: true })), "quality").slice(0, 3)).toEqual([12, 6, 5]);
    expect(SKY_QUALITY.low.maxBakeSize).toBeLessThan(SKY_QUALITY.high.maxBakeSize);
    for (const q of Object.values(SKY_QUALITY)) expect(q.viewSteps).toBeLessThanOrEqual(12); // the shaders' loop bounds
  });

  it("marks volumetric layers for the march only on a tier that marches, and packs the march's view (ADR 0689)", () => {
    const s = defaultSky();
    s.clouds = [{ ...s.clouds[0]!, type: "volumetric" }, { ...s.clouds[0]! }];
    const rows = Array.from({ length: 16 }, (_, i) => i);
    const off = packSkyUniforms(frame({ settings: s, cloudQuality: "off", clouds: { rows } }));
    expect(at(off, "cloudADrift")[3]).toBe(0); // drawn flat
    expect(at(off, "cloudVol")[0]).toBe(0);
    const on = packSkyUniforms(frame({ settings: s, cloudQuality: "medium", clouds: { rows } }));
    expect(at(on, "cloudADrift")[3]).toBe(1);
    expect(at(on, "cloudBDrift")[3]).toBe(0); // the flat layer
    expect(at(on, "cloudVol")[0]).toBe(1);
    expect(at(on, "cloudVP2")).toEqual([8, 9, 10, 11]);
    expect(at(on, "cloudView")).toEqual([1, 1, 1, 1]); // rows of the view-projection alone: the whole target
    // ADR 0821 gap 38: the march covers a part of its targets (shares, then the farthest read): the sky reads only that part.
    const part = packSkyUniforms(frame({ settings: s, cloudQuality: "medium", clouds: { rows: [...rows, 0.5, 0.25, 0.375, 0.125] } }));
    expect(at(part, "cloudView")).toEqual([0.5, 0.25, 0.375, 0.125]);
    // Not marched yet: the volumetric layer still draws flat where the march doesn't reach, so it stays marked.
    expect(at(packSkyUniforms(frame({ settings: s, cloudQuality: "medium", clouds: null })), "cloudVol")[0]).toBe(0);
  });

  it("declares the clouds' composite in the drawn sky and their inline march in the bake only (ADR 0689)", async () => {
    const { ShaderStore } = await import("@babylonjs/core/Engines/shaderStore.js");
    await import("../render/babylon/sky/skyShader"); // registers the programs
    const { SKY_BAKE_SAMPLERS, SKY_BAKE_UNIFORMS, SKY_BAKE_DEFINE } = await import("../render/sky/skySource");
    const glsl = ShaderStore.ShadersStore.mycoSkyFragmentShader!;
    const wgsl = ShaderStore.ShadersStoreWGSL.mycoSkyFragmentShader!;
    const bakeGlsl = ShaderStore.ShadersStore.mycoSkyBakeFragmentShader!;
    const bakeWgsl = ShaderStore.ShadersStoreWGSL.mycoSkyBakeFragmentShader!;
    expect(glsl).toContain("uniform sampler2D cloudTex;");
    expect(wgsl).toContain("var cloudTex: texture_2d<f32>;");
    for (const u of SKY_BAKE_UNIFORMS) {
      expect(bakeGlsl).toContain(`uniform vec4 ${u};`);
      expect(bakeWgsl).toContain(`uniform ${u}: vec4f;`);
    }
    for (const t of SKY_BAKE_SAMPLERS) expect(bakeGlsl).toContain(`uniform sampler2D ${t};`);
    // The march's declarations and functions sit behind the bake's define, so the drawn sky binds none of them.
    const from = glsl.indexOf(`#ifdef ${SKY_BAKE_DEFINE}`);
    const guarded = glsl.slice(from, glsl.indexOf("#endif", from));
    expect(guarded).toContain("uniform sampler2D cloudBase;");
    expect(guarded).toContain("vec4 cloudMarch(");
    expect(glsl.replace(guarded, "")).not.toContain("cloudBase");
  });

  it("turns the sky with the Environment's rotation", () => {
    const a = at(packSkyUniforms(frame()), "sunDir");
    const b = at(packSkyUniforms(frame({ rotation: 90 })), "sunDir");
    expect(Math.hypot(a[0], a[2])).toBeCloseTo(Math.hypot(b[0], b[2]), 5);
    expect(a[0]).not.toBeCloseTo(b[0], 2);
  });

  it("reads cubemap assets and classifies environment files", () => {
    const faces = { px: "a/px.png", nx: "asset:a/nx.png", py: "a/py.png", ny: "a/ny.png", pz: "a/pz.png", nz: "a/nz.png" };
    const parsed = parseCubemap(JSON.parse(formatCubemap(faces as never)));
    expect(parsed.nx).toBe("a/nx.png");
    expect(() => parseCubemap({ px: "x" }, "c.cubemap.json")).toThrow(/py, pz, nx, ny, nz/);
    expect(environmentKind("s/a.env")).toBe("cube");
    expect(environmentKind("s/a.dds")).toBe("cube");
    expect(environmentKind("s/a.cubemap.json")).toBe("faces");
    expect(environmentKind("s/a.sky.json")).toBe("sky");
    expect(environmentKind("s/a.json")).toBeNull();
  });
});

describe("a Light flagged sun places the sky's sun (ADR 0539)", () => {
  const setUp = (sky: { timeOfDay?: number }, light: { sun?: boolean }, rotation = 0) => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "a.sky.json": JSON.parse(formatSky(defaultSky())) }));
    const world = new World();
    return World._runIn(world, () => {
      GameObject.create("env").addBehavior(Environment, { map: "a.sky.json", rotation });
      const node = GameObject.create("sun");
      node.transform!.eulerAngles = new Vector3(0.5, 0.7, 0);
      node.addBehavior(Light, { type: "directional", ...light });
      const s = GameObject.create("sky").addBehavior(Sky, sky);
      const asset = defaultSky();
      return { sky: s, node, assetSun: bodyDirections(asset, asset.sun.timeOfDay).sun };
    });
  };
  const toward = (n: GameObject) => {
    const f = n.transform!.localToWorld.forward;
    return [-f.x, -f.y, -f.z];
  };
  const close = (a: readonly number[], b: readonly number[]) => a.forEach((v, i) => near(v, b[i]!));

  it("turns angles into a direction and back, north offset included", () => {
    const { elevation, azimuth } = anglesFromDirection(directionFromAngles(25, 200, 30), 30);
    near(elevation, 25);
    near(azimuth, 200);
  });

  it("is where the light's rotation puts it", () => {
    const w = setUp({}, { sun: true });
    close(w.sky.sunDirection.toArray(), toward(w.node));
    close(w.sky.light.direction.toArray(), toward(w.node));
  });

  it("is the sky's own for a light that isn't flagged, and while the sky runs its own clock", () => {
    let w = setUp({}, {});
    close(w.sky.sunDirection.toArray(), w.assetSun);
    w = setUp({ timeOfDay: defaultSky().sun.timeOfDay }, { sun: true });
    close(w.sky.sunDirection.toArray(), w.assetSun);
  });

  it("is in the World's frame, turned with the Environment's rotation as the renderer lights with it (ADR 0552)", () => {
    // Flagged: the Environment's rotation doesn't move it off the light (ADR 0539).
    let w = setUp({}, { sun: true }, 40);
    close(w.sky.sunDirection.toArray(), toward(w.node));
    close(w.sky.light.direction.toArray(), toward(w.node));
    // The sky's own sun turns with the dome.
    w = setUp({}, {}, 40);
    const { elevation, azimuth } = anglesFromDirection(w.assetSun);
    close(w.sky.sunDirection.toArray(), directionFromAngles(elevation, azimuth + 40));
  });
});

describe("a sky in physical units (ADR 0686)", async () => {
  const { packSkyUniforms } = await import("../render/sky/skyUniforms");
  const { SKY_UNIFORMS } = await import("../render/sky/skySource");
  const { SKY_PHYSICAL_SCALE } = await import("../sky/skyFormat");
  const at = (u: Float32Array, name: string) => Array.from(u.slice(SKY_UNIFORMS.indexOf(name as never) * 4, SKY_UNIFORMS.indexOf(name as never) * 4 + 4));
  const frame = (settings = defaultSky()) => ({ settings, time: 12, seconds: 0, rotation: 0, intensity: 1, fog: { color: [0.5, 0.5, 0.5], amount: 0 }, baking: false, moonTexture: false, milkyWayTexture: false });
  const physical = () => ({ ...defaultSky(), physicalUnits: true });

  it("is off by default and saved only when on, so existing skies save as before", () => {
    expect(defaultSky().physicalUnits).toBe(false);
    expect(formatSky(defaultSky())).not.toContain("physicalUnits");
    const text = formatSky(physical());
    expect(JSON.parse(text).physicalUnits).toBe(true);
    expect(parseSky(JSON.parse(text)).settings.physicalUnits).toBe(true);
    expect(parseSky({ format: SKY_FORMAT, physicalUnits: "yes" }).problems[0]?.message).toContain("physicalUnits");
  });

  it("draws its radiance (and its horizon's fog) in nits, and drives the sun in lux: the default noon sun is 100,000 lux", () => {
    const plain = packSkyUniforms(frame());
    const nits = packSkyUniforms(frame(physical()));
    near(at(nits, "skyOut")[0] / at(plain, "skyOut")[0], SKY_PHYSICAL_SCALE, SKY_PHYSICAL_SCALE * 1e-5); // float32 uniforms
    near(at(nits, "fogCol")[0] / at(plain, "fogCol")[0], SKY_PHYSICAL_SCALE, SKY_PHYSICAL_SCALE * 1e-5);
    expect(at(nits, "fogCol")[3]).toBe(at(plain, "fogCol")[3]);
    expect(defaultSky().lighting.sunIntensity * SKY_PHYSICAL_SCALE).toBeCloseTo(100000);
    // Within the ozone layer's small change to the noon sun's colour (ADR 0727: physical skies only).
    near(skyLight(physical(), 12).intensity / skyLight(defaultSky(), 12).intensity, SKY_PHYSICAL_SCALE, 3e-3 * SKY_PHYSICAL_SCALE);
  });
});
