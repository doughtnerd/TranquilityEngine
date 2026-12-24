// G1 (task P7b, ruling R51): the render core writes a depth pattern into one layer of the shadow map Babylon's own
// cascaded generator made, between Babylon's shadow pass and its main pass, and Babylon's material, sampling that map
// with comparison as it always does, shows the pattern as shadow on the ground. Read back from the canvas.
//
// This part of the page reaches into Babylon (README.md says where): the generator's map has no public way out.
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { CascadedShadowGenerator } from "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { CreateGround } from "@babylonjs/core/Meshes/Builders/groundBuilder.js";
import { Scene } from "@babylonjs/core/scene.js";
import { runSeam } from "../../../src/engine/render/babylon/sharedDevice";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the page's WebGPU objects; the repo has no WebGPU typings of its own
type Gpu = any;

/** What the page's parts share. */
export interface Page {
  engine: AbstractEngine;
  canvas: HTMLCanvasElement;
  device: Gpu;
  say(line: string): void;
  check(name: string, ok: boolean, detail?: string): void;
  during<T>(name: string, body: () => T | Promise<T>): Promise<T>;
  until(what: string, ready: () => boolean): Promise<void>;
}

/** The proof module's G1 calls (`proof/src/lib.rs`). */
export interface PatternModule {
  g1_cell(): number;
  g1_prepare(texture: unknown, layer: number): void;
  g1_state(): number;
  g1_error(): string | undefined;
  g1_draw(): void;
}

const MAP = 512;
const CASCADES = 2;
/** The layer the core writes. */
const LAYER = 0;
/** How far, in texels, a checked point stays from a cell's edge: the comparison filter reads a few texels around. */
const MARGIN = 6;

/** The proof module's pattern (`PATTERN_SHADER`): whether the texel's cell is written with depth 0. */
const patternDark = (column: number, row: number, cell: number): boolean => (Math.floor(column / cell) + 2 * Math.floor(row / cell)) % 3 === 0;

/** The GPU texture of a generator's map. Babylon has no public way to it (`clusterShadows.ts` reads the same field). */
export function mapTextureOf(generator: CascadedShadowGenerator): Gpu {
  const map = generator.getShadowMap() as unknown as { depthStencilTexture?: { _hardwareTexture?: { underlyingResource?: unknown } } } | null;
  return map?.depthStencilTexture?._hardwareTexture?.underlyingResource ?? null;
}

/** One layer of a `depth32float` array texture, read back with the page's own WebGPU calls. */
export async function readDepthLayer(device: Gpu, texture: Gpu, layer: number): Promise<Float32Array> {
  const g = globalThis as Gpu;
  const width: number = texture.width;
  const height: number = texture.height;
  const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
  const staging = device.createBuffer({ size: bytesPerRow * height, usage: g.GPUBufferUsage.COPY_DST | g.GPUBufferUsage.MAP_READ });
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToBuffer({ texture, origin: [0, 0, layer], aspect: "depth-only" }, { buffer: staging, bytesPerRow, rowsPerImage: height }, [width, height, 1]);
  device.queue.submit([encoder.finish()]);
  await staging.mapAsync(g.GPUMapMode.READ);
  const padded = new Float32Array(staging.getMappedRange().slice(0));
  staging.destroy();
  if (bytesPerRow === width * 4) return padded;
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) out.set(padded.subarray((y * bytesPerRow) / 4, (y * bytesPerRow) / 4 + width), y * width);
  return out;
}

export async function g1(page: Page, proof: PatternModule): Promise<void> {
  const { engine, canvas, device, say, check, during, until } = page;
  say("");
  say("G1: the core writes a depth pattern into a layer of Babylon's own cascade map; Babylon's material shows it");

  // 1. Babylon's side, all its own: a ground that receives, a light, a cascaded generator. The one caster is a small
  //    box in a corner: the generator sizes its depth range by its casters, and the checks stay away from the box.
  const scene = new Scene(engine);
  scene.clearColor = new Color4(0.1, 0.2, 0.4, 1);
  const camera = new FreeCamera("g1 camera", new Vector3(0, 16, -9), scene);
  camera.setTarget(new Vector3(0, 0, 1));
  camera.minZ = 1;
  camera.maxZ = 40;
  camera.fov = 0.9;
  const light = new DirectionalLight("g1 sun", new Vector3(-0.35, -1, 0.25).normalize(), scene);
  light.intensity = 1;
  const ground = CreateGround("g1 ground", { width: 60, height: 60 }, scene);
  const white = new StandardMaterial("g1 white", scene);
  white.diffuseColor = new Color3(1, 1, 1);
  white.specularColor = new Color3(0, 0, 0);
  ground.material = white;
  ground.receiveShadows = true;
  const box = CreateBox("g1 box", { size: 0.5 }, scene);
  box.position.set(27, 0.25, 27);
  box.material = white;

  const generator = new CascadedShadowGenerator(MAP, light);
  generator.numCascades = CASCADES;
  generator.lambda = 0; // even splits: the nearer half of the camera's depth range is cascade 0
  generator.cascadeBlendPercentage = 0;
  generator.stabilizeCascades = false;
  generator.shadowMaxZ = camera.maxZ;
  generator.darkness = 0;
  generator.addShadowCaster(box);

  const texture: Gpu = mapTextureOf(generator);
  check("G1: Babylon's cascade map is a depth32float array, a layer a cascade", !!texture && texture.format === "depth32float" && texture.depthOrArrayLayers === CASCADES && texture.width === MAP, texture ? `format ${texture.format}, ${texture.width} x ${texture.height} x ${texture.depthOrArrayLayers}, usage ${texture.usage}` : "the map has no GPU texture");
  if (!texture) throw new Error("G1: no cascade map to import");

  // 2. The core imports that texture and asks for its pattern pipeline (asynchronous, polled).
  await during("G1: g1_prepare", () => proof.g1_prepare(texture, LAYER));
  await during("G1: the pattern's pipeline", () => until("the pattern's pipeline", () => proof.g1_state() !== 0));
  const state = proof.g1_state();
  check("G1: the core's depth-only pipeline into the imported layer was made", state === 1, state === 2 ? `failed: ${proof.g1_error() ?? "no message"}` : "");
  const cell = proof.g1_cell();

  // 3. The seam: after Babylon's shadow pass (its clear and its own caster) and before its main pass. Babylon's
  //    recorded passes are flushed first (`runSeam`), then the core draws with load and submits.
  let seams = 0;
  let drawing = false;
  generator.getShadowMap()!.onAfterUnbindObservable.add(() => {
    if (!drawing) return;
    runSeam(engine, () => proof.g1_draw());
    seams++;
  });

  const frame = (): void => {
    engine.beginFrame();
    scene.render();
    engine.endFrame();
  };
  const copy = document.createElement("canvas");
  const context = copy.getContext("2d", { willReadFrequently: true })!;
  const grab = (): ImageData => {
    copy.width = canvas.width;
    copy.height = canvas.height;
    context.drawImage(canvas, 0, 0);
    return context.getImageData(0, 0, copy.width, copy.height);
  };

  await during("G1: Babylon's scene is ready", () => scene.whenReadyAsync(true));
  // A frame without the core: the ground is lit everywhere the checks look.
  const before = await during("G1: a frame without the core", () => {
    frame();
    return grab();
  });
  // The frames with the core.
  drawing = true;
  let after = before;
  await during("G1: frames with the core's seam", async () => {
    for (let i = 0; i < 3; i++) {
      frame();
      after = grab();
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  });
  drawing = false;
  check("G1: the seam ran once a frame, between Babylon's shadow pass and its main pass", seams === 3, `${seams} seams in 3 frames`);

  // 4. What the page expects, from Babylon's own matrices: for a canvas pixel, the ground point under it, the
  //    cascade Babylon's material picks for it, and the map texel it samples there.
  const width = after.width;
  const height = after.height;
  const viewProjection = scene.getTransformMatrix();
  const inverse = Matrix.Invert(viewProjection);
  const view = scene.getViewMatrix();
  const splits = (generator as unknown as { _viewSpaceFrustumsZ: number[] })._viewSpaceFrustumsZ;
  const luminance = (image: ImageData, x: number, y: number): number => {
    const at = (y * image.width + x) * 4;
    return (image.data[at] + image.data[at + 1] + image.data[at + 2]) / 3;
  };
  let dark = 0;
  let lit = 0;
  let other = 0;
  let wrong = 0;
  let litBefore = 0;
  let checked = 0;
  const firstWrong: string[] = [];
  const near = new Vector3();
  const far = new Vector3();
  const lightClip = new Vector3();
  const viewPoint = new Vector3();
  for (let y = 4; y < height; y += 8) {
    for (let x = 4; x < width; x += 8) {
      const ndcX = ((x + 0.5) / width) * 2 - 1;
      const ndcY = 1 - ((y + 0.5) / height) * 2;
      Vector3.TransformCoordinatesFromFloatsToRef(ndcX, ndcY, 0, inverse, near);
      Vector3.TransformCoordinatesFromFloatsToRef(ndcX, ndcY, 1, inverse, far);
      const t = near.y / (near.y - far.y);
      if (!(t > 0 && t < 1)) continue;
      const point = new Vector3(near.x + (far.x - near.x) * t, 0, near.z + (far.z - near.z) * t);
      if (Math.abs(point.x) > 25 || Math.abs(point.z) > 25) continue; // off the ground, or near the box
      Vector3.TransformCoordinatesToRef(point, view, viewPoint);
      let index = -1;
      for (let i = 0; i < CASCADES; i++) {
        if (splits[i] - viewPoint.z >= 0) {
          index = i;
          break;
        }
      }
      if (index < 0) continue;
      // Not near the line where the material changes cascade.
      if (splits.some((split) => Math.abs(split - viewPoint.z) < 0.5)) continue;
      Vector3.TransformCoordinatesToRef(point, generator.getCascadeTransformMatrix(index)!, lightClip);
      const column = (0.5 * lightClip.x + 0.5) * MAP;
      const row = (0.5 * lightClip.y + 0.5) * MAP;
      if (column < MARGIN || row < MARGIN || column > MAP - MARGIN || row > MAP - MARGIN) continue;
      const inCell = (value: number) => {
        const within = value - Math.floor(value / cell) * cell;
        return within >= MARGIN && within <= cell - MARGIN;
      };
      if (!inCell(column) || !inCell(row)) continue;
      const wantDark = index === LAYER && patternDark(column, row, cell);
      const got = luminance(after, x, y);
      const isDark = got < 40;
      const isLit = got > 120;
      checked++;
      if (luminance(before, x, y) > 120) litBefore++;
      if (index !== LAYER) other++;
      else if (wantDark) dark++;
      else lit++;
      if (wantDark ? !isDark : !isLit) {
        wrong++;
        if (firstWrong.length < 6) firstWrong.push(`pixel (${x}, ${y}) cascade ${index} texel (${column.toFixed(1)}, ${row.toFixed(1)}) wanted ${wantDark ? "shadow" : "light"}, luminance ${got.toFixed(0)}`);
      }
    }
  }
  say(`G1: canvas ${width} x ${height}; ${checked} ground points checked: ${dark} under a dark cell of layer ${LAYER}, ${lit} under a cell left alone, ${other} in another cascade`);
  check("G1: without the core every checked point is lit", litBefore === checked && checked > 0, `${litBefore} of ${checked}`);
  check("G1: the checks cover dark cells, cells left alone, and another cascade", dark >= 20 && lit >= 20 && other >= 20, `${dark}, ${lit}, ${other}`);
  check("G1: Babylon's material shows the core's pattern: shadow exactly where the layer's dark cells are sampled", wrong === 0 && checked > 0, wrong ? `${wrong} of ${checked} wrong; ${firstWrong.join(" | ")}` : `${checked} of ${checked}`);

  // 5. The layers themselves, read back with the page's own WebGPU calls.
  const written = await during("G1: read the written layer back", () => readDepthLayer(device, texture, LAYER));
  const untouched = await during("G1: read the other layer back", () => readDepthLayer(device, texture, 1 - LAYER));
  let badDark = 0;
  let badOther = 0;
  let zeroElsewhere = 0;
  for (let row = 0; row < MAP; row++) {
    for (let column = 0; column < MAP; column++) {
      const depth = written[row * MAP + column];
      if (patternDark(column, row, cell)) {
        if (depth !== 0) badDark++;
      } else if (depth === 0) badOther++;
      if (untouched[row * MAP + column] === 0) zeroElsewhere++;
    }
  }
  check(`G1: layer ${LAYER} read back holds depth 0 in every dark cell's texel and in no other`, badDark === 0 && badOther === 0, `${badDark} dark texels not 0, ${badOther} other texels at 0, of ${MAP * MAP}`);
  check(`G1: layer ${1 - LAYER} was not written`, zeroElsewhere === 0, `${zeroElsewhere} texels at 0`);

  scene.dispose();
}
