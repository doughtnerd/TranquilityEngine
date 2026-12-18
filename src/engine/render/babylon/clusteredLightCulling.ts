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
 */
import type { ClusteredLightContainer } from "@babylonjs/core/Lights/Clustered/clusteredLightContainer.js";
import type { Light } from "@babylonjs/core/Lights/light.js";
import type { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { Plane } from "@babylonjs/core/Maths/math.plane.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";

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
    this._proxyMesh.thinInstanceCount = count;
    const engine = scene.getEngine() as Engine;
    // Babylon's: previous passes keep the old data, later ones read the new.
    if (engine.isWebGPU) engine.flushFramebuffer();
    this._lightDataTexture.update(buf);
    if (this._lastBoundLightIndex !== null && engine.snapshotRendering && engine.snapshotRenderingMode === 1) {
      this._uniformBuffer.updateFloat2("vSliceData", this._sliceScale, this._sliceBias, this._lastBoundLightIndex);
      this._uniformBuffer.updateFloatArray("vSliceRanges", this._sliceRanges, this._lastBoundLightIndex);
      this._uniformBuffer.update();
    }
  };
}
