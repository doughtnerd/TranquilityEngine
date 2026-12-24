// G2 (task P7b, rulings R48 to R51): the render core's cascade pass draws the same instanced casters as Babylon's
// own cascaded generator, into the same layers of a map of its own, with Babylon's matrices and biases, and the
// layers read back equal Babylon's within one depth step.
//
// What is drawn, seeded: boxes and a torus knot (not convex), each with thin instances that are rotated, scaled
// unevenly and some of them mirrored; open planes with a two-sided material; boxes with a cutout material (an alpha
// texture with a UV transform); knots that crossfade (the engine's dither, `lodFadeShadows.ts`); boxes with no
// normals. Three cascades, each with a normal bias of its own, as the engine sets them (`cascadeBias.ts`).
//
// Besides the equality: the frame whose pipelines are not made yet draws nothing, not even the clear, and both
// seams say "not ready"; and still casters drawn with a clear at the first seam plus moving casters drawn over them
// at the second leave exactly what one pass of all of them leaves.
//
// This part of the page reaches into Babylon (README.md says where): the generator's map, its light direction as
// its shader reads it, and an alpha texture's GPU texture have no public way out.
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent.js";
import "@babylonjs/core/Meshes/thinInstanceMesh.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { CascadedShadowGenerator } from "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator.js";
import { Material } from "@babylonjs/core/Materials/material.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder.js";
import { CreateTorusKnot } from "@babylonjs/core/Meshes/Builders/torusKnotBuilder.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import { Scene } from "@babylonjs/core/scene.js";
import { markFadeSource } from "../../../src/engine/render/babylon/lodFade";
import { fadeShadows } from "../../../src/engine/render/babylon/lodFadeShadows";
import {
  BATCH_FLAGS,
  CASCADE_FLAGS,
  IMPORT_SLOT_ALPHA_FIRST,
  MATERIAL_FLAGS,
  MATERIAL_SURFACE_CUTOUT,
  MATERIAL_SURFACE_OPAQUE,
  MESH_VERTEX_LAYOUT_POSITION,
  MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV,
  PASS_WHICH_ALL,
  PASS_WHICH_MOVING,
  PASS_WHICH_STILL,
  SEAM_CASCADES_AFTER,
  SEAM_CASCADES_BEFORE,
  STATUS_NOT_READY,
} from "../../../src/engine/render/core/abi.generated";
import { depthCompare, describeDepthCompare } from "../../../tools/render-core-proof/depthCompare.mjs";
import { mapTextureOf, readDepthLayer, type Page } from "./g1";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the page's WebGPU objects; the repo has no WebGPU typings of its own
type Gpu = any;

/** The proof module's G2 calls (`proof/src/g2.rs`). */
export interface CascadeModule {
  g2_attach(device: unknown, queue: unknown, drawables: number, batches: number, ranges: number, instances: number): Promise<void>;
  g2_import(slot: number, texture: unknown): void;
  g2_view(layer: number, flags: number, slot: number, numbers: Float32Array): number;
  g2_set_view(row: number, layer: number, flags: number, slot: number, numbers: Float32Array): void;
  g2_pass(view: number, which: number): void;
  g2_begin(): void;
  g2_mesh(layout: number, vertices: Float32Array, indices: Uint32Array, wide: boolean): number;
  g2_material(surface: number, flags: number, cutoff: number, texture: number, uv: Float32Array): number;
  g2_batch(flags: number, mesh: number, material: number, indices: number): number;
  g2_instance(batch: number, world: Float32Array, fade: number): number;
  g2_move(instance: number, world: Float32Array): void;
  g2_plan(): Uint32Array;
  g2_seam(which: number): number;
  g2_stats(): Uint32Array;
}

/** A pair of layers for the runner to compare (`run.mjs`): the images by their key in `__seamProofDepthImages`. */
interface Pair {
  name: string;
  format: "depth32float";
  width: number;
  height: number;
  step?: number;
  a: string;
  b: string;
  expectDifferent?: boolean;
}

const MAP = 1024;
const CASCADES = 3;
/** The generator's depth bias, and each cascade's normal bias (the engine gives each cascade its own). */
const DEPTH_BIAS = 0.0015;
const NORMAL_BIAS = [0.01, 0.02, 0.045];
/** What the core's maps hold before the core draws: no depth the pass writes by clearing. */
const MARKER = 0.25;
/** The import slots of the core's two maps. */
const SLOT_ONE_PASS = 1;
const SLOT_TWO_SEAMS = 2;
/** The alpha texture's id in the material rows (1 plus its index, `coreMeshRows.ts`). */
const ALPHA_TEXTURE = 1;
const ALPHA_CUTOFF = 0.4;
/** The alpha texture's UV transform: powers of two, so both sides' arithmetic is exact. */
const ALPHA_UV = [2, 2, 0.25, 0.5];

/** A seeded sequence in [0, 1) (mulberry32). */
function sequence(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A mesh's arrays, as both sides take them. */
interface Geometry {
  positions: Float32Array;
  normals: Float32Array | null;
  uvs: Float32Array | null;
  indices: Uint32Array;
}

function geometryOf(mesh: Mesh, bare = false): Geometry {
  const positions = new Float32Array(mesh.getVerticesData(VertexBuffer.PositionKind)!);
  const normals = bare ? null : new Float32Array(mesh.getVerticesData(VertexBuffer.NormalKind)!);
  const uvs = bare ? null : new Float32Array(mesh.getVerticesData(VertexBuffer.UVKind)!);
  return { positions, normals, uvs, indices: new Uint32Array(mesh.getIndices()!) };
}

/** The core's interleaved vertices: position, then the normal and the UV set when the mesh has them. */
function interleaved(geometry: Geometry): Float32Array {
  const count = geometry.positions.length / 3;
  const stride = geometry.normals && geometry.uvs ? 8 : 3;
  const out = new Float32Array(count * stride);
  for (let i = 0; i < count; i++) {
    out.set(geometry.positions.subarray(3 * i, 3 * i + 3), stride * i);
    if (stride === 8) {
      out.set(geometry.normals!.subarray(3 * i, 3 * i + 3), stride * i + 3);
      out.set(geometry.uvs!.subarray(2 * i, 2 * i + 2), stride * i + 6);
    }
  }
  return out;
}

/** What one batch of the core draws, and the Babylon meshes that draw the same. */
interface Kind {
  name: string;
  geometry: "box" | "knot" | "plane" | "bare";
  material: "solid" | "twoSided" | "cutout";
  /** Instances that do not mirror, and instances that do. */
  plain: number;
  mirrored: number;
  fade?: boolean;
  /** How large an instance is, at most. */
  size: number;
}

const KINDS: Kind[] = [
  // one batch of the core holds both kinds of instance: it draws them in two draws, each with its own winding
  { name: "boxes", geometry: "box", material: "solid", plain: 34, mirrored: 12, size: 2.4 },
  { name: "knots", geometry: "knot", material: "solid", plain: 18, mirrored: 0, size: 2 },
  // every instance mirrors: one draw with the other winding
  { name: "mirrored knots", geometry: "knot", material: "solid", plain: 0, mirrored: 9, size: 2 },
  { name: "two-sided planes", geometry: "plane", material: "twoSided", plain: 14, mirrored: 5, size: 3 },
  { name: "cutout boxes", geometry: "box", material: "cutout", plain: 12, mirrored: 4, size: 3 },
  { name: "fading knots", geometry: "knot", material: "solid", plain: 12, mirrored: 0, fade: true, size: 2.2 },
  { name: "boxes without normals", geometry: "bare", material: "solid", plain: 8, mirrored: 0, size: 2 },
  // An open mesh with one side, of both handednesses in one batch: a plane that faces away from the light is not
  // drawn. Were an instance drawn with both windings, a closed mesh would hide it (its front faces are the nearer);
  // this one would not.
  { name: "one-sided planes", geometry: "plane", material: "solid", plain: 14, mirrored: 10, size: 3 },
];

/** One instance: its matrix as the core takes it, and whether the two-seam map draws it as a moving caster. */
interface Instance {
  world: Float32Array;
  mirrored: boolean;
  fade: number;
  moving: boolean;
  handle: number;
}

/** How many texels of two layers are further apart than one depth step, and the verdict in a line. */
function compare(a: Float32Array, b: Float32Array, step?: number): { equal: boolean; text: string } {
  const verdict = depthCompare({ format: "depth32float", width: MAP, height: MAP, step, a, b });
  return { equal: verdict.equal, text: describeDepthCompare(verdict) };
}

export async function g2(page: Page, proof: CascadeModule): Promise<void> {
  const { engine, device, say, check, during } = page;
  const g = globalThis as Gpu;
  say("");
  say("G2: the core's cascade pass and Babylon's generator draw the same casters; the layers read back are compared");

  // 1. Babylon's side: a camera, a light, a cascaded generator set as the engine sets its own.
  const scene = new Scene(engine);
  scene.clearColor = new Color4(0.1, 0.2, 0.4, 1);
  const camera = new FreeCamera("g2 camera", new Vector3(0, 11, -24), scene);
  camera.setTarget(new Vector3(0, 1, 6));
  camera.minZ = 1;
  camera.maxZ = 90;
  camera.fov = 0.9;
  const light = new DirectionalLight("g2 sun", new Vector3(-0.42, -1, 0.31).normalize(), scene);
  const generator = new CascadedShadowGenerator(MAP, light);
  generator.numCascades = CASCADES;
  generator.lambda = 0.6;
  generator.cascadeBlendPercentage = 0;
  generator.stabilizeCascades = false;
  generator.shadowMaxZ = camera.maxZ;
  generator.bias = DEPTH_BIAS;
  fadeShadows(generator);
  const map = generator.getShadowMap()!;
  // each cascade's own normal bias, set before the cascade is drawn, as `cascadeBias.ts` does
  map.onBeforeRenderObservable.add((layer) => {
    generator.normalBias = NORMAL_BIAS[layer ?? 0];
  });
  generator.normalBias = NORMAL_BIAS[0];

  // 2. The geometry, made by Babylon's builders and handed to both sides as the same arrays.
  const builders = {
    box: CreateBox("g2 box source", { size: 1 }, scene),
    knot: CreateTorusKnot("g2 knot source", { radius: 0.32, tube: 0.11, radialSegments: 72, tubularSegments: 14 }, scene),
    plane: CreatePlane("g2 plane source", { size: 1 }, scene),
  };
  const geometries: Record<Kind["geometry"], Geometry> = {
    box: geometryOf(builders.box),
    knot: geometryOf(builders.knot),
    plane: geometryOf(builders.plane),
    bare: geometryOf(builders.box, true),
  };
  for (const source of Object.values(builders)) source.dispose();

  // The alpha texture: opaque but for round holes, with mip levels; sampled trilinear and repeating by both sides.
  const side = 64;
  const texels = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const cx = (x % 32) - 15.5;
      const cy = (y % 32) - 15.5;
      const hole = cx * cx + cy * cy < 81 || (x >= 44 && x < 52 && y >= 8 && y < 24);
      texels.set([200, 200, 200, hole ? 0 : 255], (y * side + x) * 4);
    }
  }
  const alpha = RawTexture.CreateRGBATexture(texels, side, side, scene, true, false, Texture.TRILINEAR_SAMPLINGMODE);
  alpha.hasAlpha = true;
  alpha.wrapU = Texture.WRAP_ADDRESSMODE;
  alpha.wrapV = Texture.WRAP_ADDRESSMODE;
  alpha.anisotropicFilteringLevel = 1; // the core's sampler does not filter anisotropically
  [alpha.uScale, alpha.vScale, alpha.uOffset, alpha.vOffset] = ALPHA_UV;

  const materials = {
    solid: new StandardMaterial("g2 solid", scene),
    twoSided: new StandardMaterial("g2 two-sided", scene),
    cutout: new StandardMaterial("g2 cutout", scene),
  };
  materials.twoSided.backFaceCulling = false;
  materials.cutout.diffuseTexture = alpha;
  materials.cutout.transparencyMode = Material.MATERIAL_ALPHATEST;
  materials.cutout.alphaCutOff = ALPHA_CUTOFF;

  // 3. The instances, seeded. A mirrored one has a matrix with a negative determinant. Babylon flips a mesh's faces
  //    by its own world matrix and never by a thin instance's, so the mirrored instances of a kind are a second
  //    Babylon mesh whose world matrix mirrors (as the engine's cluster carriers do, `clusterDraws.ts`), with thin
  //    matrices that give the same product; the core gets the product itself.
  const random = sequence(0x5eed_0b7b);
  const between = (low: number, high: number): number => low + (high - low) * random();
  const kinds: { kind: Kind; instances: Instance[] }[] = KINDS.map((kind) => {
    const instances: Instance[] = [];
    for (let i = 0; i < kind.plain + kind.mirrored; i++) {
      const mirrored = i >= kind.plain;
      const scale = new Vector3(between(0.5, kind.size), between(0.5, kind.size), between(0.5, kind.size));
      if (mirrored) scale.x = -scale.x;
      const rotation = Quaternion.RotationYawPitchRoll(between(0, 6.28), between(0, 6.28), between(0, 6.28));
      const position = new Vector3(between(-16, 16), between(0.5, 6), between(-14, 60));
      const world = new Float32Array(Matrix.Compose(scale, rotation, position).m);
      const fade = kind.fade ? Math.fround(((i + 0.5) / kind.plain) * 1.9 - 0.95) : 0;
      instances.push({ world, mirrored, fade, moving: i % 3 === 1, handle: 0 });
    }
    return { kind, instances };
  });
  const total = kinds.reduce((sum, entry) => sum + entry.instances.length, 0);

  const mirror = Matrix.Scaling(-1, 1, 1);
  const babylonMeshes: Mesh[] = [];
  for (const { kind, instances } of kinds) {
    for (const mirrored of [false, true]) {
      const mine = instances.filter((instance) => instance.mirrored === mirrored);
      if (mine.length === 0) continue;
      const geometry = geometries[kind.geometry];
      const mesh = new Mesh(`g2 ${kind.name}${mirrored ? " (mirrored)" : ""}`, scene);
      const data = new VertexData();
      data.positions = geometry.positions;
      data.indices = geometry.indices;
      if (geometry.normals) data.normals = geometry.normals;
      if (geometry.uvs) data.uvs = geometry.uvs;
      data.applyToMesh(mesh);
      mesh.material = materials[kind.material];
      const thin = new Float32Array(16 * mine.length);
      mine.forEach((instance, i) => {
        thin.set(instance.world, 16 * i);
        // the mesh's world matrix negates x: negate the matrix's first row, so the product is the instance's matrix
        if (mirrored) for (const at of [0, 4, 8, 12]) thin[16 * i + at] = -thin[16 * i + at];
      });
      mesh.thinInstanceSetBuffer("matrix", thin, 16, true);
      if (kind.fade) markFadeSource(mesh, new Float32Array(mine.map((instance) => instance.fade)));
      if (mirrored) mesh.freezeWorldMatrix(mirror);
      mesh.thinInstanceRefreshBoundingInfo(true);
      mesh.alwaysSelectAsActiveMesh = true;
      generator.addShadowCaster(mesh);
      babylonMeshes.push(mesh);
    }
  }

  // 4. Babylon draws its map. A few frames, so that every caster's effect is made, then the layers are read back.
  const frame = (): void => {
    engine.beginFrame();
    scene.render();
    engine.endFrame();
  };
  /** Babylon's layers as the generator is set now, read back with the page's own WebGPU calls. */
  const babylonLayers = async (what: string): Promise<Float32Array[]> => {
    await during(`G2 (${what}): Babylon's scene is ready`, () => scene.whenReadyAsync(true));
    await during(`G2 (${what}): Babylon's frames`, async () => {
      for (let i = 0; i < 5; i++) {
        frame();
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    });
    const texture: Gpu = mapTextureOf(generator);
    check(`G2 (${what}): Babylon's cascade map is a depth32float array, a layer a cascade`, !!texture && texture.format === "depth32float" && texture.depthOrArrayLayers === CASCADES && texture.width === MAP, texture ? `${texture.width} x ${texture.height} x ${texture.depthOrArrayLayers} ${texture.format}` : "none");
    const layers: Float32Array[] = [];
    for (let layer = 0; layer < CASCADES; layer++) layers.push(await during(`G2 (${what}): read Babylon's layer ${layer}`, () => readDepthLayer(device, texture, layer)));
    const covered = layers.map((image) => image.reduce((count, depth) => count + (depth < 1 ? 1 : 0), 0));
    check(`G2 (${what}): Babylon drew casters into every layer`, covered.every((count) => count > 2000), `texels nearer than the far plane: ${covered.join(", ")}`);
    return layers;
  };
  const babylon = await babylonLayers("depth clamp on");

  // 5. What the feed will write of each cascade, read from Babylon after its frame.
  const internals = generator as unknown as { _cachedDirection?: Vector3 };
  const direction = internals._cachedDirection ?? light.direction.clone().normalize();
  const minZ = light.getDepthMinZ(camera);
  const maxZ = light.getDepthMaxZ(camera);
  const viewFlags = (): number => (generator.depthClamp ? CASCADE_FLAGS.DEPTH_CLAMP : 0) | CASCADE_FLAGS.FLIP_Y;
  /** 1 but in the last step, which gives the core a normal bias that is not Babylon's. */
  let normalBiasScale = 1;
  const numbers = (layer: number): Float32Array => {
    const out = new Float32Array(23);
    out.set(generator.getCascadeTransformMatrix(layer)!.m, 0);
    out.set([generator.bias, NORMAL_BIAS[layer] * normalBiasScale, minZ, maxZ, direction.x, direction.y, direction.z], 16);
    return out;
  };
  say(`G2: ${total} instances in ${KINDS.length} batches (${KINDS.map((kind) => `${kind.plain + kind.mirrored} ${kind.name}`).join(", ")}); ${CASCADES} cascades of ${MAP} x ${MAP}; depth bias ${generator.bias}, normal biases ${NORMAL_BIAS.join(", ")}, depth values ${minZ}, ${minZ + maxZ}`);

  // 6. The core's side: two maps of its own on the same device, each layer holding a marker depth.
  const usage = g.GPUTextureUsage;
  const makeMap = (label: string): Gpu => device.createTexture({ label, size: [MAP, MAP, CASCADES], format: "depth32float", usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING | usage.COPY_SRC });
  const onePass: Gpu = makeMap("g2 one pass");
  const twoSeams: Gpu = makeMap("g2 two seams");
  const mark = (texture: Gpu): void => {
    const encoder = device.createCommandEncoder();
    for (let layer = 0; layer < CASCADES; layer++) {
      const view = texture.createView({ dimension: "2d", baseArrayLayer: layer, arrayLayerCount: 1 });
      encoder.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view, depthClearValue: MARKER, depthLoadOp: "clear", depthStoreOp: "store" } }).end();
    }
    device.queue.submit([encoder.finish()]);
  };
  mark(onePass);
  mark(twoSeams);

  await during("G2: the core attaches", () => proof.g2_attach(device, device.queue, 256, 16, 512, 4096));
  const alphaGpu: Gpu = (alpha.getInternalTexture() as unknown as { _hardwareTexture?: { underlyingResource?: unknown } } | null)?._hardwareTexture?.underlyingResource;
  check("G2: the alpha texture has a GPU texture to import", !!alphaGpu && alphaGpu.format === "rgba8unorm", alphaGpu ? `${alphaGpu.width} x ${alphaGpu.height} ${alphaGpu.format}, ${alphaGpu.mipLevelCount} mip levels` : "none");
  await during("G2: imports", () => {
    proof.g2_import(SLOT_ONE_PASS, onePass);
    proof.g2_import(SLOT_TWO_SEAMS, twoSeams);
    proof.g2_import(IMPORT_SLOT_ALPHA_FIRST + ALPHA_TEXTURE - 1, alphaGpu);
  });

  // The first frame's rows. View rows 0 to 2 draw every caster into the first map in one pass each; view rows 3 to 5
  // have the same matrices and draw into the second map: the still casters at the first seam, the moving ones at the
  // second. The host writes its views and passes at every `frame_begin`.
  const [first, counts] = await during("G2: the first frame's rows and plan", () => {
    for (let layer = 0; layer < CASCADES; layer++) proof.g2_view(layer, viewFlags(), SLOT_ONE_PASS, numbers(layer));
    for (let layer = 0; layer < CASCADES; layer++) proof.g2_view(layer, viewFlags(), SLOT_TWO_SEAMS, numbers(layer));
    for (let layer = 0; layer < CASCADES; layer++) proof.g2_pass(layer, PASS_WHICH_ALL);
    for (let layer = 0; layer < CASCADES; layer++) {
      proof.g2_pass(CASCADES + layer, PASS_WHICH_STILL);
      proof.g2_pass(CASCADES + layer, PASS_WHICH_MOVING);
    }
    proof.g2_begin();
    const meshes = {
      box: proof.g2_mesh(MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV, interleaved(geometries.box), geometries.box.indices, false),
      knot: proof.g2_mesh(MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV, interleaved(geometries.knot), geometries.knot.indices, true),
      plane: proof.g2_mesh(MESH_VERTEX_LAYOUT_POSITION_NORMAL_UV, interleaved(geometries.plane), geometries.plane.indices, false),
      bare: proof.g2_mesh(MESH_VERTEX_LAYOUT_POSITION, interleaved(geometries.bare), geometries.bare.indices, false),
    };
    const one = new Float32Array([1, 1, 0, 0]);
    const rows = {
      solid: proof.g2_material(MATERIAL_SURFACE_OPAQUE, MATERIAL_FLAGS.CASTS, 0, 0, one),
      twoSided: proof.g2_material(MATERIAL_SURFACE_OPAQUE, MATERIAL_FLAGS.CASTS | MATERIAL_FLAGS.DOUBLE_SIDED, 0, 0, one),
      cutout: proof.g2_material(MATERIAL_SURFACE_CUTOUT, MATERIAL_FLAGS.CASTS, ALPHA_CUTOFF, ALPHA_TEXTURE, new Float32Array(ALPHA_UV)),
    };
    // a moving caster starts somewhere else, and is moved to its place in every frame after this one
    const elsewhere = new Float32Array(16);
    for (const { kind, instances } of kinds) {
      const batch = proof.g2_batch(kind.fade ? BATCH_FLAGS.FADE : 0, meshes[kind.geometry], rows[kind.material], geometries[kind.geometry].indices.length);
      for (const instance of instances) {
        elsewhere.set(instance.world);
        if (instance.moving) elsewhere[13] += 40;
        instance.handle = proof.g2_instance(batch, elsewhere, instance.fade);
      }
    }
    const planned = proof.g2_plan();
    // In the same task as the plan that asked for the pipelines: none of them can have been made yet.
    return [[proof.g2_seam(SEAM_CASCADES_BEFORE), proof.g2_seam(SEAM_CASCADES_AFTER)], planned] as const;
  });
  const pending = proof.g2_stats();
  check("G2: with its pipelines not made yet, both seams answer not ready", first[0] === STATUS_NOT_READY && first[1] === STATUS_NOT_READY, `statuses ${first[0]} and ${first[1]}; pipelines pending ${pending[0]}, made ${pending[1]}, failed ${pending[2]}; the plan counted ${counts[0]} draws, ${counts[1]} triangles`);
  const untouched: { name: string; image: Float32Array }[] = [];
  for (const [name, texture] of [["one pass", onePass], ["two seams", twoSeams]] as const) {
    for (let layer = 0; layer < CASCADES; layer++) untouched.push({ name: `${name}, layer ${layer}`, image: await readDepthLayer(device, texture, layer) });
  }
  const marker = Math.fround(MARKER);
  const touched = untouched.filter(({ image }) => image.some((depth) => depth !== marker));
  check("G2: and they drew nothing: no layer of either map was drawn into or cleared", touched.length === 0, touched.length ? `changed: ${touched.map((entry) => entry.name).join("; ")}` : `${untouched.length} layers, ${untouched.length * MAP * MAP} texels, all still ${MARKER}`);

  // 7. The frames after: the same rows, the moving casters moved to their places, until the pipelines are made.
  let frames = 1;
  /**
   * The core's frames until one is ready, which draws both seams. Returns the second map's layers as they were
   * between the seams, where Babylon's own shadow task runs in the engine.
   */
  const coreFrames = async (what: string): Promise<Float32Array[]> => {
    let statuses = [STATUS_NOT_READY, STATUS_NOT_READY];
    let planned = counts;
    let notReady = 0;
    const afterFirst: Float32Array[] = [];
    await during(`G2 (${what}): the core's frames`, async () => {
      const deadline = performance.now() + 20_000;
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        frames++;
        for (let layer = 0; layer < CASCADES; layer++) {
          proof.g2_set_view(layer, layer, viewFlags(), SLOT_ONE_PASS, numbers(layer));
          proof.g2_set_view(CASCADES + layer, layer, viewFlags(), SLOT_TWO_SEAMS, numbers(layer));
        }
        proof.g2_begin();
        for (const { instances } of kinds) for (const instance of instances) if (instance.moving) proof.g2_move(instance.handle, instance.world);
        planned = proof.g2_plan();
        const before = proof.g2_seam(SEAM_CASCADES_BEFORE);
        if (before === STATUS_NOT_READY) {
          notReady++;
          const after = proof.g2_seam(SEAM_CASCADES_AFTER);
          if (after !== STATUS_NOT_READY) throw new Error(`the second seam answered ${after} in a frame whose first seam was not ready`);
          const stats = proof.g2_stats();
          if (stats[2] > 0) throw new Error(`${stats[2]} of the caster pipelines failed (the browser's console says why)`);
          if (performance.now() > deadline) throw new Error(`the caster pipelines were not made after 20 s (pending ${stats[0]}, made ${stats[1]})`);
          continue;
        }
        for (let layer = 0; layer < CASCADES; layer++) afterFirst.push(await readDepthLayer(device, twoSeams, layer));
        statuses = [before, proof.g2_seam(SEAM_CASCADES_AFTER)];
        return;
      }
    });
    const made = proof.g2_stats();
    check(`G2 (${what}): once the pipelines are made, both seams draw`, statuses[0] === 0 && statuses[1] === 0, `statuses ${statuses[0]} and ${statuses[1]} in frame ${frames}, after ${notReady} frames that were not ready; pipelines pending ${made[0]}, made ${made[1]}, failed ${made[2]}; the plan counted ${planned[0]} draws, ${planned[1]} triangles`);
    return afterFirst;
  };

  // 8. Read back and compare. The runner compares the same images again, outside the page (`run.mjs`).
  const images: Record<string, Float32Array> = (g.__seamProofDepthImages ??= {});
  const pairs: Pair[] = (g.__seamProofDepthPairs ??= []);
  const pair = (name: string, a: string, b: string, step?: number, expectDifferent = false): { equal: boolean; text: string } => {
    pairs.push({ name, format: "depth32float", width: MAP, height: MAP, step, a, b, expectDifferent });
    return compare(images[a], images[b], step);
  };
  const compareAll = async (what: string, babylonNow: Float32Array[], afterFirst: Float32Array[]): Promise<void> => {
    for (let layer = 0; layer < CASCADES; layer++) {
      images[`${what}: babylon ${layer}`] = babylonNow[layer];
      images[`${what}: core, one pass ${layer}`] = await during(`G2 (${what}): read the core's layer ${layer}`, () => readDepthLayer(device, onePass, layer));
      images[`${what}: core, two seams ${layer}`] = await during(`G2 (${what}): read the two-seam layer ${layer}`, () => readDepthLayer(device, twoSeams, layer));
      images[`${what}: core, after the first seam ${layer}`] = afterFirst[layer];
    }
    for (let layer = 0; layer < CASCADES; layer++) {
      const same = pair(`G2 (${what}): cascade ${layer}: Babylon's layer and the core's`, `${what}: babylon ${layer}`, `${what}: core, one pass ${layer}`);
      check(`G2 (${what}): cascade ${layer}: the core's layer equals Babylon's within one depth step`, same.equal, same.text);
    }
    for (let layer = 0; layer < CASCADES; layer++) {
      const half = pair(`G2 (${what}): cascade ${layer}: one pass, and the first seam alone`, `${what}: core, one pass ${layer}`, `${what}: core, after the first seam ${layer}`, 0, true);
      check(`G2 (${what}): cascade ${layer}: after the first seam the moving casters are not in the layer yet`, !half.equal, half.text);
      const whole = pair(`G2 (${what}): cascade ${layer}: one pass, and two seams`, `${what}: core, one pass ${layer}`, `${what}: core, two seams ${layer}`, 0);
      check(`G2 (${what}): cascade ${layer}: still casters with a clear, then moving casters with a load, leave exactly what one pass leaves`, whole.equal, whole.text);
    }
  };
  await compareAll("depth clamp on", babylon, await coreFrames("depth clamp on"));

  // 9. The same again with the generator's depth clamp off: the depth is the rasteriser's, no fragment stage writes
  //    it, the cascades' matrices reach as far as the casters, and the core's pipelines are others (made as they
  //    are first needed: the frames until then are not ready and draw nothing).
  generator.depthClamp = false;
  const unclamped = await babylonLayers("depth clamp off");
  await compareAll("depth clamp off", unclamped, await coreFrames("depth clamp off"));

  // 10. The comparison can fail: with a normal bias one part in a hundred larger than Babylon's, the core's layers
  //     are not Babylon's.
  normalBiasScale = 1.01;
  await coreFrames("a normal bias 1% off");
  for (let layer = 0; layer < CASCADES; layer++) {
    images[`a normal bias 1% off: core ${layer}`] = await readDepthLayer(device, onePass, layer);
    const off = pair(`G2 (a normal bias 1% off): cascade ${layer}: Babylon's layer and the core's`, `depth clamp off: babylon ${layer}`, `a normal bias 1% off: core ${layer}`, undefined, true);
    check(`G2 (a normal bias 1% off): cascade ${layer}: the core's layer is not Babylon's`, !off.equal, off.text);
  }

  for (const mesh of babylonMeshes) mesh.dispose();
  scene.dispose();
}
