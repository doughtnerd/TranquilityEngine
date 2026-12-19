/**
 * The lightmap baker as the editor sees it (ADR 0690 §3): the Rust core in `native/lightbake/` behind one interface,
 * run either as the committed wasm module (lazy-loaded, one thread a module, stepped tile by tile so a host can report
 * progress and stop; the browser editor and `tools/bake-lightmaps.mjs` run it on a pool of workers, `bakePool.ts`,
 * ADR 0790) or natively through the desktop editor's Tauri commands (threaded, `src-tauri/src/lightbake.rs`, async
 * IPC from the page). The core never sees Babylon or
 * scene files: the caller hands it flat buffers ({@link BakeScene}) and gets texels and probe coefficients back.
 *
 * Both paths take the same packed scene blob and return the same atlas result blob, whose layout `lb_core::packed`
 * documents; `lb_core::scene` documents each buffer. The two descriptions here and there must agree.
 *
 * Units: what comes back is irradiance over π, the radiance a white Lambertian surface reflects (what the renderer's
 * `irradiance` point and `probeVolume/sh.ts` hold). Lights use the engine's units (a directional light of intensity
 * `I` gives `I · cos θ`; point and spot lights fade with the square of distance under the glTF range window).
 */
import { wasmModuleSource } from "../../../engine/wasm/moduleSource";
import type * as LightbakeWasm from "./wasm/myco_lightbake.js";

/** Floats per material in {@link BakeScene.materials}. */
export const MATERIAL_FLOATS = 12;
/** Floats per light in {@link BakeScene.lights}. */
export const LIGHT_FLOATS = 20;
/** Floats per probe in {@link ProbeBakeResult.values}: 12 L1 SH coefficients (`sh.ts`'s layout), then validity. */
export const PROBE_FLOATS = 13;
/** `triangles[2i + 1]` for a triangle that occludes and bounces light but bakes no texels. */
export const NOT_LIGHTMAPPED = 0xffffffff;
/** Light type codes, `lights[i * LIGHT_FLOATS]`. */
export const LightType = { directional: 0, point: 1, spot: 2, rect: 3, disc: 4, tube: 5 } as const;
/** {@link AtlasBakeResult.mask} values. */
export const TexelMask = { padding: 0, covered: 1, insideGeometry: 2 } as const;

/**
 * A bake's input, world space, metres, +Y up, linear RGB.
 *
 * - `positions`, `normals`: 3 floats per vertex (normals need not be unit length; the side they point to is the front).
 * - `uv2`: 2 floats per vertex in the triangle's atlas, [0, 1]². Texel `(x, y)` of a `w × h` atlas covers
 *   `u ∈ [x/w, (x+1)/w)`, `v ∈ [y/h, (y+1)/h)`; results list row `y = 0` (v = 0) first.
 * - `indices`: 3 per triangle.
 * - `triangles`: 2 per triangle, `[material, atlas]` (atlas {@link NOT_LIGHTMAPPED}: occludes and bounces only).
 * - `vertexColors` (optional): RGBA per vertex, multiplying the material's albedo and alpha.
 * - `materials`: {@link MATERIAL_FLOATS} each: `albedo r, g, b, alpha, emission r, g, b (radiance), alpha cutoff
 *   (> 0: alpha-tested), two-sided (0/1), translucent (0; 1 blended, filtering by its albedo; 2 blended and unlit, by
 *   its emission), 0, 0`. A one-sided material's back face absorbs; a translucent one lets rays through times
 *   Lightmass's transmission `lerp(1, base colour, opacity)`.
 * - `lights`: {@link LIGHT_FLOATS} each: `[0] type ({@link LightType}), [1–3] colour × intensity, [4–6] position,
 *   [7–9] direction it shines (node +Z), [10–12] area light width axis (node +X; a tube's axis), [13] range
 *   (0 = unlimited), [14] point/spot emitter radius in metres or directional angular radius in radians, [15] spot
 *   cos(outer half-angle), [16] spot cos(inner half-angle), [17] area width, [18] area height (a disc's axes; a tube's
 *   length and diameter), [19] 1 = bounces only (a `mixed` light: left out of the direct light at texels and probes,
 *   kept where paths reflect), 0 = direct and bounced`. Area lights (ADR 0785 §3.1): a rectangle and a disc (an
 *   ellipse) face +Z, one-sided; a tube is a cylinder along +X with flat ends, emitting outward; all emit radiance
 *   `colour × intensity`.
 * - `environment`: an equirectangular radiance map, RGB, row 0 at the top (+Y), `u = 0.5 + atan2(x, −z)/2π`,
 *   `v = acos(y)/π`. 1 × 1 is a uniform sky; 0 × 0 black.
 * - `atlasMaterials` (optional): per lightmapped atlas, its surfaces' albedo (RGBA) and emission (RGB) rasterised into
 *   its texels; rays hitting that atlas's triangles read these instead of the material constants.
 * - `instances` (optional, ADR 0807 §6): geometry that only shadows and bounces light, each mesh stored once in its own
 *   space and placed by instances (a 3 × 4 object-to-world matrix, row major, the translation in the last column);
 *   a mesh's triangles name material slots, an instance's slots (a range of `slots`) name materials.
 * - `materialTextures` (optional): a material's albedo and alpha over UV0 (RGBA, row 0 at the top, `v = 1`; sampled
 *   at `uv0 × tiling`, bilinear, wrapping), read where a hit has UV0 (instanced meshes), multiplying the material's
 *   constants. Sent divided by its mean: the constants already hold the colour times the texture's mean.
 */
export interface BakeScene {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uv2: Float32Array;
  readonly indices: Uint32Array;
  readonly triangles: Uint32Array;
  readonly vertexColors?: Float32Array;
  readonly materials: Float32Array;
  readonly lights: Float32Array;
  readonly environment: { readonly width: number; readonly height: number; readonly data: Float32Array };
  readonly atlasMaterials?: readonly AtlasMaterial[];
  readonly instances?: BakeInstances;
  readonly materialTextures?: readonly MaterialTexture[];
}

/** A mesh of instanced geometry, in its own space. */
export interface BakeMesh {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  /** 2 floats per vertex, or empty. */
  readonly uv0: Float32Array;
  readonly indices: Uint32Array;
  /** A material slot per triangle. */
  readonly slots: Uint32Array;
}

/** One placement of a mesh. */
export interface BakeInstance {
  readonly mesh: number;
  /** 3 × 4 object-to-world, row major. */
  readonly matrix: readonly number[];
  readonly firstSlot: number;
  readonly slotCount: number;
}

/** The instanced geometry. */
export interface BakeInstances {
  readonly meshes: readonly BakeMesh[];
  readonly instances: readonly BakeInstance[];
  /** Material indices. */
  readonly slots: Uint32Array;
}

/** A material's texture over UV0. */
export interface MaterialTexture {
  readonly material: number;
  readonly width: number;
  readonly height: number;
  readonly tiling: readonly [number, number];
  /** RGBA per texel, row 0 at the top. */
  readonly rgba: Float32Array;
}

/** One atlas's surface texels (the meta pass). */
export interface AtlasMaterial {
  readonly atlas: number;
  readonly width: number;
  readonly height: number;
  /** RGBA per texel. */
  readonly albedo: Float32Array;
  /** RGB per texel (radiance). */
  readonly emission: Float32Array;
}

/** What to bake for one atlas. */
export interface AtlasBakeSettings {
  readonly atlas: number;
  readonly width: number;
  readonly height: number;
  /** Paths per texel. */
  readonly samples: number;
  /** Reflections per path (0: direct light, emission and the sky only). */
  readonly bounces: number;
  /** Also return each texel's dominant light direction. */
  readonly directional: boolean;
  readonly denoise: boolean;
  readonly seed: number;
}

/** A baked atlas. */
export interface AtlasBakeResult {
  readonly width: number;
  readonly height: number;
  /** Irradiance over π, RGB per texel, row v = 0 first; padding and texels inside geometry are dilated. */
  readonly irradiance: Float32Array;
  /** When directional: per texel the luminance-weighted mean direction light comes from (length ≤ 1 = how directional). */
  readonly direction: Float32Array | null;
  /** Per texel, a {@link TexelMask} value. */
  readonly mask: Uint8Array;
  /** Rays traced (the low 32 bits). */
  readonly rays: number;
}

/** What to bake for probes. */
export interface ProbeBakeSettings {
  readonly samples: number;
  readonly bounces: number;
  readonly seed: number;
}

/** Baked probes. */
export interface ProbeBakeResult {
  /** {@link PROBE_FLOATS} per probe: `[r0, rx, ry, rz, g0, gx, gy, gz, b0, bx, by, bz, validity]`. */
  readonly values: Float32Array;
}

/** Progress: tiles done of tiles in all. */
export interface BakeProgress {
  readonly done: number;
  readonly total: number;
}

/** How a bake reports and stops. */
export interface BakeOptions {
  readonly onProgress?: (progress: BakeProgress) => void;
  /** Aborting stops the bake at its next tile; the promise then rejects with an `AbortError`. */
  readonly signal?: AbortSignal;
}

/** A scene loaded into the core (its BVH built), ready for atlas and probe bakes. */
export interface LoadedBakeScene {
  bakeAtlas(settings: AtlasBakeSettings, options?: BakeOptions): Promise<AtlasBakeResult>;
  /** `positions`: 3 floats per probe. */
  bakeProbes(positions: Float32Array, settings: ProbeBakeSettings, options?: BakeOptions): Promise<ProbeBakeResult>;
  /** Frees the core's copy. */
  dispose(): void;
}

/** The baker. */
export interface BakeCore {
  /** `wasm` (browser editor, one thread) or `native` (desktop editor, every core). */
  readonly kind: "wasm" | "native";
  loadScene(scene: BakeScene): Promise<LoadedBakeScene>;
}

const SCENE_MAGIC = 0x314b424c;
const SCENE_HEADER_WORDS = 10;

/** The packed scene blob (`lb_core::packed`): a 10-word header, then every buffer in order, little-endian. */
export function packScene(scene: BakeScene): Uint8Array {
  const vertices = scene.positions.length / 3;
  const colors = scene.vertexColors ?? null;
  const atlases = scene.atlasMaterials ?? [];
  const env = scene.environment;
  // The blob's counts come from these lengths, so a mismatch is caught here, where the buffer can still be named.
  const triangles = scene.indices.length / 3;
  const checks: [string, boolean][] = [
    ["positions", Number.isInteger(vertices)],
    ["normals", scene.normals.length === vertices * 3],
    ["uv2", scene.uv2.length === vertices * 2],
    ["vertexColors", !colors || colors.length === vertices * 4],
    ["indices", Number.isInteger(triangles)],
    ["triangles", scene.triangles.length === triangles * 2],
    ["materials", scene.materials.length > 0 && scene.materials.length % MATERIAL_FLOATS === 0],
    ["lights", scene.lights.length % LIGHT_FLOATS === 0],
    ["environment", env.data.length === env.width * env.height * 3],
    ...atlases.map((a): [string, boolean] => [`atlasMaterials (atlas ${a.atlas})`, a.albedo.length === a.width * a.height * 4 && a.emission.length === a.width * a.height * 3]),
    ...(scene.instances?.meshes ?? []).map((m, i): [string, boolean] => {
      const v = m.positions.length / 3;
      return [`instances (mesh ${i})`, Number.isInteger(v) && m.normals.length === v * 3 && (m.uv0.length === 0 || m.uv0.length === v * 2) && m.indices.length === m.slots.length * 3];
    }),
    ...(scene.instances?.instances ?? []).map((t, i): [string, boolean] => [`instances (instance ${i})`, t.matrix.length === 12]),
    ...(scene.materialTextures ?? []).map((t): [string, boolean] => [`materialTextures (material ${t.material})`, t.rgba.length === t.width * t.height * 4]),
  ];
  const bad = checks.find(([, ok]) => !ok);
  if (bad) throw new Error(`The bake scene's ${bad[0]} buffer has the wrong length for its vertex, triangle or item count.`);
  const parts: (Float32Array | Uint32Array)[] = [
    scene.positions,
    scene.normals,
    scene.uv2,
    ...(colors ? [colors] : []),
    scene.indices,
    scene.triangles,
    scene.materials,
    scene.lights,
    env.data,
  ];
  for (const a of atlases) parts.push(Uint32Array.of(a.atlas, a.width, a.height), a.albedo, a.emission);
  const inst = scene.instances;
  if (inst) {
    parts.push(Uint32Array.of(inst.meshes.length, inst.instances.length, inst.slots.length));
    for (const m of inst.meshes) parts.push(Uint32Array.of(m.positions.length / 3, m.slots.length, m.uv0.length > 0 ? 1 : 0), m.positions, m.normals, m.uv0, m.indices, m.slots);
    for (const t of inst.instances) parts.push(Uint32Array.of(t.mesh, t.firstSlot, t.slotCount), Float32Array.from(t.matrix));
    parts.push(inst.slots);
  }
  const textures = scene.materialTextures ?? [];
  if (textures.length > 0) {
    parts.push(Uint32Array.of(textures.length));
    for (const t of textures) parts.push(Uint32Array.of(t.material, t.width, t.height), Float32Array.from(t.tiling), t.rgba);
  }
  const words = SCENE_HEADER_WORDS + parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(words * 4);
  const view = new DataView(out.buffer);
  const header = [SCENE_MAGIC, vertices, scene.indices.length / 3, scene.materials.length / MATERIAL_FLOATS, scene.lights.length / LIGHT_FLOATS, env.width, env.height, (colors ? 1 : 0) | (inst ? 2 : 0) | (textures.length > 0 ? 4 : 0), atlases.length, 0];
  header.forEach((w, i) => view.setUint32(i * 4, w, true));
  let at = SCENE_HEADER_WORDS * 4;
  for (const p of parts) {
    if (p instanceof Float32Array) for (let i = 0; i < p.length; i++, at += 4) view.setFloat32(at, p[i]!, true);
    else for (let i = 0; i < p.length; i++, at += 4) view.setUint32(at, p[i]!, true);
  }
  return out;
}

/** Reads an atlas result blob (`lb_core::packed`): a 4-word header, irradiance, direction when flagged, mask. */
export function readAtlasResult(bytes: Uint8Array): AtlasBakeResult {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(0, true), height = view.getUint32(4, true);
  const directional = (view.getUint32(8, true) & 1) !== 0;
  const rays = view.getUint32(12, true);
  const n = width * height;
  const floats = (offset: number, count: number): Float32Array => {
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) out[i] = view.getFloat32(offset + i * 4, true);
    return out;
  };
  let at = 16;
  const irradiance = floats(at, n * 3);
  at += n * 12;
  const direction = directional ? floats(at, n * 3) : null;
  if (directional) at += n * 12;
  return { width, height, irradiance, direction, mask: bytes.slice(at, at + n), rays };
}

function abortError(): Error {
  return new DOMException("The bake was cancelled.", "AbortError");
}

/** Yields to the event loop (so a worker hears an abort message) about every 16 ms of tracing. */
function yielder(): () => Promise<void> {
  let last = performance.now();
  return async () => {
    if (performance.now() - last < 16) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    last = performance.now();
  };
}

/** The wasm module behind {@link BakeCore}. */
function wasmCore(glue: typeof LightbakeWasm): BakeCore {
  return {
    kind: "wasm",
    async loadScene(scene) {
      const loaded = new glue.LightbakeScene(packScene(scene));
      const run = async (count: number, step: (tile: number) => void, options: BakeOptions | undefined): Promise<void> => {
        const pause = yielder();
        for (let t = 0; t < count; t++) {
          if (options?.signal?.aborted) throw abortError();
          step(t);
          options?.onProgress?.({ done: t + 1, total: count });
          await pause();
        }
        if (options?.signal?.aborted) throw abortError();
      };
      return {
        async bakeAtlas(s, options) {
          const job = new glue.AtlasJob(loaded, s.atlas, s.width, s.height, s.samples, s.bounces, s.directional, s.denoise, s.seed);
          try {
            await run(job.tile_count(), (t) => job.bake_tile(loaded, t), options);
            return readAtlasResult(job.finish(loaded));
          } finally {
            job.free();
          }
        },
        async bakeProbes(positions, s, options) {
          const job = new glue.ProbeJob(positions, s.samples, s.bounces, s.seed);
          try {
            await run(job.tile_count(), (t) => job.bake_tile(loaded, t), options);
            return { values: job.finish() };
          } finally {
            job.free();
          }
        },
        dispose: () => loaded.free(),
      };
    },
  };
}

let nextJob = 1;

/** The desktop editor's Tauri commands behind {@link BakeCore}. Tauri's JS package loads lazily. */
export function nativeBakeCore(): BakeCore {
  return {
    kind: "native",
    async loadScene(scene) {
      const { Channel, invoke } = await import("@tauri-apps/api/core");
      const id = await invoke<number>("lightbake_load_scene", packScene(scene));
      const run = async (command: string, args: Record<string, unknown>, options: BakeOptions | undefined): Promise<ArrayBuffer> => {
        if (options?.signal?.aborted) throw abortError();
        const job = nextJob++;
        const onProgress = new Channel<[number, number]>(([done, total]) => options?.onProgress?.({ done, total }));
        const abort = () => void invoke("lightbake_cancel", { job });
        options?.signal?.addEventListener("abort", abort, { once: true });
        try {
          return await invoke<ArrayBuffer>(command, { ...args, scene: id, job, onProgress });
        } catch (err) {
          if (options?.signal?.aborted) throw abortError();
          throw err instanceof Error ? err : new Error(String(err));
        } finally {
          options?.signal?.removeEventListener("abort", abort);
        }
      };
      return {
        async bakeAtlas(settings, options) {
          return readAtlasResult(new Uint8Array(await run("lightbake_bake_atlas", { settings }, options)));
        },
        async bakeProbes(positions, s, options) {
          const bytes = await run("lightbake_bake_probes", { positions: Array.from(positions), samples: s.samples, bounces: s.bounces, seed: s.seed }, options);
          return { values: new Float32Array(bytes.slice(0)) };
        },
        dispose: () => void invoke("lightbake_free_scene", { scene: id }),
      };
    },
  };
}

let glueLoading: Promise<typeof LightbakeWasm> | null = null;

/** The wasm module's glue, its module compiled and instantiated: once per worker, page or Node thread. */
export function loadLightbakeGlue(): Promise<typeof LightbakeWasm> {
  glueLoading ??= (async () => {
    const glue = await import("./wasm/myco_lightbake.js");
    await glue.default({ module_or_path: await wasmModuleSource(new URL("./wasm/myco_lightbake_bg.wasm", import.meta.url)) });
    return glue;
  })().catch((err: unknown) => {
    glueLoading = null; // a failed fetch is tried again next time
    throw err;
  });
  return glueLoading;
}

/** The wasm baker on the calling thread: one thread, stepped tile by tile (tests, and where there are no workers). */
export async function loadWasmBakeCore(): Promise<BakeCore> {
  return wasmCore(await loadLightbakeGlue());
}
