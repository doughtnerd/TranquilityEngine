// The reference harness's sky fixture (task H8, milestone CM4; task D12b's oracle): a day sky with a low sun, a layer of
// flat clouds and one of volumetric ones, over balls that the sky's own bake and the sun it drives light. Behind the
// camera is a night, the moon over it, and to its left the day again under a Fog. A World has one sky and one Fog, so a
// script (scripts/AtYaw.ts, written by hand beside the README) turns on those of the direction the camera faces. The
// clouds stand still because their speed is 0: a sky runs on real time, so the paused World does not hold them.
//
// Every other file under fixtures/sky3d/ is this script's:
//   node tools/render-core-frame/fixtures/sky3d.mjs
// writes them, `--check` compares them and exits 1 on a difference; sky3d.test.mjs works the sky out on the CPU.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CAMERA, cameraNode, command, differencesOf, filesOf, json, lightNode, meshNode, node, outOfFrame, projectFile, readScene, tier } from "./lighting.mjs";

export const FIXTURE_DIR = fileURLToPath(new URL("sky3d/", import.meta.url));

/** The fixture's own tier: the harness's with volumetric clouds marched (low), not drawn flat; no shadow maps. */
export const TIER = tier("Sky", { volumetricClouds: "low" });

/** The stations: the horizon over the balls, the sun, straight up nearly to the zenith, the night, and the day under fog. */
export const VIEWS = Object.freeze([{ name: "scene", yaw: 0, pitch: 0 }, { name: "yaw60pitch-12", yaw: 60, pitch: -12 }, { name: "pitch-65", yaw: 0, pitch: -65 }, { name: "yaw180pitch-12", yaw: 180, pitch: -12 }, { name: "yaw-90", yaw: -90, pitch: 0 }]);

export const LOOK = Object.freeze({ ...CAMERA, position: [0, 1.6, -7], pitch: -6 });

const SKY_FILE = "skies/day.sky.json";
const cloud = (values) => ({ enabled: true, type: "flat", coverage: 0.4, density: 0.6, scale: 1, speed: 0, direction: 60, altitude: 2, bottom: 1500, top: 4000, cloudType: 0.75, color: "#ffffff", ...values });
export const sky = () => ({
  format: "myco.sky@1",
  mode: "atmosphere",
  sun: { placement: "manual", timeOfDay: 10, latitude: 45, dayOfYear: 172, northOffset: 0, elevation: 16, azimuth: 60 },
  atmosphere: { rayleigh: 1, mie: 1.5, mieAnisotropy: 0.76, groundColor: "#59564f" },
  gradient: { zenith: "#2f6fc4", horizon: "#bcd6ee", ground: "#4d4a44", sharpness: 2 },
  sunDisc: { enabled: true, size: 2, glow: 0.5, color: "#fff0d8", intensity: 1 },
  moon: { enabled: false, size: 1.6, glow: 0.3, color: "#e6ecff", intensity: 1, autoPhase: false, phase: 0.5, texture: "" },
  clouds: [cloud({ type: "flat", coverage: 0.7, density: 0.6, scale: 1.4, altitude: 6 }), cloud({ type: "volumetric", coverage: 0.35, density: 0.4, scale: 1.5, bottom: 1500, top: 3500, cloudType: 0.8 })],
  stars: { enabled: false, density: 0.5, brightness: 1, twinkle: 0, milkyWay: "", milkyWayIntensity: 0.5 },
  horizon: { fogBlend: 0.4, height: 5, color: "#e8c8a0" },
  exposure: 0,
  physicalUnits: false,
  lighting: { driveSunLight: true, sunIntensity: 3, moonIntensity: 0.15, bake: true, bakeSize: 64, rebakeHours: 0.25, rebakeInterval: 0.5 },
});

/** The night: the same air with the sun 20° under the ground, the full moon as high opposite it, and the stars; one flat layer. */
const NIGHT_FILE = "skies/night.sky.json";
export const night = () => {
  const day = sky();
  return {
    ...day,
    sun: { ...day.sun, timeOfDay: 0, elevation: -20, azimuth: 10 },
    moon: { ...day.moon, enabled: true, size: 6, intensity: 3 },
    clouds: [{ ...day.clouds[0], coverage: 0.4 }],
    stars: { ...day.stars, enabled: true, density: 0.8, brightness: 2 },
    exposure: 1,
  };
};

const atYaw = (...yaws) => ({ type: "fixture.AtYaw", data: { yaws } });
/** The Fog over the day: the squared curve on surfaces, a share of it over the sky, and height fog, thick along the ground. */
export const FOG = Object.freeze({ mode: "exponential", color: [0.7, 0.62, 0.55, 1], density: 0.02, affectsSkybox: true, skyboxFog: 0.6, heightFog: true, heightFogDensity: 0.004, heightFogBase: 0, heightFogFalloff: 0.02 });
/** The balls each way: before the sky, before the night, and going off into the fog. */
export const BALLS = Object.freeze({ day: ["chalk", "satin", "mirror"], night: ["night-chalk", "night-mirror"], fog: ["fog-near", "fog-middle", "fog-far"] });

const environment = (name, file, ...yaws) => node(name, [{ type: "engine.Environment", data: { map: `asset:${file}`, intensity: 1, skybox: true, skyboxIntensity: 1 } }, atYaw(...yaws)]);

const ball = (name, material, x, y = 0.7, z = 0, size = 1.4) => meshNode({ name, mesh: "sphere", material, position: [x, y, z], scale: [size, size, size] });
const things = () => [
  meshNode({ name: "floor", mesh: "plane", material: "ground", position: [0, 0, 0], scale: [1.4, 1, 0.8] }),
  ball("chalk", "chalk", -2.2),
  ball("satin", "satin", 0),
  ball("mirror", "mirror", 2.2),
  ball("night-chalk", "chalk", 1.2, 2.4, -12),
  ball("night-mirror", "mirror", -1.2, 2.4, -12),
  ball("fog-near", "mirror", -6, 1.3, -8.5),
  ball("fog-middle", "chalk", -20, 1.3, -6, 4),
  ball("fog-far", "chalk", -50, 1.3, 9, 10),
];

export const materials = Object.freeze({ ground: { color: "#707070", roughness: 0.9, metalness: 0 }, chalk: { color: "#e0e0e0", roughness: 1, metalness: 0 }, satin: { color: "#e0e0e0", roughness: 0.4, metalness: 1 }, mirror: { color: "#f0f0f0", roughness: 0.05, metalness: 1 } });

export const files = () => filesOf({
  project: projectFile("sky", TIER),
  nodes: [
    cameraNode(LOOK),
    environment("environment", SKY_FILE, 0, 60, -90),
    environment("environment-night", NIGHT_FILE, 180),
    node("fog", [{ type: "engine.Fog", data: FOG }, atYaw(-90)]),
    // The sky turns this light to its sun and gives it its colour and intensity.
    lightNode("sun", { type: "directional", color: [1, 1, 1, 1], intensity: 1 }, { towards: [0, -1, 0.2] }),
    ...things(),
  ],
  materials,
  more: { [SKY_FILE]: json(sky()), [NIGHT_FILE]: json(night()) },
});

export const layoutProblems = () => [[BALLS.day, VIEWS[0]], [BALLS.night, VIEWS[3]], [BALLS.fog, VIEWS[4]]].flatMap(([names, s]) => outOfFrame(readScene(files()), names, [s], LOOK));

export const differences = () => differencesOf(files(), FIXTURE_DIR);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await command("sky3d", { dir: FIXTURE_DIR, files, problems: layoutProblems }, process.argv.slice(2));
