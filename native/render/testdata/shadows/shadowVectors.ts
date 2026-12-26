// The shadow views Babylon.js makes for seeded cameras, lights and tiers, which render-plan's shadow plan must equal
// (task F8; `render-plan/tests/shadow_vectors.rs`). Bundled and run by `generate.mjs` beside it.
//
// Babylon runs headless on its NullEngine, configured as the engine configures it on WebGPU (`babylon/shadowPasses.ts`'
// `addShadowTask`, `babylon/cascadeCache.ts`): a `CascadedShadowGenerator` with `stabilizeCascades`, the tier's `lambda`,
// `numCascades` and `shadowMaxZ`, the depth clamp it defaults to, PCF or PCSS, half-Z depth (`isNDCHalfZRange`) and the
// cascade cache's guard on each cascade's extents; a `ShadowGenerator` for a spot light and a point light's cube, near
// 0.05 m and far the light's range (`lighting.ts`' `LOCAL_SHADOW_NEAR`). Every input is an f32 the core's columns hold,
// so both sides start from the same numbers, and every number is written as its f32 bits.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import { CascadedShadowGenerator } from "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js";
import { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";

/** `cachedCascade.ts`' `CASCADE_GUARD`. */
const CASCADE_GUARD = 0.1;

/** The Park-Miller sequence of the core's tests (`testdata/harness.ts`' `Sequence`). */
class Sequence {
  constructor(private seed: number) {}
  next(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }
  in(lo: number, hi: number): number {
    return Math.fround(lo + (hi - lo) * this.next());
  }
  below(n: number): number {
    return Math.min(Math.floor(this.next() * n), n - 1);
  }
}

const view = new DataView(new ArrayBuffer(4));
function bits(value: number): string {
  view.setFloat32(0, value, true);
  return view.getUint32(0, true).toString(16);
}
function list(values: ArrayLike<number>): string {
  const out: string[] = [];
  for (let i = 0; i < values.length; i++) out.push(bits(values[i]!));
  return out.join(" ");
}

interface Internals {
  _computeShadowCastersBoundingInfo(): void;
  _splitFrustum(): void;
  _computeMatrices(): void;
  _computeCascadeFrustum(i: number): void;
  _cascadeMinExtents: Vector3[];
  _cascadeMaxExtents: Vector3[];
  _transformMatrices: { m: ArrayLike<number> }[];
  _projectionMatrices: { m: ArrayLike<number> }[];
  _cascades: { prevBreakDistance: number; breakDistance: number }[];
}

function world(): { engine: NullEngine; scene: Scene } {
  const engine = new NullEngine({ renderWidth: 1600, renderHeight: 900, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 1 });
  const features = (engine as unknown as { _features: { supportCSM: boolean; supportShadowSamplers: boolean } })._features;
  features.supportCSM = true;
  features.supportShadowSamplers = true; // WebGPU has comparison samplers: PCF and PCSS stay what they are asked to be
  engine.isNDCHalfZRange = true;
  // The maps' depth textures are WebGL's to make in a bundle (the NullEngine has no context); the matrices need none.
  (engine as unknown as { createDepthStencilTexture: () => null }).createDepthStencilTexture = () => null;
  return { engine, scene: new Scene(engine) };
}

/** One seeded cascade case: a camera, a sun, a tier, the casters' box. */
function cascadeCase(r: Sequence, index: number, out: string[]): void {
  const { engine, scene } = world();
  const width = [1600, 1280, 1920, 1000][r.below(4)]!, height = [900, 720, 1080, 1000][r.below(4)]!;
  engine.setSize(width, height);
  const camera = new FreeCamera("eye", new Vector3(r.in(-200, 200), r.in(1, 60), r.in(-200, 200)), scene);
  camera.rotation.set(r.in(-1.2, 1.2), r.in(-3.1, 3.1), 0);
  camera.fov = r.in(0.5, 1.4);
  // The near plane as the engine gives it to Babylon (a camera's `near`, a short decimal), which the core reads back from
  // its row's f32 (`Followed::of_row`, task C21); the other inputs are the f32s the core's columns hold.
  camera.minZ = [0.1, 0.3, 1, 0.05][r.below(4)]!;
  camera.maxZ = [1000, 500, 2000, 300][r.below(4)]!;
  scene.activeCamera = camera;
  const viewMatrix = camera.getViewMatrix(true);
  const projection = camera.getProjectionMatrix(true);

  // A sun straight down now and then (Babylon's nudge off the up axis).
  const straight = index % 9 === 4;
  const dir = straight ? new Vector3(0, -1, 0) : new Vector3(r.in(-1, 1), r.in(-1, -0.2), r.in(-1, 1));
  const light = new DirectionalLight("sun", dir, scene);
  const sizeLog2 = 10 + r.below(3);
  const mapSize = 1 << sizeLog2;
  const cascades = 2 + r.below(3);
  const lambda = [0.8, 0.5, 0.95, 0.7][r.below(4)]!;
  const distance = Math.fround([150, 80, 400, 2500][r.below(4)]!);
  const pcss = r.below(3) === 0;
  const lo = [r.in(-300, 0), r.in(-20, 0), r.in(-300, 0)], hi = [r.in(0, 300), r.in(0, 80), r.in(0, 300)];

  const generator = new CascadedShadowGenerator(mapSize, light);
  generator.stabilizeCascades = true;
  generator.numCascades = cascades;
  generator.lambda = lambda;
  generator.shadowMaxZ = distance;
  if (pcss) generator.useContactHardeningShadow = true;
  else generator.usePercentageCloserFiltering = true;
  const g = generator as unknown as Internals;
  const fit = g._computeCascadeFrustum;
  g._computeCascadeFrustum = (i) => {
    fit.call(g, i);
    g._cascadeMinExtents[i]!.scaleInPlace(1 + CASCADE_GUARD);
    g._cascadeMaxExtents[i]!.scaleInPlace(1 + CASCADE_GUARD);
  };
  const casters = new Mesh("casters", scene);
  casters.setBoundingInfo(new BoundingInfo(new Vector3(lo[0], lo[1], lo[2]), new Vector3(hi[0], hi[1], hi[2])));
  casters.computeWorldMatrix(true);
  generator.getShadowMap()!.renderList!.push(casters);
  g._computeShadowCastersBoundingInfo();
  g._splitFrustum();
  g._computeMatrices();

  out.push(`cascade_case ${index}`);
  out.push(`camera ${list(viewMatrix.m)} ${bits(projection.m[0]!)} ${bits(projection.m[5]!)} ${bits(camera.minZ)} ${bits(camera.maxZ)}`);
  out.push(`sun ${list([dir.x, dir.y, dir.z])} ${sizeLog2} ${cascades} ${bits(lambda)} ${bits(distance)} ${pcss ? 1 : 0}`);
  out.push(`casters ${list([...lo, ...hi])}`);
  const near = camera.minZ, range = camera.maxZ - near;
  for (let i = 0; i < cascades; i++) {
    const c = g._cascades[i]!;
    out.push(
      `cascade ${i} ${list(g._transformMatrices[i]!.m)} ${list([c.prevBreakDistance * range + near, c.breakDistance * range + near])} ${bits(g._projectionMatrices[i]!.m[0]!)}`,
    );
  }
  engine.dispose();
}

/** One spot light's view, or a point light's six faces. */
function localCase(r: Sequence, index: number, out: string[]): void {
  const { engine, scene } = world();
  const camera = new FreeCamera("eye", new Vector3(0, 2, -10), scene);
  camera.minZ = 0.1;
  camera.maxZ = 1000;
  scene.activeCamera = camera;
  const pos = new Vector3(r.in(-50, 50), r.in(0, 20), r.in(-50, 50));
  const range = Math.fround([10, 25, 60, 4][r.below(4)]!);
  const spot = index % 2 === 0;
  const sizeLog2 = 10 + r.below(3);
  if (spot) {
    const straight = index % 6 === 2;
    const dir = straight ? new Vector3(0, -1, 0) : new Vector3(r.in(-1, 1), r.in(-1, 0.3), r.in(-1, 1));
    const angle = r.in(0.3, 2);
    const light = new SpotLight("spot", pos, dir, angle, 2, scene);
    light.shadowMinZ = 0.05;
    light.shadowMaxZ = range;
    const generator = new ShadowGenerator(Math.max(256, (1 << sizeLog2) / 2), light);
    out.push(`spot_case ${index} ${list([pos.x, pos.y, pos.z, range])} ${list([dir.x, dir.y, dir.z])} ${bits(angle)} ${sizeLog2}`);
    out.push(`face 0 ${list(generator.getTransformMatrix().m)}`);
  } else {
    const light = new PointLight("point", pos, scene);
    light.shadowMinZ = 0.05;
    light.shadowMaxZ = range;
    const generator = new ShadowGenerator(Math.max(256, (1 << sizeLog2) / 4), light);
    out.push(`point_case ${index} ${list([pos.x, pos.y, pos.z, range])} ${sizeLog2}`);
    const faces = generator as unknown as { _currentFaceIndex: number };
    for (let face = 0; face < 6; face++) {
      faces._currentFaceIndex = face;
      out.push(`face ${face} ${list(generator.getTransformMatrix().m)}`);
    }
  }
  engine.dispose();
}

export function vectors(): string {
  const out: string[] = [
    "# Babylon.js's shadow views for seeded cases (testdata/shadows/shadowVectors.ts): f32 bits in hex.",
    "# cascade_case: camera = view matrix (16), projection m[0], m[5], minZ, maxZ; sun = direction (3), map size log2,",
    "# cascades, lambda, shadowMaxZ, pcss; casters = min xyz, max xyz; cascade i = transform (16), split near and far",
    "# (metres along the camera's +Z), the projection's m[0]. spot_case = position, range, direction, angle, size log2;",
    "# point_case = position, range, size log2; face i = the face's transform (16).",
  ];
  const r = new Sequence(8008);
  for (let i = 0; i < 27; i++) cascadeCase(r, i, out);
  for (let i = 0; i < 12; i++) localCase(r, i, out);
  return out.join("\n") + "\n";
}
