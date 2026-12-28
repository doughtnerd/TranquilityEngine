// A World's cascades on the core frame against Babylon's (task C21, ADR 0834): their splits and depth values equal to
// the bit, their matrices within the differences the core states since fix round 2 of CM3 (ruling R107; the bounds are
// `native/render/crates/render-plan/tests/babylon_tie/mod.rs`'): the ball around a cascade's slice comes from the lens
// and the splits, not from corners measured through an inverted f32 matrix, whose error turned with the camera (S4),
// and the depth range has a tenth of the radius to spare past the casters at each end (S3). The reference harness's
// `shadows3d` World (its camera at the `scene` and `yaw15` stations, and with a far larger scene added at a shadow
// distance of 300), drawn by a `CoreSurface` over the core's null-device build (the wasm32 build of the plan, so its
// numbers are the browser's), against Babylon's `CascadedShadowGenerator` for the same World on its NullEngine, set up
// as the engine sets it up on WebGPU: the camera posed as `cameraRig.ts` poses it, the sun along its node's normalised
// +Z (`lighting.ts`), the generator as `shadowPasses.ts` configures it with the cascade cache's guard
// (`cascadeCache.ts`), and each caster's box `InstanceBounds`' box of its instance (`meshBatches.ts`' casters
// sources). The core's rows are read where a row writer reads them, after the plan (`hooks.ts`' `apply`).
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Camera as BabylonCamera } from "@babylonjs/core/Cameras/camera.js";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { CascadedShadowGenerator } from "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator.js";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseGraphics } from "../../core/graphics";
import { World } from "../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../index";
import { meshesIfLoaded } from "../../scene/models";
import { InstanceBounds } from "./instanceBounds";
import { Camera } from "../camera";
import { Light } from "../components";
import { Graphics } from "../Graphics";
import { CASCADE_LAMBDA } from "../lights/cascadedLights";
import { CASCADE_GUARD } from "../lights/cachedCascade";
import { MeshRenderer } from "../meshRenderer";
import { renderSpace } from "../renderOrigin";
import { meshBounds } from "../visibility/bounds";
import { CASCADE_VIEW } from "../core/abi";
import { CoreSurface } from "../core/frame/CoreSurface";
import { registerRowWriter, type RowWriter } from "../core/frame/hooks";
import "../core/frame/parts";

/** Just enough DOM for a surface in Node (as `coreShadows.test.ts`): an 800 × 450 CSS canvas at ratio 1. */
function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 800, height: 450, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  return { clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement;
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

const word = new DataView(new ArrayBuffer(4));
/** A number as the hexadecimal bits of its f32. */
const bits = (v: number): string => {
  word.setFloat32(0, v, true);
  return word.getUint32(0, true).toString(16).padStart(8, "0");
};

/** The harness's shadow tier (`tools/render-core-frame/project.mjs`' `HARNESS_SHADOW_TIER_VALUES`), at `distance`. */
function shadowTier(distance: number): void {
  const defaults = parseGraphics(undefined).graphics;
  const high = defaults.tiers.find((t) => t.name === "High")!;
  const tier = { ...high, name: "C21Shadows", shadows: "medium", shadowCascades: 4, cascadedLights: 4, shadowDistance: distance, softShadows: false, contactShadows: false, virtualShadows: false };
  Graphics._configure({ ...defaults, tiers: [...defaults.tiers, tier as never] });
  expect(Graphics._apply("C21Shadows")).toBe(true);
}

interface Caster {
  readonly name: string;
  readonly mesh: string;
  readonly p?: readonly number[];
  readonly r?: readonly number[];
  readonly s?: readonly number[];
  readonly cast?: false;
}

/** `shadows3d`'s meshes (`fixtures/shadows3d/scenes/main.scene.json`), without their materials. */
const SHADOWS3D: readonly Caster[] = [
  { name: "floor", mesh: "builtin:plane", s: [4, 1, 4], cast: false },
  { name: "near-caster", mesh: "builtin:cube", p: [-0.45, 1.9, -6.696], r: [0, 0.1736482, 0, 0.9848078], s: [0.25, 0.25, 0.25] },
  { name: "straddle-0-1", mesh: "builtin:cube", p: [0.45, 1.65, -5.755], s: [0.15, 0.15, 1.1] },
  { name: "mid-caster", mesh: "builtin:sphere", p: [-0.7, 1.2, -4.187], s: [0.5, 0.5, 0.5] },
  { name: "straddle-1-2", mesh: "builtin:cube", p: [1, 0.75, -2.637], s: [0.3, 0.3, 1.8] },
  { name: "mover-sun", mesh: "builtin:cube", p: [-0.4, 0.6, -0.736], s: [0.6, 0.6, 0.6] },
  { name: "cutout-caster", mesh: "builtin:quad", p: [1.6, 0.9, 0.35], s: [1.3, 1.3, 1.3] },
  { name: "two-sided-caster", mesh: "builtin:quad", p: [-1.9, 0.9, 1.372], r: [0, 1, 0, 0], s: [1.3, 1.3, 1.3] },
  { name: "mirrored-caster", mesh: "builtin:cube", p: [0, 0.6, 2.331], r: [0, 0.258819, 0, 0.9659258], s: [-0.9, 0.9, 0.9] },
  { name: "straddle-2-3", mesh: "builtin:cube", p: [2.4, 0.5, 5.029], s: [0.5, 1, 3.5] },
  { name: "far-caster", mesh: "builtin:cube", p: [-3, 1, 13.15], r: [0, 0.1305262, 0, 0.9914449], s: [2, 2, 2] },
  { name: "far-caster-2", mesh: "builtin:sphere", p: [5, 2, 23.586], s: [4, 4, 4] },
  { name: "offscreen-pillar", mesh: "builtin:cube", p: [20, 5, 0], s: [0.6, 10, 0.6] },
  { name: "non-caster", mesh: "builtin:cube", p: [2.1, 0.5, -1.78], r: [0, -0.1736482, 0, 0.9848078], s: [0.7, 0.7, 0.7], cast: false },
  { name: "receiver-wall", mesh: "builtin:quad", p: [0, 2, 17], s: [9, 4, 1], cast: false },
  { name: "spot-caster", mesh: "builtin:cube", p: [2.5, 0.3, -16.2], r: [0, 0.2164396, 0, 0.976296], s: [0.6, 0.6, 0.6] },
  { name: "spot-caster-2", mesh: "builtin:sphere", p: [3.4, 0.9, -15.4], s: [0.5, 0.5, 0.5] },
  { name: "point-caster-px", mesh: "builtin:cube", p: [-1.3, 1.5, -16], s: [0.4, 0.4, 0.4] },
  { name: "point-caster-nx", mesh: "builtin:sphere", p: [-3.7, 1.5, -16], s: [0.5, 0.5, 0.5] },
  { name: "point-caster-py", mesh: "builtin:cube", p: [-2.5, 2.7, -16], s: [0.4, 0.4, 0.4] },
  { name: "point-caster-pz", mesh: "builtin:cube", p: [-2.5, 1.5, -14.8], s: [0.6, 0.6, 0.6] },
  { name: "point-caster-nz", mesh: "builtin:cube", p: [-2.5, 1.5, -17.2], s: [-0.4, 0.4, 0.4] },
  { name: "mover-local", mesh: "builtin:cube", p: [0, 0.8, -15.5], s: [0.35, 0.35, 0.35] },
];

/** Casters that make the cascades of a 300 m shadow distance large: a 400 m block of ground and a turned tower. */
const FAR_LARGER: readonly Caster[] = [
  { name: "ground", mesh: "builtin:cube", p: [30, -201, 120], s: [400, 400, 400] },
  { name: "tower", mesh: "builtin:cube", p: [-60, 40, 210], r: [0, 0.3826834, 0, 0.9238795], s: [12, 80, 12] },
];

const FOV = 55;
const FAR = 1000;

/** A cascade's numbers: its view-projection, and its split and depth values as f32 bits. */
interface Row {
  transform: number[];
  split: string[];
  depth: string[];
}

let surface: CoreSurface | null = null;
let unregister: (() => void)[] = [];
let rows: Row[] = [];

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  rows = [];
  unregister = [
    registerRowWriter(() => (context): RowWriter => ({
      sync() {},
      apply: () => {
        const c = context.host.table(CASCADE_VIEW);
        rows = [0, 1, 2, 3].map((i) => ({
          transform: Array.from(c.viewProjection.subarray(i * 16, i * 16 + 16)),
          split: Array.from(c.split.subarray(i * 2, i * 2 + 2), bits),
          depth: [bits(c.minZ[i]!), bits(c.maxZ[i]!)],
        }));
      },
    })),
  ];
});

afterEach(() => {
  surface?.dispose();
  surface = null;
  for (const off of unregister) off();
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The World: the fixture's camera (turned `yaw` degrees as the harness's stations turn it), its sun, `casters`. */
function build(casters: readonly Caster[], yaw: number): { camera: GameObject; sun: GameObject; nodes: [Caster, GameObject][] } {
  const camera = GameObject.create("Camera");
  camera.transform!.position.set(0, 2.5, -8);
  camera.transform!.rotation.set(0.1045285, 0, 0, 0.9945219);
  if (yaw) camera.transform!.rotateY((yaw * Math.PI) / 180, "parent");
  camera.addBehavior(Camera, { projection: "perspective", fieldOfView: FOV, near: 0.1, far: FAR } as never);
  const sun = GameObject.create("Sun");
  sun.transform!.position.set(0, 6, 0);
  sun.transform!.rotation.set(0.2849746, -0.4703967, 0.163681, 0.818978);
  sun.addBehavior(Light, { type: "directional", intensity: 1.4, castShadows: true, sun: true, shadowQuality: "pcf" } as never);
  const nodes = casters.map((c): [Caster, GameObject] => {
    const node = GameObject.create(c.name);
    if (c.p) node.transform!.position.set(c.p[0]!, c.p[1]!, c.p[2]!);
    if (c.r) node.transform!.rotation.set(c.r[0]!, c.r[1]!, c.r[2]!, c.r[3]!);
    if (c.s) node.transform!.scale.set(c.s[0]!, c.s[1]!, c.s[2]!);
    node.addBehavior(MeshRenderer, { mesh: c.mesh, castShadows: c.cast !== false } as never);
    return [c, node];
  });
  return { camera, sun, nodes };
}

/** Babylon's cascades for `world`, set up as the engine sets them up (the file's head). */
function babylonRows(world: World, built: ReturnType<typeof build>, distance: number): Row[] {
  const engine = new NullEngine({ renderWidth: 800, renderHeight: 450, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
  const features = (engine as unknown as { _features: { supportCSM: boolean; supportShadowSamplers: boolean } })._features;
  features.supportCSM = true;
  features.supportShadowSamplers = true;
  (engine as unknown as { isNDCHalfZRange: boolean }).isNDCHalfZRange = true; // WebGPU's
  (engine as unknown as { createDepthStencilTexture: () => null }).createDepthStencilTexture = () => null;
  const scene = new Scene(engine);
  const space = renderSpace(world);
  const matrixOf = (node: GameObject): Float32Array => {
    const e = node.entity;
    return new Float32Array((space.matrix(world, e) as unknown as Float32Array).subarray(e * 16, e * 16 + 16));
  };
  // `cameraRig.ts`' `sync` and `setClipPlanes`
  const camera = new TargetCamera("camera", Vector3.Zero(), scene, false);
  camera.rotationQuaternion = new Quaternion();
  camera.mode = BabylonCamera.PERSPECTIVE_CAMERA;
  camera.fov = (FOV * Math.PI) / 180;
  camera.fovMode = BabylonCamera.FOVMODE_VERTICAL_FIXED;
  camera.minZ = 0.1;
  camera.maxZ = FAR;
  const pose = new Matrix(), scale = new Vector3(), rotation = new Quaternion(), position = new Vector3();
  Matrix.FromArrayToRef(matrixOf(built.camera) as unknown as number[], 0, pose);
  pose.decompose(scale, rotation, position);
  camera.position.copyFrom(position);
  camera.rotationQuaternion.copyFrom(rotation);
  scene.activeCamera = camera;
  // the frame's own: the camera's matrices worked out before the shadow maps are fitted
  camera.getViewMatrix(true);
  camera.getProjectionMatrix(true);
  // `lighting.ts`: the node's +Z, normalised
  const m = matrixOf(built.sun), len = Math.sqrt(m[8]! * m[8]! + m[9]! * m[9]! + m[10]! * m[10]!);
  const light = new DirectionalLight("sun", new Vector3(m[8]! / len, m[9]! / len, m[10]! / len), scene);
  // `shadowPasses.ts`' `addShadowTask`, the medium tier's map
  const generator = new CascadedShadowGenerator(1024, light);
  generator.stabilizeCascades = true;
  generator.numCascades = 4;
  generator.lambda = CASCADE_LAMBDA;
  generator.shadowMaxZ = distance;
  generator.usePercentageCloserFiltering = true;
  const g = generator as unknown as {
    _computeCascadeFrustum(i: number): void;
    _computeShadowCastersBoundingInfo(): void;
    _splitFrustum(): void;
    _computeMatrices(): void;
    _cascadeMinExtents: Vector3[];
    _cascadeMaxExtents: Vector3[];
    _transformMatrices: { m: Float32Array }[];
    _cascades: { prevBreakDistance: number; breakDistance: number }[];
  };
  // `cascadeCache.ts`: the guard
  const fit = g._computeCascadeFrustum;
  g._computeCascadeFrustum = (i) => {
    fit.call(g, i);
    g._cascadeMinExtents[i]!.scaleInPlace(1 + CASCADE_GUARD);
    g._cascadeMaxExtents[i]!.scaleInPlace(1 + CASCADE_GUARD);
  };
  // `meshBatches.ts`' casters sources: each one's box is `InstanceBounds`', in a mesh whose world is the identity
  for (const [c, node] of built.nodes) {
    if (c.cast === false) continue;
    const box = new InstanceBounds(meshBounds(meshesIfLoaded(c.mesh)![0] as never));
    box.rebuild(matrixOf(node), 1);
    const mesh = new Mesh(c.name, scene);
    mesh.freezeWorldMatrix(Matrix.Identity());
    box.applyTo(mesh);
    generator.getShadowMap()!.renderList!.push(mesh);
  }
  g._computeShadowCastersBoundingInfo();
  g._splitFrustum();
  g._computeMatrices();
  const near = camera.minZ, range = camera.maxZ - near;
  return [0, 1, 2, 3].map((i) => {
    const c = g._cascades[i]!;
    return {
      transform: Array.from(g._transformMatrices[i]!.m),
      split: [bits(c.prevBreakDistance * range + near), bits(c.breakDistance * range + near)],
      // `DirectionalLight.getDepthMinZ` and `getDepthMaxZ` on half-Z
      depth: [bits(0), bits(1)],
    };
  });
}

/** Each cascade's far split in metres, back from its bits. */
const splitFars = (r: readonly Row[]): number[] =>
  r.map((c) => {
    word.setUint32(0, parseInt(c.split[1]!, 16), true);
    return word.getFloat32(0, true);
  });

/** An orthographic light view's box: along each of the light's axes, that axis and the box's two ends in metres. */
const ends = (m: readonly number[]) =>
  [0, 1, 2].map((a) => {
    const row = [m[a]!, m[4 + a]!, m[8 + a]!];
    const s = Math.hypot(...row);
    const lo = ((a < 2 ? -1 : 0) - m[12 + a]!) / s, hi = (1 - m[12 + a]!) / s;
    return { axis: row.map((v) => v / s), lo, hi, half: (hi - lo) / 2, middle: (hi + lo) / 2 };
  });

/** What of the core's cascade `got` is further from Babylon's `want` than the file's head allows; `far` its far split. */
function offBabylon(got: readonly number[], want: readonly number[], far: number): string[] {
  const g = ends(got), w = ends(want), out: string[] = [];
  const radius = w[0]!.half / (1 + CASCADE_GUARD), texel = (2 * w[0]!.half) / 1024;
  const error = 0.002 * far, fit = (1 + CASCADE_GUARD) * (1 / 16 + 0.002 * radius);
  g.forEach((e, a) => {
    const b = w[a]!;
    if (e.axis.some((v, k) => !(Math.abs(v - b.axis[k]!) <= 1e-6))) out.push(`axis ${a}: ${e.axis} against ${b.axis}`);
    if (a === 2) return;
    if (!(Math.abs(e.half - b.half) <= fit)) out.push(`half-width ${a}: ${e.half} against ${b.half}`);
    if (!(Math.abs(e.middle - b.middle) <= error + texel)) out.push(`middle ${a}: ${e.middle} against ${b.middle}`);
  });
  for (const past of [w[2]!.lo - g[2]!.lo, g[2]!.hi - w[2]!.hi]) {
    if (!(past >= -(error + fit) && past <= CASCADE_GUARD * radius + error + fit)) out.push(`the depth range ends ${past} m past Babylon's, radius ${radius}`);
  }
  return out;
}

describe("a World's cascades on the core frame (task C21)", () => {
  it.each([
    ["the shadows3d fixture at its scene station", SHADOWS3D, 0, 40],
    ["the shadows3d fixture at its yaw15 station", SHADOWS3D, 15, 40],
    ["a far larger scene at a shadow distance of 300", [...SHADOWS3D, ...FAR_LARGER], 0, 300],
  ] as const)("%s: every cascade's split and depth values are Babylon's to the bit, its matrix within the stated differences", async (_name, casters, yaw, distance) => {
    shadowTier(distance);
    const world = World.require();
    const built = build(casters, yaw);
    const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
    expect(await s.started).toBe(true);
    // the first frame's meshes load and are bounded on it (`BOUNDS_PENDING`): the cascades are read on the second
    for (let f = 0; f < 2; f++) {
      world.advanceClock(1 / 60);
      s.sync(world);
      s.render(world);
      await tick();
    }
    expect(rows).toHaveLength(4);
    // one line a number group, so a difference reads as the cascade and the words that differ
    const lines = (r: readonly Row[]): string[] => r.flatMap((c, i) => [`${i} split ${c.split.join(" ")}`, `${i} depth ${c.depth.join(" ")}`]);
    const babylon = babylonRows(world, built, distance);
    expect(lines(rows)).toEqual(lines(babylon));
    const parts = splitFars(babylon);
    expect(rows.map((r, i) => offBabylon(r.transform, babylon[i]!.transform, parts[i]!))).toEqual([[], [], [], []]);
  });
});
