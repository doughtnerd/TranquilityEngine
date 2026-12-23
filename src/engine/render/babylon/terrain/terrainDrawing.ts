/**
 * One terrain on the Babylon backend (ADR 0689 §2): its textures, its splat material and the patch meshes it draws
 * with. Renderer-neutral code (the Terrain plugin's feature) chooses the patches and hands plain data in; this module
 * only turns that into Babylon objects, and names no plugin type.
 *
 * - **Meshes**: one mesh per stitch mask (16 at most, made when first needed), all sharing the patch grid's
 *   positions, each with its own stitched index buffer; the selected patches of a mask are its thin instances (the
 *   instance matrix places and sizes the patch, `terrainMaterial.ts`). So a terrain is at most 16 draws. Patches are
 *   chosen once a frame (thin-instance buffers are GPU buffers written before the frame is submitted, so one set
 *   serves every view of the frame). Each mesh's bounds are the terrain's box, so shadow and view culling keep it.
 * - **Shadows**: Babylon's shadow maps draw the lifted surface through a shadow-depth wrapper. Each mesh is also
 *   marked as a heightfield caster (`heightfieldCasters.ts`, ADR 0823) with its patches' height ranges, so the virtual
 *   shadow maps lift and cache it themselves.
 * - **Textures**: the heightmap as an RG8 texture (high and low byte, unfiltered), the splat maps as RGBA8 (a black
 *   1 × 1 stand-in for a missing second map), the layers' albedo (mask in alpha) and normal maps as two texture arrays
 *   of `LAYER_TEXTURE_SIZE`² decoded from their image files (1 × 1 stand-ins, tint only, until they load).
 * - **Shadows**: while it casts, a `ShadowDepthWrapper` over a vertex-only twin material, so shadow maps draw the
 *   lifted surface (as graph materials with vertex offsets do).
 */
import type { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { useSpecularAntiAliasing } from "../enginePbr";
import { drawnHeight, drawnViewport } from "../drawnSize";
import { heldHeight } from "../../heldHeight";
import { ShadowDepthWrapper } from "@babylonjs/core/Materials/shadowDepthWrapper.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { RawTexture2DArray } from "@babylonjs/core/Materials/Textures/rawTexture2DArray.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Sink } from "../refill";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import "@babylonjs/core/Meshes/thinInstanceMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { shadowRemappedVariables, shareShadowEffects } from "../graphMaterial";
import { TERRAIN_SHADER_LAYERS, TerrainMaterialPlugin, type TerrainShaderState } from "./terrainMaterial";
import { setThinInstanceMatrices } from "../thinInstanceMatrices";
import { markHeightfieldCaster } from "../heightfieldCasters";
import { markThinInstancesChanged } from "../localShadows";
import type { FieldHeightmap } from "../../distanceField";
import { setSceneFieldTerrain } from "../distanceFieldTask";
import { terrainAlbedo, type TerrainAlbedoSplat } from "../../gi/terrainAlbedo";
import type { LightmapSlot } from "../../lightmaps/worldLightmaps";
import { markTerrainLightmapSource } from "../lightmapPlugin";

/** Texels a side of each layer's textures in the layer arrays. */
export const LAYER_TEXTURE_SIZE = 1024;

/** One layer as the drawing takes it: texture references, its tiling and its linear tint. */
export interface TerrainDrawLayer {
  readonly albedo: string;
  readonly normal: string;
  readonly mask: string;
  readonly tiling: number;
  readonly tint: readonly [number, number, number];
}

/** The patches to draw, as `PatchSelection` keeps them: `count` entries of node level, position and stitch mask. */
export interface TerrainDrawPatches {
  readonly count: number;
  readonly level: ArrayLike<number>;
  readonly ix: ArrayLike<number>;
  readonly iz: ArrayLike<number>;
  readonly stitch: ArrayLike<number>;
  /** Its lowest and highest sample, 0–1 of the height range. */
  readonly low: ArrayLike<number>;
  readonly high: ArrayLike<number>;
}

/** The patch geometry every terrain shares (`patchIndices.ts`): positions, and an index buffer per stitch mask. */
export interface TerrainPatchGeometry {
  readonly positions: Float32Array;
  indices(mask: number): Uint16Array;
}

/** An image file's RGBA texels at `size`², or null where images can't be decoded (no `createImageBitmap`). */
export type TerrainImageLoader = (reference: string, size: number) => Promise<Uint8Array | null>;

/** A view's place and projection, as the terrain's patch selection reads it. */
export interface TerrainCameraInfo {
  readonly eye: Float64Array;
  fovY: number;
  orthographic: boolean;
  orthoHalfHeight: number;
  heightPx: number;
}

const heldHeights = new WeakMap<TargetCamera, { allocated: number; height: number }>();

/** Fill `out` from a Babylon camera (the frame's main view). False without one. */
export function terrainCameraInfo(camera: TargetCamera | null, out: TerrainCameraInfo): boolean {
  if (!camera) return false;
  const p = camera.globalPosition;
  out.eye[0] = p.x;
  out.eye[1] = p.y;
  out.eye[2] = p.z;
  const engine = camera.getScene().getEngine();
  const viewport = camera.viewport;
  // ADR 0821 gap 35: the pixels the view draws this frame (the upscaler's and dynamic resolution's size), not the canvas's.
  // Held per view (reset when its allocated size changes): the patches switch without a morph, so a still picture mustn't flip them at each small step of dynamic resolution.
  const drawn = Math.max(1, drawnHeight(camera, engine.getRenderHeight() * (viewport?.height ?? 1)));
  const allocated = drawnViewport(camera)?.allocatedHeight ?? 0;
  let held = heldHeights.get(camera);
  if (!held || held.allocated !== allocated) heldHeights.set(camera, (held = { allocated, height: 0 }));
  out.heightPx = held.height = heldHeight(held.height, drawn);
  out.orthographic = camera.mode === 1; // Camera.ORTHOGRAPHIC_CAMERA
  out.fovY = camera.fov;
  out.orthoHalfHeight = out.orthographic ? Math.abs((camera.orthoTop ?? 1) - (camera.orthoBottom ?? -1)) / 2 : 0;
  return true;
}

const identity = Matrix.Identity();
const tmp = new Matrix();
/** The largest 16-bit height sample (the heights texture's decode, `terrainMaterial.ts`). */
const HEIGHT_MAX = 65535;
let fieldTerrains = 0;

/** @internal One terrain's Babylon objects. */
export class BabylonTerrainDrawing {
  private readonly state: TerrainShaderState = { size: [512, 512, 200, 33], info: [1, Math.cos(Math.PI / 4), 0, 0], layers: [], heights: null, splat0: null, splat1: null, albedo: null, normal: null };
  private readonly material: PBRMaterial;
  private depth: { material: PBRMaterial; wrapper: ShadowDepthWrapper } | null = null;
  private readonly meshes: (Mesh | null)[] = new Array(16).fill(null);
  private readonly buffers: (Float32Array | null)[] = new Array(16).fill(null);
  private readonly counts = new Int32Array(16);
  /** Per mesh (stitch mask): whether this `setPatches` gave it other patches than it had. */
  private readonly changed = new Uint8Array(16);
  /** Per mask: each instance's lowest and highest height (m), two an instance, as `buffers` holds its matrix. */
  private readonly ranges: (Float32Array | null)[] = new Array(16).fill(null);
  /** Counts up when the heights or the shape change (`HeightfieldCaster.version`). */
  private readonly surface = { version: 0 };
  private readonly matrix = Matrix.Identity();
  private heightTexture: RawTexture | null = null;
  private heightBytes: Uint8Array | null = null;
  private splatTextures: RawTexture[] = [];
  private blankSplat: RawTexture | null = null;
  private layerKey = "";
  private layerArrays: { albedo: RawTexture2DArray; normal: RawTexture2DArray } | null = null;
  private standIns: { albedo: RawTexture2DArray; normal: RawTexture2DArray } | null = null;
  private visible = true;
  private castShadows = false;
  private disposed = false;
  private bounds = { minY: 0, maxY: 1 };
  // ADR 0784 §2: the terrain in the scene's distance field (`setSceneFieldTerrain`), brought up to date by `setVisible`,
  // which the feature calls last each frame. Its heights are remade only when the heights or the shape change.
  private readonly fieldId = `terrain:${++fieldTerrains}`;
  private fieldSource: Uint16Array | null = null;
  private fieldResolution = 0;
  private fieldHeights: Float32Array | null = null;
  /** The heights the field has (null: to be remade from `fieldSource`). */
  private fieldMap: FieldHeightmap | null = null;
  private fieldMoved = true;
  private inField = false;
  private readonly fieldMatrix = new Float64Array(16);
  private fieldScaleX = 1;
  private fieldScaleZ = 1;
  // ADR 0784 §4: the terrain's one colour in GI's material rows, from its layers and splat weights (`gi/terrainAlbedo`).
  private giTints: (readonly [number, number, number])[] = [];
  private giTexels: (Uint8Array | null)[] = [];
  private giSplat: TerrainAlbedoSplat | null = null;
  private giAlbedo: [number, number, number] | null = null;
  /** ADR 0808: its baked lightmap, or null. */
  private lightmap: LightmapSlot | null = null;

  constructor(
    private readonly scene: Scene,
    private readonly name: string,
    private readonly geometry: TerrainPatchGeometry,
    private readonly loadImage: TerrainImageLoader,
  ) {
    const m = new PBRMaterial(`terrain:${name}`, scene);
    m.metallic = 0;
    m.roughness = 0.9;
    useSpecularAntiAliasing(m); // ADR 0724
    m.albedoColor = new Color3(1, 1, 1);
    m.doNotSerialize = true;
    new TerrainMaterialPlugin(m, this.state);
    this.material = m;
    const albedo = arrayTexture(scene, new Uint8Array([255, 255, 255, 128]), 1, 1, false);
    const normal = arrayTexture(scene, new Uint8Array([128, 128, 255, 255]), 1, 1, false);
    this.standIns = albedo && normal ? { albedo, normal } : null;
    this.state.albedo = this.standIns?.albedo ?? null;
    this.state.normal = this.standIns?.normal ?? null;
    this.blankSplat = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene, false);
  }

  /** The terrain's extent and height range in local metres. */
  setShape(sizeX: number, sizeZ: number, height: number, minY: number, maxY: number): void {
    const s = this.state.size, b = this.bounds;
    if (s[0] === sizeX && s[1] === sizeZ && s[2] === height && b.minY === minY && b.maxY === maxY) return;
    s[0] = sizeX;
    s[1] = sizeZ;
    s[2] = height;
    b.minY = minY;
    b.maxY = maxY;
    this.surface.version++;
    this.fieldMap = null;
    this.refreshBounds();
  }

  /** Upload the heights (resolution² 16-bit samples). Rows z0..z1 changed (all of them when absent). */
  setHeights(resolution: number, data: Uint16Array, z0 = 0, z1 = resolution - 1): void {
    const n = resolution;
    if (!this.heightBytes || this.heightBytes.length !== n * n * 2) {
      this.heightBytes = new Uint8Array(n * n * 2);
      z0 = 0;
      z1 = n - 1;
    }
    const b = this.heightBytes;
    for (let k = Math.max(0, z0) * n, end = (Math.min(n - 1, z1) + 1) * n; k < end; k++) {
      const h = data[k]!;
      b[k * 2] = h >> 8;
      b[k * 2 + 1] = h & 0xff;
    }
    if (this.heightTexture && this.heightTexture.getSize().width === n) this.heightTexture.update(b);
    else {
      this.heightTexture?.dispose();
      this.heightTexture = new RawTexture(b, n, n, Constants.TEXTUREFORMAT_RG, this.scene, false, false, Constants.TEXTURE_NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_UNSIGNED_BYTE);
      this.heightTexture.wrapU = this.heightTexture.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
    }
    this.state.size[3] = n;
    this.state.heights = this.heightTexture;
    this.surface.version++;
    this.fieldSource = data;
    this.fieldResolution = n;
    this.fieldMap = null;
  }

  /** Upload the splat maps (RGBA8, resolution² texels each). */
  setSplat(resolution: number, maps: readonly Uint8Array[]): void {
    for (let i = 0; i < Math.max(maps.length, this.splatTextures.length); i++) {
      const data = maps[i];
      const tex = this.splatTextures[i];
      if (!data) {
        tex?.dispose();
        continue;
      }
      if (tex && tex.getSize().width === resolution) tex.update(data);
      else {
        tex?.dispose();
        const t = RawTexture.CreateRGBATexture(data, resolution, resolution, this.scene, true, false, Constants.TEXTURE_TRILINEAR_SAMPLINGMODE);
        t.wrapU = t.wrapV = Constants.TEXTURE_CLAMP_ADDRESSMODE;
        this.splatTextures[i] = t;
      }
    }
    this.splatTextures.length = maps.length;
    this.state.splat0 = this.splatTextures[0] ?? this.blankSplat;
    this.state.splat1 = this.splatTextures[1] ?? this.blankSplat;
    this.giSplat = { resolution, maps };
    this.updateGiAlbedo();
  }

  /** The layers: tints and tilings now, their textures once their images have loaded. */
  setLayers(layers: readonly TerrainDrawLayer[], triplanarAngleDeg: number): void {
    const s = this.state;
    s.info[0] = Math.min(layers.length, TERRAIN_SHADER_LAYERS);
    s.info[1] = Math.cos((triplanarAngleDeg * Math.PI) / 180);
    s.layers.length = 0;
    for (const l of layers.slice(0, TERRAIN_SHADER_LAYERS)) s.layers.push([l.tint[0], l.tint[1], l.tint[2], l.tiling]);
    if (s.layers.length === 0) s.layers.push([0.5, 0.5, 0.5, 10]);
    const key = layers.map((l) => `${l.albedo}|${l.normal}|${l.mask}`).join(";");
    this.giTints = layers.slice(0, TERRAIN_SHADER_LAYERS).map((l) => l.tint);
    if (key !== this.layerKey) this.giTexels = [];
    this.updateGiAlbedo();
    if (key === this.layerKey) return;
    this.layerKey = key;
    void this.loadLayers(layers.slice(0, TERRAIN_SHADER_LAYERS), key);
  }

  private async loadLayers(layers: readonly TerrainDrawLayer[], key: string): Promise<void> {
    const size = LAYER_TEXTURE_SIZE, texels = size * size * 4;
    const anyAlbedo = layers.some((l) => l.albedo), anyNormal = layers.some((l) => l.normal);
    const load = (ref: string) => (ref ? this.loadImage(ref, size).catch(() => null) : Promise.resolve(null));
    const [albedos, masks, normals] = await Promise.all([Promise.all(layers.map((l) => load(l.albedo))), Promise.all(layers.map((l) => load(l.mask))), Promise.all(layers.map((l) => load(l.normal)))]);
    if (this.disposed || key !== this.layerKey) return;
    this.giTexels = albedos.map((a) => a ?? null);
    this.updateGiAlbedo();
    const haveAlbedo = anyAlbedo && albedos.some((a) => a);
    const haveNormal = anyNormal && normals.some((n) => n);
    this.layerArrays?.albedo.dispose();
    this.layerArrays?.normal.dispose();
    this.layerArrays = null;
    if (!haveAlbedo && !haveNormal) {
      this.state.albedo = this.standIns?.albedo ?? null;
      this.state.normal = this.standIns?.normal ?? null;
      this.state.info[2] = 0;
      this.state.info[3] = 0;
      return;
    }
    const depth = Math.max(1, layers.length);
    const albedo = new Uint8Array(texels * depth), normal = new Uint8Array(texels * depth);
    for (let i = 0; i < depth; i++) {
      const a = albedos[i], m = masks[i], n = normals[i], o = i * texels;
      for (let t = 0; t < size * size; t++) {
        const k = o + t * 4;
        // A layer without a colour texture is white (its tint shows); without a mask, half height everywhere.
        albedo[k] = a ? a[t * 4]! : 255;
        albedo[k + 1] = a ? a[t * 4 + 1]! : 255;
        albedo[k + 2] = a ? a[t * 4 + 2]! : 255;
        albedo[k + 3] = m ? m[t * 4]! : 128;
        normal[k] = n ? n[t * 4]! : 128;
        normal[k + 1] = n ? n[t * 4 + 1]! : 128;
        normal[k + 2] = n ? n[t * 4 + 2]! : 255;
        normal[k + 3] = 255;
      }
    }
    const albedoArray = arrayTexture(this.scene, albedo, size, depth, true), normalArray = arrayTexture(this.scene, normal, size, depth, true);
    if (!albedoArray || !normalArray) return;
    this.layerArrays = { albedo: albedoArray, normal: normalArray };
    this.state.albedo = albedoArray;
    this.state.normal = normalArray;
    this.state.info[2] = haveAlbedo ? 1 : 0;
    this.state.info[3] = haveNormal ? 1 : 0;
  }

  /** GI's colour for the terrain from its layers and splat weights, into the field when it changed. */
  private updateGiAlbedo(): void {
    const layers = this.giTints.map((tint, i) => ({ tint, texels: this.giTexels[i] ?? null }));
    const a = terrainAlbedo(layers, this.giSplat, [0.5, 0.5, 0.5]);
    const old = this.giAlbedo;
    if (old && Math.abs(old[0] - a[0]) < 1e-6 && Math.abs(old[1] - a[1]) < 1e-6 && Math.abs(old[2] - a[2]) < 1e-6) return;
    this.giAlbedo = a;
    if (this.inField) this.fieldMoved = true;
  }

  /** ADR 0808: the lightmap it draws with (its patches sample it at the heightmap UV), or none. */
  setLightmap(slot: LightmapSlot | null): void {
    if (slot === this.lightmap) return;
    this.lightmap = slot;
    for (const mesh of this.meshes) if (mesh) markTerrainLightmapSource(mesh, slot?.atlas ?? null, slot?.scaleOffset ?? null);
  }

  /** The terrain node's world matrix (column-major at `offset`). */
  setMatrix(m: ArrayLike<number> | null, offset = 0): void {
    if (m) Matrix.FromArrayToRef(m as unknown as number[], offset, tmp);
    else tmp.copyFrom(identity);
    if (tmp.equals(this.matrix)) return;
    this.matrix.copyFrom(tmp);
    this.fieldMoved = true;
    for (const mesh of this.meshes) mesh?.freezeWorldMatrix(this.matrix);
  }

  /**
   * Draw `patches` of a tree `depth` deep over `cells` cells a side: each patch's instance matrix scales the unit grid
   * to its span, puts it at its corner and carries its skirt depth (`skirt(level)` metres) in its y scale.
   */
  setPatches(patches: TerrainDrawPatches, cells: number, skirt: (level: number) => number): void {
    const counts = this.counts, changed = this.changed;
    changed.fill(0);
    counts.fill(0);
    for (let p = 0; p < patches.count; p++) counts[patches.stitch[p]! & 15]!++;
    for (let mask = 0; mask < 16; mask++) {
      const need = counts[mask]!;
      let mesh = this.meshes[mask]!;
      if (need > 0 && !mesh) mesh = this.makeMesh(mask);
      if (!mesh) continue;
      let buf = this.buffers[mask];
      if (need * 16 > (buf?.length ?? 0)) {
        buf = new Float32Array(Math.max(16, need * 2) * 16);
        this.buffers[mask] = buf;
        this.ranges[mask] = new Float32Array((buf.length / 16) * 2);
        setThinInstanceMatrices(mesh, buf);
        changed[mask] = 1;
      }
    }
    const cellX = this.state.size[0] / cells, cellZ = this.state.size[1] / cells, height = this.state.size[2];
    counts.fill(0);
    for (let p = 0; p < patches.count; p++) {
      const mask = patches.stitch[p]! & 15, level = patches.level[p]!;
      const span = cells >> level;
      const buf = this.buffers[mask]!, o = counts[mask]! * 16, range = this.ranges[mask]!;
      range[counts[mask]! * 2] = patches.low[p]! * height;
      range[counts[mask]! * 2 + 1] = patches.high[p]! * height;
      counts[mask]!++;
      // The only entries of a patch's matrix that aren't 0 (a new buffer is zeros, and these are the ones ever written).
      const sx = Math.fround(span * cellX), sy = Math.fround(Math.max(skirt(level), 1e-3)), sz = Math.fround(span * cellZ);
      const x = Math.fround(patches.ix[p]! * span * cellX), z = Math.fround(patches.iz[p]! * span * cellZ);
      if (buf[o] === sx && buf[o + 5] === sy && buf[o + 10] === sz && buf[o + 12] === x && buf[o + 14] === z && buf[o + 15] === 1) continue;
      buf[o] = sx;
      buf[o + 5] = sy;
      buf[o + 10] = sz;
      buf[o + 12] = x;
      buf[o + 14] = z;
      buf[o + 15] = 1;
      changed[mask] = 1;
    }
    for (let mask = 0; mask < 16; mask++) {
      const mesh = this.meshes[mask];
      if (!mesh) continue;
      const count = counts[mask]!;
      // A mesh whose patches are last call's is left as it is: an upload it doesn't need would also tell every draw of it
      // that its instances changed, and a draw that hears that each frame is never played back (ADR 0737; ADR 0821, gap 25).
      if (mesh.thinInstanceCount !== count) {
        mesh.thinInstanceCount = count;
        changed[mask] = 1;
      }
      if (changed[mask]) {
        if (count > 0) mesh.thinInstanceBufferUpdated("matrix");
        // Shadow maps that keep what they drew of it (ADR 0702), and the virtual maps' rows of it (ADR 0823), take its new patches.
        markThinInstancesChanged(mesh);
      }
      mesh.setEnabled(this.visible && count > 0);
    }
  }

  private makeMesh(mask: number): Mesh {
    const mesh = new Mesh(`terrain:${this.name}:${mask}`, this.scene);
    const positions = this.geometry.positions;
    const normals = new Float32Array(positions.length);
    for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
    mesh.setVerticesData(VertexBuffer.PositionKind, positions, false, 3);
    mesh.setVerticesData(VertexBuffer.NormalKind, normals, false, 3);
    mesh.setIndices(this.geometry.indices(mask));
    mesh.material = this.material;
    mesh.isPickable = false;
    mesh.receiveShadows = true;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.doNotSerialize = true;
    mesh.freezeWorldMatrix(this.matrix);
    markTerrainLightmapSource(mesh, this.lightmap?.atlas ?? null, this.lightmap?.scaleOffset ?? null);
    // ADR 0823: how its vertices are lifted, for a shadow path that draws casters with its own vertex stage.
    const state = this.state, ranges = this.ranges, surface = this.surface;
    markHeightfieldCaster(mesh, {
      get heights() {
        return state.heights;
      },
      size: state.size,
      get version() {
        return surface.version;
      },
      range(instance, out) {
        const r = ranges[mask]!;
        out[0] = r[instance * 2]!;
        out[1] = r[instance * 2 + 1]!;
      },
    });
    this.meshes[mask] = mesh;
    this.refreshBounds();
    return mesh;
  }

  /** Each mesh's bounds: the terrain's box in its local space (thin instances spread the unit grid over it). */
  private refreshBounds(): void {
    const s = this.state.size;
    const min = new Vector3(0, this.bounds.minY - 1, 0), max = new Vector3(s[0], this.bounds.maxY + 1, s[1]);
    for (const mesh of this.meshes) {
      if (!mesh) continue;
      mesh.setBoundingInfo(new BoundingInfo(min, max));
      mesh.doNotSyncBoundingInfo = true;
    }
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    for (let mask = 0; mask < 16; mask++) this.meshes[mask]?.setEnabled(visible && (this.meshes[mask]!.thinInstanceCount ?? 0) > 0);
    this.syncField(visible);
  }

  /**
   * The terrain in the scene's distance field while it is shown and has heights (ADR 0784 §2): a heightmap row over its
   * samples. The field takes one sample spacing, so it gets the smaller of the two axes' and the matrix stretches the
   * other (a local distance then underestimates the world's, which keeps sphere tracing safe; equal for square cells).
   */
  private syncField(visible: boolean): void {
    if (!visible || !this.fieldSource || this.fieldResolution < 2) {
      if (this.inField) setSceneFieldTerrain(this.scene, this.fieldId, null, null);
      this.inField = false;
      return;
    }
    if (this.inField && this.fieldMap && !this.fieldMoved) return;
    if (!this.fieldMap) {
      const n = this.fieldResolution, src = this.fieldSource, s = this.state.size, scale = s[2]! / HEIGHT_MAX;
      let heights = this.fieldHeights;
      if (!heights || heights.length !== n * n) heights = this.fieldHeights = new Float32Array(n * n);
      for (let k = 0; k < n * n; k++) heights[k] = src[k]! * scale;
      const cellX = s[0]! / (n - 1), cellZ = s[1]! / (n - 1), cell = Math.min(cellX, cellZ);
      this.fieldScaleX = cellX / cell;
      this.fieldScaleZ = cellZ / cell;
      // A new object: the field copies the heights, and a new map is how the feed tells new heights from a move.
      this.fieldMap = { heights, columns: n, rows: n, cell };
    }
    const m = this.matrix.m, f = this.fieldMatrix;
    for (let i = 0; i < 16; i++) f[i] = m[i]!;
    for (let i = 0; i < 3; i++) {
      f[i] = f[i]! * this.fieldScaleX;
      f[8 + i] = f[8 + i]! * this.fieldScaleZ;
    }
    setSceneFieldTerrain(this.scene, this.fieldId, f, this.fieldMap, 0, this.giAlbedo);
    this.inField = true;
    this.fieldMoved = false;
  }

  /** Cast shadows (a shadow-depth wrapper drawing the lifted surface) or not. */
  setCastShadows(on: boolean): void {
    if (on === this.castShadows) return;
    this.castShadows = on;
    if (on && !this.depth) {
      const depth = new PBRMaterial(`terrain:${this.name}:shadow`, this.scene);
      depth.doNotSerialize = true;
      depth.unlit = true;
      depth.disableLighting = true;
      new TerrainMaterialPlugin(depth, this.state, true);
      const wrapper = new ShadowDepthWrapper(depth, this.scene, { standalone: true, remappedVariables: shadowRemappedVariables(this.scene) });
      shareShadowEffects(wrapper);
      this.material.shadowDepthWrapper = wrapper;
      this.depth = { material: depth, wrapper };
    }
  }

  /** Its meshes that cast shadows now. */
  casters(out: Sink<AbstractMesh>): void {
    if (!this.castShadows || !this.visible) return;
    for (const mesh of this.meshes) if (mesh && mesh.isEnabled()) out.push(mesh);
  }

  /** Whether its heights are uploaded, so what it draws is the terrain. */
  loaded(): boolean {
    return this.state.heights !== null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.syncField(false);
    for (const mesh of this.meshes) mesh?.dispose(false, false);
    this.meshes.fill(null);
    this.material.shadowDepthWrapper = null;
    this.depth?.wrapper.dispose();
    this.depth?.material.dispose(true, false);
    this.material.dispose(true, false);
    this.heightTexture?.dispose();
    for (const t of this.splatTextures) t.dispose();
    this.blankSplat?.dispose();
    this.layerArrays?.albedo.dispose();
    this.layerArrays?.normal.dispose();
    this.standIns?.albedo.dispose();
    this.standIns?.normal.dispose();
  }
}

/**
 * A texture array of `depth` square RGBA layers, `size` a side, repeating; null on an engine without texture arrays
 * (the NullEngine), where the terrain then isn't ready and doesn't draw.
 */
function arrayTexture(scene: Scene, data: Uint8Array, size: number, depth: number, mips: boolean): RawTexture2DArray | null {
  const before = scene.textures.length;
  try {
    const t = new RawTexture2DArray(data, size, size, depth, Constants.TEXTUREFORMAT_RGBA, scene, mips, false, mips ? Constants.TEXTURE_TRILINEAR_SAMPLINGMODE : Constants.TEXTURE_NEAREST_SAMPLINGMODE);
    t.wrapU = t.wrapV = Constants.TEXTURE_WRAP_ADDRESSMODE;
    if (mips) t.anisotropicFilteringLevel = 4;
    return t;
  } catch {
    // The texture joined the scene before its engine refused it.
    for (const t of scene.textures.slice(before)) t.dispose();
    return null;
  }
}

/**
 * The default image loader: fetch a file's bytes, decode it with `createImageBitmap` resized to `size`², and read its
 * texels back through a 2D canvas. Null where the platform has no `createImageBitmap` (headless tests, the server).
 */
export function canvasImageLoader(bytesOf: (reference: string) => Promise<Uint8Array>): TerrainImageLoader {
  return async (reference, size) => {
    if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") return null;
    const bytes = await bytesOf(reference);
    const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]), { resizeWidth: size, resizeHeight: size, resizeQuality: "high" });
    const canvas = new OffscreenCanvas(size, size);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    return new Uint8Array(ctx.getImageData(0, 0, size, size).data.buffer);
  };
}
