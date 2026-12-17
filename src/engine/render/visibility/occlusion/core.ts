/**
 * The occlusion core over `native/visibility`'s `vis-wasm` module (ADR 0543 §2): the TypeScript side owns the views over
 * wasm memory. Per view it writes the header, the occluder triangles, their errors and edge neighbours and the occludee
 * boxes into the module's regions, runs it, and reads back one byte per occludee (layout: `vis-wasm/src/lib.rs`).
 *
 * The module loads lazily, the first time a view with occlusion on is drawn, once per page (and once per Node process),
 * as the animation core's does: browsers fetch `myco_visibility_bg.wasm` (Vite serves and bundles it beside this
 * module), Node reads it from disk. It is built for `simd128` with no scalar build, so a runtime without it never
 * downloads the module: the loader warns once and occlusion stays off. Not public API.
 */
import { supportsSimd128 } from "../../../wasm/simd";
import { visibilityModule } from "./module";
import type { OcclusionCamera, OcclusionCore, VisibilityView } from "../types";

/** The glue's exports this module uses (`wasm/myco_visibility.d.ts`). */
export interface VisibilityWasm {
  init(width: number, height: number, maxTriangles: number, maxBoxes: number): number;
  occlude(nTriangles: number, nBoxes: number): number;
  view_ptr(): number;
  view_len(): number;
  triangles_ptr(): number;
  errors_ptr(): number;
  neighbors_ptr(): number;
  boxes_ptr(): number;
  hidden_ptr(): number;
  stats_ptr(): number;
  stats_len(): number;
  depth_ptr(): number;
  shutdown(): void;
}

/** `init` and `occlude` results (`vis-wasm`'s constants). */
const OK = 0;

/** The view header's layout: matrix (16), eye (3), near, far, sx, sy. */
const VIEW_LEN = 23;

/** A view's counters after a run: status, then `vis_raster::Stats` in field order. */
export interface OcclusionRun {
  /** Occluder triangles given, and those that reached the buffer. */
  readonly triangles: number;
  readonly rasterised: number;
  /** Occludees tested in the frustum, and proven hidden. */
  readonly tested: number;
  readonly culled: number;
}

/** Typed views over the module's regions, for one memory buffer and layout. */
interface Regions {
  readonly mem: ArrayBuffer;
  readonly layout: number;
  readonly header: Float32Array;
  readonly triangles: Float32Array;
  readonly errors: Float32Array;
  readonly neighbors: Uint32Array;
  readonly boxes: Float32Array;
  readonly hidden: Uint8Array;
  readonly stats: Uint32Array;
}

/** @internal The core over an instantiated module. One per page: the module keeps one buffer. */
export class WasmOcclusionCore implements OcclusionCore {
  private triangleCapacity = 0;
  private boxCapacity = 0;
  private ready = false;
  /** Grows each time `init` lays the regions out again. */
  private layout = 0;
  private views: Regions | null = null;
  private readonly result = { triangles: 0, rasterised: 0, tested: 0, culled: 0 };

  constructor(
    private readonly wasm: VisibilityWasm,
    private readonly buffer: () => ArrayBuffer,
    private width: number,
    private height: number,
  ) {}

  /** The buffer's size in pixels (the tier's `occlusionBuffer`); changing it allocates the core again. */
  get size(): { readonly width: number; readonly height: number } {
    return { width: this.width, height: this.height };
  }

  resize(width: number, height: number): void {
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.ready = false;
  }

  /**
   * The `OcclusionCore` run. `n` triangles and `m` boxes are read (by default all of `errors` and `occludees`), so a
   * caller can pass its whole scratch arrays (grown by doubling) with this frame's counts: nothing is allocated in a
   * steady frame (W2-A), and the result is this core's own record, valid until the next call.
   */
  occlude(view: VisibilityView, camera: OcclusionCamera, occluders: Float32Array, errors: Float32Array, neighbors: Uint32Array, occludees: Float32Array, hidden: Uint8Array, n = errors.length, m = occludees.length / 6): OcclusionRun {
    const out = this.result;
    out.triangles = n;
    out.rasterised = out.tested = out.culled = 0;
    // Room for the whole arrays given, so each copies in one `set` into a view kept over the module's region.
    if (!this.reserve(Math.max(n, errors.length), Math.max(m, occludees.length / 6))) return out;
    const r = this.regions();
    const header = r.header;
    header.set(view.viewProjection, 0);
    header[16] = camera.eye[0];
    header[17] = camera.eye[1];
    header[18] = camera.eye[2];
    header[19] = camera.near;
    header[20] = camera.far;
    header[21] = camera.sx;
    header[22] = camera.sy;
    r.triangles.set(occluders.length <= r.triangles.length ? occluders : occluders.subarray(0, n * 9));
    r.errors.set(errors);
    r.neighbors.set(neighbors.length <= r.neighbors.length ? neighbors : neighbors.subarray(0, n * 3));
    r.boxes.set(occludees);
    const status = this.wasm.occlude(n, m);
    // The module may have grown its memory: views over the old buffer are detached.
    const after = this.regions();
    if (status !== OK) return out;
    const back = after.hidden;
    let culled = 0;
    for (let i = 0; i < m; i++) {
      if (back[i]) {
        hidden[i] = 1;
        culled++;
      }
    }
    // Stats: [status, triangles, invalid, facing_away, near_skipped, clipped, rasterised, tested, outside, near_visible, culled].
    const stats = after.stats;
    out.triangles = stats[1];
    out.rasterised = stats[6];
    out.tested = stats[7];
    out.culled = culled;
    return out;
  }

  /** Views over the module's regions, made again only when its memory grew or `init` laid them out anew. */
  private regions(): Regions {
    const mem = this.buffer();
    const r = this.views;
    if (r && r.mem === mem && r.layout === this.layout) return r;
    const w = this.wasm, t = this.triangleCapacity, b = this.boxCapacity;
    return (this.views = {
      mem,
      layout: this.layout,
      header: new Float32Array(mem, w.view_ptr(), VIEW_LEN),
      triangles: new Float32Array(mem, w.triangles_ptr(), t * 9),
      errors: new Float32Array(mem, w.errors_ptr(), t),
      neighbors: new Uint32Array(mem, w.neighbors_ptr(), t * 3),
      boxes: new Float32Array(mem, w.boxes_ptr(), b * 6),
      hidden: new Uint8Array(mem, w.hidden_ptr(), b),
      stats: new Uint32Array(mem, w.stats_ptr(), w.stats_len()),
    });
  }

  /** The last view's buffer (1/w per pixel, 0 where nothing was drawn), row by row from the top, for the debug image. */
  depth(): { readonly width: number; readonly height: number; readonly data: Float32Array } | null {
    if (!this.ready) return null;
    return { width: this.width, height: this.height, data: new Float32Array(this.buffer(), this.wasm.depth_ptr(), this.width * this.height).slice() };
  }

  dispose(): void {
    this.wasm.shutdown();
    this.ready = false;
  }

  /** Room for `n` triangles and `m` boxes, growing (and allocating the core again) by doubling. */
  private reserve(n: number, m: number): boolean {
    if (this.ready && n <= this.triangleCapacity && m <= this.boxCapacity) return true;
    const tc = Math.max(this.triangleCapacity, 1024), bc = Math.max(this.boxCapacity, 1024);
    let t = tc, b = bc;
    while (t < n) t *= 2;
    while (b < m) b *= 2;
    if (this.wasm.init(this.width, this.height, t, b) !== OK) {
      this.ready = false;
      return false;
    }
    this.triangleCapacity = t;
    this.boxCapacity = b;
    this.layout++;
    this.ready = true;
    return true;
  }
}

/** @internal The outcome of a load. */
export type OcclusionCoreLoad = { readonly status: "ready"; readonly core: WasmOcclusionCore } | { readonly status: "unsupported" };

/** @internal What a loader depends on. */
export interface OcclusionCoreLoaderDeps {
  supportsSimd(): boolean;
  instantiate(): Promise<{ readonly wasm: VisibilityWasm; readonly memory: WebAssembly.Memory }>;
  warn(message: string): void;
}

/** @internal A loader: the first call loads, later calls share the outcome; a failed load warns once and stays off. */
export type OcclusionCoreLoader = (width: number, height: number) => Promise<OcclusionCoreLoad>;

const UNSUPPORTED: OcclusionCoreLoad = Object.freeze({ status: "unsupported" });

/** @internal A loader over `deps`. */
export function createOcclusionCoreLoader(deps: OcclusionCoreLoaderDeps): OcclusionCoreLoader {
  let loading: Promise<OcclusionCoreLoad> | null = null;
  return (width, height) =>
    (loading ??= (async () => {
      if (!deps.supportsSimd()) {
        deps.warn("[myco] occlusion culling: this browser's WebAssembly has no SIMD (simd128), so occlusion culling stays off.");
        return UNSUPPORTED;
      }
      try {
        const { wasm, memory } = await deps.instantiate();
        return { status: "ready" as const, core: new WasmOcclusionCore(wasm, () => memory.buffer, width, height) };
      } catch (err) {
        deps.warn(`[myco] occlusion culling: the occlusion core didn't load (${(err as Error)?.message ?? err}), so occlusion culling stays off.`);
        return UNSUPPORTED;
      }
    })());
}

/** @internal The page's loader. */
export const loadOcclusionCore: OcclusionCoreLoader = createOcclusionCoreLoader({
  supportsSimd: supportsSimd128,
  instantiate: visibilityModule,
  warn: (message) => console.warn(message),
});
