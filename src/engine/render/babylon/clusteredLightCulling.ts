/**
 * The clustered light container's light list, culled per view (as Unreal's and Godot's clustered lighting build each
 * view's light grid from the lights inside its frustum).
 *
 * Babylon's `ClusteredLightContainer` writes every light it holds into its light data, sorted by view depth, for each
 * view that draws its tile mask, and draws a proxy per light into that mask. In the Night City bench (1,500 street, sign
 * and window lights, five views a frame) that cost 2.7 ms of main-thread work and 3 ms of GPU work a frame: most lights
 * lie behind or beside the view, and a light behind the camera projects to a proxy over the whole mask (its `w` is
 * clamped), so every tile listed it and every pixel's light loop walked it.
 *
 * `cullClusteredLights` replaces the container's `_updateLightData` with one that
 * - reads each light's values (position, colours, range, spot cone) once a frame, not once a view;
 * - keeps, per view, only the lights whose range reaches inside the view's frustum, sorted by view depth;
 * - draws only those lights' proxies (`thinInstanceCount`).
 * The light data, the depth slices and the flush before the data changes are Babylon's own (`_updateLightData` in
 * `clusteredLightContainer.pure.js`, 8.x), so the materials' light loop reads what it always did. Allocation-free per frame.
 *
 * **The render core's lists** (ADR 0827 stage (b), task B24). While `Graphics.renderCore.extraction` is on and a core
 * host runs for the scene, the container offers the host a feed ({@link CoreLights}) that writes one row of the core's
 * light table for each light the container holds (`LightWriter`: its position and reach, a point or spot light that
 * lights every layer, casts nothing and has no cookie, so the core clusters it), asks for the core's `LIGHTS` stage,
 * and writes the view matrix and projection of each view row whose camera drew the tile mask (the core's light lists
 * read them; the mesh feature's view rows give the planes, near and far). Then, for a camera whose view has a row and
 * lists, the view's lights, their order, the depth slicing and the slices' ranges are the core's (`lights_block`) in
 * place of the culling above: the light data still holds each light's 20 floats as above, in the core's order. The
 * TypeScript culling is the off arm, and draws any view the core has no list for (no row for its camera, a light the
 * core has no row for yet, a frame whose core frame did not run before it drew). Off, nothing of this runs.
 */
import type { ClusteredLightContainer } from "@babylonjs/core/Lights/Clustered/clusteredLightContainer.js";
import type { Light } from "@babylonjs/core/Lights/light.js";
import type { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { Plane } from "@babylonjs/core/Maths/math.plane.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { CoreHost, FrameCapacities } from "../core/CoreHost";
import type { CoreFeed } from "../core/feeds";
import type { LightRow, LightWriter } from "../core/LightWriter";
import { LIGHT_FLAGS, LIGHT_KIND_POINT, LIGHT_KIND_SPOT, VIEW } from "../core/abi";
import { coreViewRowsOf, offerCoreFeed } from "./coreFeeds";

/** Floats per light in Babylon's light data (`vLightData`, diffuse, specular, direction, falloff: five vec4s). */
const FLOATS = 20;
/** Babylon's `LightConstants.LIGHTTYPEID_SPOTLIGHT`. */
const SPOT = 2;

/** What the culling uses of Babylon's container (its internals, as `clusteredLightContainer.pure.js` names them). */
interface ContainerInternals {
  _scene: { getRenderId(): number; getFrameId(): number; activeCamera: Camera | null; useRightHandedSystem: boolean; floatingOriginOffset: Vector3; getEngine(): unknown };
  _camera: Camera | null;
  _sortedLights: (Light & { _currentViewDepth: number })[];
  _lightDataRenderId: number;
  _depthSlices: number;
  _sliceScale: number;
  _sliceBias: number;
  _sliceRanges: Float32Array;
  _lightDataBuffer: Float32Array;
  _lightDataTexture: { update(data: Float32Array): void };
  _proxyMesh: { thinInstanceCount: number };
  _lastBoundLightIndex: number | null;
  _uniformBuffer: { updateFloat2(name: string, x: number, y: number, suffix?: unknown): void; updateFloatArray(name: string, a: Float32Array, suffix?: unknown): void; update(): void };
  _minInverseSquaredRange: number;
  maxRange: number;
  _updateLightData(): void;
  _updateBatches(camera?: Camera | null): { render(): void };
  dispose(doNotRecurse?: boolean, disposeMaterialAndTextures?: boolean): void;
}

interface Engine {
  isWebGPU: boolean;
  flushFramebuffer(): void;
  snapshotRendering: boolean;
  snapshotRenderingMode: number;
}

interface LightInternals {
  computeTransformedInformation(): boolean;
  transformedPosition: Vector3;
  position: Vector3;
  getScaledIntensity(): number;
  diffuse: { r: number; g: number; b: number };
  specular: { r: number; g: number; b: number };
  range: number;
  radius: number;
  _inverseSquaredRange: number;
  getTypeID(): number;
}

const VIEW_POSITION = new Vector3();
const DIRECTION = new Vector3();

/** Replace `container`'s light data update with the culled one (see the head of this file). Once per container. */
export function cullClusteredLights(container: ClusteredLightContainer): void {
  const c = container as unknown as ContainerInternals;
  /** Each light's 20 floats as Babylon writes them, and its world position and range: read once a frame. */
  let values = new Float32Array(0);
  let spheres = new Float32Array(0);
  let valuesFrame = -1;
  let valuesCount = -1;
  /** Each light's depth in the view being written, and the view's lights (indices into `_sortedLights`) by depth. */
  let depths = new Float32Array(0);
  const byDepth = (a: number, b: number) => depths[a]! - depths[b]!;
  const order: number[] = [];

  const readValues = () => {
    const lights = c._sortedLights;
    const n = lights.length;
    if (values.length < n * FLOATS) {
      values = new Float32Array(n * FLOATS);
      spheres = new Float32Array(n * 4);
      depths = new Float32Array(n);
    }
    const offset = c._scene.floatingOriginOffset;
    for (let i = 0; i < n; i++) {
      const light = lights[i] as unknown as LightInternals;
      const off = i * FLOATS;
      const computed = light.computeTransformedInformation();
      const intensity = light.getScaledIntensity();
      const p = computed ? light.transformedPosition : light.position;
      const range = Math.min(light.range, c.maxRange);
      const d = light.diffuse, s = light.specular;
      values[off] = p.x - offset.x;
      values[off + 1] = p.y - offset.y;
      values[off + 2] = p.z - offset.z;
      values[off + 3] = 0;
      values[off + 4] = d.r * intensity;
      values[off + 5] = d.g * intensity;
      values[off + 6] = d.b * intensity;
      values[off + 7] = range;
      values[off + 8] = s.r * intensity;
      values[off + 9] = s.g * intensity;
      values[off + 10] = s.b * intensity;
      values[off + 11] = light.radius;
      values[off + 12] = 0;
      values[off + 13] = 0;
      values[off + 14] = 0;
      values[off + 15] = -1;
      values[off + 16] = range;
      values[off + 17] = Math.max(light._inverseSquaredRange, c._minInverseSquaredRange);
      values[off + 18] = 0;
      values[off + 19] = 0;
      if (light.getTypeID() === SPOT) {
        const spot = light as unknown as SpotLight & { transformedDirection: Vector3; _cosHalfAngle: number; _lightAngleScale: number; _lightAngleOffset: number };
        const dir = Vector3.NormalizeToRef(computed ? spot.transformedDirection : spot.direction, DIRECTION);
        values[off + 3] = spot.exponent;
        values[off + 12] = dir.x;
        values[off + 13] = dir.y;
        values[off + 14] = dir.z;
        values[off + 15] = spot._cosHalfAngle;
        values[off + 18] = spot._lightAngleScale;
        values[off + 19] = spot._lightAngleOffset;
      }
      spheres[i * 4] = p.x;
      spheres[i * 4 + 1] = p.y;
      spheres[i * 4 + 2] = p.z;
      spheres[i * 4 + 3] = range;
    }
  };

  // Each scene renderer of a view (opaque, transparent, decals) draws the tile mask again for its camera (Babylon's
  // `ObjectRenderer` with `enableClusteredLights`): the same lights, camera and frame give the same mask, so a draw
  // for the camera that drew the mask last, in the same frame, is skipped. Another view drawing in between makes the
  // next one draw it again.
  const updateBatches = c._updateBatches.bind(c);
  const kept = { render() {} };
  let maskCamera: Camera | null = null;
  let maskFrame = -1;
  c._updateBatches = (camera: Camera | null = null) => {
    const frame = c._scene.getFrameId();
    if (camera && camera === maskCamera && frame === maskFrame && c._sortedLights.length === valuesCount) return kept;
    maskCamera = camera;
    maskFrame = frame;
    return updateBatches(camera);
  };

  const core = new CoreLights(c);
  const take = offerCoreFeed(c._scene, core);
  const dispose = c.dispose;
  c.dispose = function (this: ContainerInternals, doNotRecurse?: boolean, disposeMaterialAndTextures?: boolean) {
    take();
    core.detach(null);
    dispose?.call(this, doNotRecurse, disposeMaterialAndTextures);
  };

  c._updateLightData = function (this: ContainerInternals) {
    const scene = this._scene;
    const camera = this._camera || scene.activeCamera;
    const renderId = scene.getRenderId();
    if (!camera || this._lightDataRenderId === renderId) return;
    this._lightDataRenderId = renderId;
    const lights = this._sortedLights;
    const n = lights.length;
    const frame = scene.getFrameId();
    if (frame !== valuesFrame || n !== valuesCount) {
      readValues();
      valuesFrame = frame;
      valuesCount = n;
    }
    core.saw(camera);
    if (core.lists(this, camera, n, values)) return publish(this, scene, core.listed);
    // The view's lights: those whose range sphere reaches inside every plane of its frustum.
    const cam = camera as Camera & { _updateFrustumPlanes(): void; _frustumPlanes: Plane[] };
    cam._updateFrustumPlanes();
    const planes = cam._frustumPlanes;
    const view = camera.getViewMatrix();
    const handed = scene.useRightHandedSystem ? -1 : 1;
    let count = 0;
    outer: for (let i = 0; i < n; i++) {
      const x = spheres[i * 4]!, y = spheres[i * 4 + 1]!, z = spheres[i * 4 + 2]!, r = spheres[i * 4 + 3]!;
      for (let k = 0; k < planes.length; k++) {
        const pl = planes[k]!;
        if (pl.normal.x * x + pl.normal.y * y + pl.normal.z * z + pl.d < -r) continue outer;
      }
      Vector3.TransformCoordinatesFromFloatsToRef(x, y, z, view, VIEW_POSITION);
      const depth = handed * VIEW_POSITION.z;
      // Past the view's far distance (a mirrored view's oblique frustum has no far plane of its own) or behind its near.
      if (depth - r > camera.maxZ || depth + r < camera.minZ) continue;
      depths[i] = depth;
      order[count++] = i;
    }
    order.length = count;
    order.sort(byDepth);
    // Babylon's depth slices (DOOM 2016's subdivision), over the view's lights.
    const logFarNear = Math.log(camera.maxZ / camera.minZ);
    this._sliceScale = this._depthSlices / logFarNear;
    this._sliceBias = -(this._depthSlices * Math.log(camera.minZ)) / logFarNear;
    this._sliceRanges.fill(0);
    let minSlice = -1;
    const buf = this._lightDataBuffer;
    for (let j = 0; j < count; j++) {
      const i = order[j]!;
      buf.set(values.subarray(i * FLOATS, i * FLOATS + FLOATS), j * FLOATS);
      const depth = depths[i]!;
      lights[i]!._currentViewDepth = depth;
      const range = values[i * FLOATS + 7]!;
      const near = depth - range, far = depth + range, minZ = camera.minZ;
      const first = near < minZ ? -1 : Math.floor(Math.log(near) * this._sliceScale + this._sliceBias);
      const last = far < minZ ? -1 : Math.floor(Math.log(far) * this._sliceScale + this._sliceBias);
      for (let s = first; s <= last; s++) {
        if (s < 0 || s >= this._depthSlices) continue;
        if (s > minSlice) {
          this._sliceRanges[s * 2] = j;
          minSlice = s;
        }
        this._sliceRanges[s * 2 + 1] = j;
      }
    }
    publish(this, scene, count);
  };
}

/** The view's `count` lights are in the light data and the slices: draw their proxies and hand Babylon the data. */
function publish(c: ContainerInternals, scene: ContainerInternals["_scene"], count: number): void {
  c._proxyMesh.thinInstanceCount = count;
  const engine = scene.getEngine() as Engine;
  // Babylon's: previous passes keep the old data, later ones read the new.
  if (engine.isWebGPU) engine.flushFramebuffer();
  c._lightDataTexture.update(c._lightDataBuffer);
  if (c._lastBoundLightIndex !== null && engine.snapshotRendering && engine.snapshotRenderingMode === 1) {
    c._uniformBuffer.updateFloat2("vSliceData", c._sliceScale, c._sliceBias, c._lastBoundLightIndex);
    c._uniformBuffer.updateFloatArray("vSliceRanges", c._sliceRanges, c._lastBoundLightIndex);
    c._uniformBuffer.update();
  }
}

/** The core's slices a view (`render_core::lights::list::SLICES`): its slice ranges replace Babylon's only when the container has as many. */
const CORE_SLICES = 16;
/** The core's largest reach (`list::MAX_RANGE`): a container that reaches further keeps the TypeScript culling. */
const CORE_MAX_RANGE = 16383;
/** Rows a camera's view may have and still have its matrices written (more views than this draw on the off arm). */
const MATRIX_ROWS = 64;

/**
 * The container's feed of the render core (see the head of this file): its lights' rows, the `LIGHTS` stage, the view
 * matrices of the cameras that draw its mask, and, at the draw, the core's lists in place of the culling. One a
 * container, offered to the scene's host (`coreFeeds.ts`); its writer is loaded when a host first asks.
 */
class CoreLights implements CoreFeed {
  readonly part = "extraction" as const;
  private writer: LightWriter | null = null;
  /** Makes a writer, once the module is loaded: each host starts with a writer that has reserved nothing. */
  private make: (() => LightWriter) | null = null;
  private loading: Promise<void> | null = null;
  private gone = false;
  private host: CoreHost | null = null;
  /** By the container's place: the light whose row it is, the row's handle and row, and what was written (x, y, z, reach, kind). */
  private owners: (Light | null)[] = [];
  private handles = new Uint32Array(0);
  private rows = new Uint32Array(0);
  private written = new Float32Array(0);
  /** By light row: the container's place of the light it holds, −1 for none. */
  private placeOf = new Int32Array(0);
  /** Lights the last `write` gave rows, and whether every one of them has its row this frame. */
  private mirrored = 0;
  private complete = false;
  /** The core's lists are this frame's: set by `apply`, taken by the first draw of the next Babylon frame. */
  private pending = false;
  private listFrame = -1;
  /** The cameras that drew the mask, and the view rows whose matrices the last `write` wrote. */
  private readonly cameras: Camera[] = [];
  private readonly matrixRows = new Uint8Array(MATRIX_ROWS);
  /** The lights of the view the last {@link lists} filled. */
  listed = 0;
  /** The row written, refilled for each light. */
  private row: LightRow | null = null;
  /** A light's handle by light, while the container's order changes (lights removed): the slow path only. */
  private readonly handleOf = new WeakMap<Light, number>();

  constructor(private readonly c: ContainerInternals) {}

  load(): Promise<void> {
    return (this.loading ??= import("../core/LightWriter").then((m) => {
      if (this.gone) return;
      this.make = () => new m.LightWriter();
      this.writer = this.make();
      this.row = m.lightRow();
    }));
  }

  prepare(host: CoreHost, capacities: FrameCapacities): void {
    this.pending = false;
    if (this.gone) return;
    if (this.writer === null) return void this.load(); // offered to a host made before it: it feeds a frame later
    const n = this.c._sortedLights.length;
    this.writer.request(host);
    capacities.lights = Math.max(capacities.lights ?? 0, n);
    this.writer.reserve(host, n);
  }

  write(host: CoreHost): void {
    const writer = this.writer, row = this.row;
    if (writer === null || row === null || this.gone) return;
    const lights = this.c._sortedLights;
    const n = lights.length;
    if (!this.sameOrder(lights)) this.reorder(host, lights);
    this.grow(n);
    let complete = true;
    const max = this.c.maxRange;
    for (let i = 0; i < n; i++) {
      const light = lights[i] as unknown as LightInternals;
      if (this.handles[i] === 0) {
        const handle = writer.alloc(host);
        if (handle === 0) {
          complete = false;
          continue;
        }
        this.handles[i] = handle;
        this.handleOf.set(lights[i]!, handle);
        this.written[i * 5 + 4] = -1; // new: written below
      }
      const p = light.computeTransformedInformation() ? light.transformedPosition : light.position;
      const reach = Math.min(light.range, max);
      const kind = light.getTypeID() === SPOT ? LIGHT_KIND_SPOT : LIGHT_KIND_POINT;
      const w = this.written, o = i * 5;
      const x = Math.fround(p.x), y = Math.fround(p.y), z = Math.fround(p.z), r = Math.fround(reach);
      if (w[o] === x && w[o + 1] === y && w[o + 2] === z && w[o + 3] === r && w[o + 4] === kind) continue;
      row.kind = kind;
      row.flags = LIGHT_FLAGS.ENABLED;
      row.x = p.x;
      row.y = p.y;
      row.z = p.z;
      row.range = reach;
      const at = writer.write(host, this.handles[i]!, row);
      if (at === 0) {
        // A stale handle (the host was replaced under it): a new row the next frame.
        this.handles[i] = 0;
        complete = false;
        continue;
      }
      if (this.rows[i] !== at) {
        if (this.rows[i] !== 0 && this.placeOf[this.rows[i]!] === i) this.placeOf[this.rows[i]!] = -1;
        this.rows[i] = at;
        this.growRows(at);
        this.placeOf[at] = i;
      }
      w[o] = x;
      w[o + 1] = y;
      w[o + 2] = z;
      w[o + 3] = r;
      w[o + 4] = kind;
    }
    this.mirrored = n;
    this.complete = complete;
    this.writeMatrices(host);
  }

  apply(host: CoreHost): void {
    this.host = host;
    this.pending = this.complete && !this.gone;
  }

  detach(host: CoreHost | null): void {
    if (host === null) this.gone = true;
    this.host = null;
    this.pending = false;
    this.listFrame = -1;
    // The host's handles die with it: every light is given a new row by the next host.
    this.handles.fill(0);
    this.rows.fill(0);
    this.placeOf.fill(-1);
    this.owners.length = 0;
    this.mirrored = 0;
    this.complete = false;
    this.writer = this.make !== null && !this.gone ? this.make() : null;
  }

  /** The draw: `camera` drew the mask, so its view's matrices are written from the next frame on. */
  saw(camera: Camera): void {
    const cameras = this.cameras;
    for (let i = 0; i < cameras.length; i++) if (cameras[i] === camera) return;
    cameras.push(camera);
  }

  /**
   * The draw, for `camera`'s view: fills the light data and the slices from the core's lists when it has this frame's
   * for the view, and every light it lists is one of the container's `n` (whose 20 floats are in `values`, by place).
   * False: the TypeScript culling draws the view.
   */
  lists(c: ContainerInternals, camera: Camera, n: number, values: Float32Array): boolean {
    const frame = c._scene.getFrameId();
    if (this.pending) {
      this.pending = false;
      this.listFrame = frame;
    }
    const host = this.host, writer = this.writer;
    if (host === null || writer === null || this.listFrame !== frame || n !== this.mirrored) return false;
    if (c._depthSlices !== CORE_SLICES || c.maxRange > CORE_MAX_RANGE) return false;
    const rows = coreViewRowsOf(c._scene);
    const view = rows ? rows.viewRowOf(camera.id) : -1;
    if (view < 0 || view >= MATRIX_ROWS || this.matrixRows[view] === 0) return false;
    if (!writer.read(host) || view >= writer.views) return false;
    const count = writer.clustered(view);
    const buf = c._lightDataBuffer;
    if (count * FLOATS > buf.length) return false;
    const placeOf = this.placeOf;
    for (let j = 0; j < count; j++) {
      const lightRow = writer.light(view, j);
      const i = lightRow < placeOf.length ? placeOf[lightRow]! : -1;
      if (i < 0 || i >= n) return false;
      const from = i * FLOATS, to = j * FLOATS;
      for (let k = 0; k < FLOATS; k++) buf[to + k] = values[from + k]!;
    }
    c._sliceScale = writer.sliceScale(view);
    c._sliceBias = writer.sliceBias(view);
    writer.sliceRanges(view, c._sliceRanges, CORE_SLICES);
    this.listed = count;
    return true;
  }

  /** The view rows of the cameras that drew the mask: their view matrix and projection, as Babylon draws them. */
  private writeMatrices(host: CoreHost): void {
    const flags = this.matrixRows;
    flags.fill(0);
    const rows = coreViewRowsOf(this.c._scene);
    if (rows === null || this.cameras.length === 0) return;
    const t = host.table(VIEW);
    const capacity = t.viewMatrix.length / 16;
    for (let i = 0; i < this.cameras.length; i++) {
      const camera = this.cameras[i]!;
      const row = rows.viewRowOf(camera.id);
      if (row < 0 || row >= capacity || row >= MATRIX_ROWS) continue;
      t.viewMatrix.set(camera.getViewMatrix().m, row * 16);
      t.projection.set(camera.getProjectionMatrix().m, row * 16);
      flags[row] = 1;
    }
  }

  /** Whether the container holds the lights it held at the last write, in the same places (more may follow). */
  private sameOrder(lights: readonly Light[]): boolean {
    const owners = this.owners;
    if (lights.length < owners.length) return false;
    for (let i = 0; i < owners.length; i++) if (owners[i] !== lights[i]) return false;
    for (let i = owners.length; i < lights.length; i++) owners[i] = lights[i]!;
    return true;
  }

  /**
   * The container's lights moved or went (Babylon's `removeLight`): each light keeps its row by light, the rows of the
   * lights gone are given back. Not per frame: only when the order changed.
   */
  private reorder(host: CoreHost, lights: readonly Light[]): void {
    const writer = this.writer!;
    const kept = new Set<Light>(lights);
    for (let i = 0; i < this.owners.length; i++) {
      const old = this.owners[i];
      if (old && !kept.has(old)) {
        const handle = this.handleOf.get(old) ?? 0;
        writer.free(host, handle);
        this.handleOf.delete(old);
      }
    }
    this.grow(lights.length);
    this.placeOf.fill(-1);
    this.rows.fill(0);
    for (let i = 0; i < lights.length; i++) {
      this.owners[i] = lights[i]!;
      this.handles[i] = this.handleOf.get(lights[i]!) ?? 0;
      this.written[i * 5 + 4] = -1; // its place changed: written again below
    }
    this.owners.length = lights.length;
  }

  /** Room for `n` lights by place (grown by half again; never per frame once the container's largest is seen). */
  private grow(n: number): void {
    if (this.handles.length >= n) return;
    const size = Math.max(16, n + (n >> 1));
    const handles = new Uint32Array(size), rows = new Uint32Array(size), written = new Float32Array(size * 5);
    handles.set(this.handles);
    rows.set(this.rows);
    written.set(this.written);
    written.fill(-1, this.written.length);
    this.handles = handles;
    this.rows = rows;
    this.written = written;
  }

  /** Room for light row `row` in {@link placeOf}. */
  private growRows(row: number): void {
    if (row < this.placeOf.length) return;
    const size = Math.max(64, row + 1 + (row >> 1));
    const placeOf = new Int32Array(size).fill(-1);
    placeOf.set(this.placeOf);
    this.placeOf = placeOf;
  }
}
