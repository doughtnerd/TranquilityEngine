/**
 * What a PBR draw depends on besides its view (ADR 0735, 0737), as version numbers: a material's values and textures, a
 * mesh's, and the scene's. Each is read once a frame however many passes draw it (the scene's once a pass: a geometry pass
 * draws without its environment), and its version grows when anything in it changed. So a draw is known to be last frame's
 * by comparing a few numbers. A material's version is told apart into its shape and the values a bind only writes to
 * uniforms, so a draw whose material's values alone changed can keep its commands; a geometry's buffers are read once a
 * frame for all the meshes that share it.
 *
 * Reads Babylon's private fields, as `PBRBaseMaterial.bindForSubMesh` does: re-check on each Babylon upgrade. Not public
 * API (ADR 0010).
 */
import { MaterialHelperGeometryRendering } from "@babylonjs/core/Materials/materialHelper.geometryrendering.js";
import type { PBRBaseMaterial } from "@babylonjs/core/Materials/PBR/pbrBaseMaterial.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import type { Color3 } from "@babylonjs/core/Maths/math.color.js";
import type { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import type { MycoMaterialPlugin } from "./mycoMaterialPlugin";

/** Babylon's own plugins, whose values a stamp covers or are the view's. The engine's say so with `keptValues`. */
const BABYLON_PLUGINS = new Set(["PBRBRDF", "PBRClearCoat", "PBRIridescence", "PBRAnisotropic", "Sheen", "PBRSubSurface", "DetailMap", "TAAJitter"]);

interface Textures {
  _albedoTexture: BaseTexture | null;
  _baseWeightTexture: BaseTexture | null;
  _baseDiffuseRoughnessTexture: BaseTexture | null;
  _ambientTexture: BaseTexture | null;
  _opacityTexture: BaseTexture | null;
  _emissiveTexture: BaseTexture | null;
  _lightmapTexture: BaseTexture | null;
  _metallicTexture: BaseTexture | null;
  _reflectivityTexture: BaseTexture | null;
  _metallicReflectanceTexture: BaseTexture | null;
  _reflectanceTexture: BaseTexture | null;
  _microSurfaceTexture: BaseTexture | null;
  _bumpTexture: BaseTexture | null;
  _reflectionTexture: BaseTexture | null;
  _environmentBRDFTexture: BaseTexture | null;
}
interface MaterialFields extends Textures {
  _metallic: number | null;
  _roughness: number | null;
  _baseWeight: number;
  _baseDiffuseRoughness: number | null;
  _directIntensity: number;
  _emissiveIntensity: number;
  _environmentIntensity: number;
  _specularIntensity: number;
  _ambientTextureStrength: number;
  _ambientTextureImpactOnAnalyticalLights: number;
  _parallaxScaleBias: number;
  _microSurface: number;
  _metallicF0Factor: number;
  _invertNormalMapX: boolean;
  _invertNormalMapY: boolean;
  _disableBumpMap: boolean;
  _disableLighting: boolean;
  _twoSidedLighting: boolean;
  _albedoColor: Color3;
  _emissiveColor: Color3;
  _ambientColor: Color3;
  _reflectivityColor: Color3;
  _reflectionColor: Color3;
  _metallicReflectanceColor: Color3;
  _onBindObservable?: unknown;
  _vertexPullingMetadata?: unknown;
}
/** The fields of Babylon's optional layers that a bind reads. */
interface Layer {
  _texture: BaseTexture | null;
  _textureRoughness: BaseTexture | null;
  _bumpTexture: BaseTexture | null;
  _tintTexture: BaseTexture | null;
  _thicknessTexture: BaseTexture | null;
  _isTintEnabled: boolean;
  _roughness: number | null;
}

interface SubSurface extends Layer {
  _invertRefractionY: boolean;
  _refractionIntensityTexture: BaseTexture | null;
  _translucencyIntensityTexture: BaseTexture | null;
  _translucencyColorTexture: BaseTexture | null;
  _getRefractionTexture(scene: Scene): BaseTexture | null;
}
interface Geometry {
  _vertexBuffers: Record<string, { effectiveBuffer?: { underlyingResource: unknown } | null } | null | undefined>;
  getIndexBuffer(): { underlyingResource: unknown } | null;
}

/** Whether light passes through `material`. */
const beneath = (material: PBRBaseMaterial): boolean => material.subSurface.isRefractionEnabled || material.subSurface.isTranslucencyEnabled;

export type Plugin = Pick<MycoMaterialPlugin, "name" | "keptValues" | "bindKept" | "owns" | "keptDraw">;
/** The plugins a material draws with. */
export const activePlugins = (material: PBRBaseMaterial): readonly Plugin[] | undefined => (material.pluginManager as unknown as { _activePlugins: Plugin[] } | undefined)?._activePlugins;

// --- stamps ---------------------------------------------------------------------------------------------------------

/** Something's values when last read, and how many times they were found changed. */
interface Stamp {
  values: unknown[];
  count: number;
  version: number;
  /** When it was last read. */
  frame: number;
  turn: number;
  /** Whether a bind reads only what stamps and the view cover, and changes no engine state. */
  plain: boolean;
  /**
   * A geometry's: its vertex buffers' object and kinds when last listed, so a frame reads them by index rather than by
   * `for…in` (CPU pass 5). A mesh's: the geometry it was last read with and that geometry's stamp.
   */
  owner: object | null;
  kinds: string[];
  geometry: Stamp | null;
}
const stamp = (): Stamp => ({ values: [], count: 0, version: 0, frame: -1, turn: -1, plain: true, owner: null, kinds: [], geometry: null });

/** The values of the stamp being taken. */
let values: unknown[] = [];
let at = 0;
let same = true;
const put = (v: unknown): void => {
  if (values[at] !== v) {
    values[at] = v;
    same = false;
  }
  at++;
};
/** Start reading `s`; false when it was read already at this `frame` and `turn`. */
function begin(s: Stamp, frame: number, turn: number): boolean {
  if (s.frame === frame && s.turn === turn) return false;
  s.frame = frame;
  s.turn = turn;
  values = s.values;
  at = 0;
  same = true;
  return true;
}
function end(s: Stamp, plain: boolean): void {
  if (!same || s.count !== at || s.plain !== plain) s.version++;
  s.count = at;
  s.plain = plain;
}

const color = (c: Color3): void => {
  put(c.r);
  put(c.g);
  put(c.b);
};
const vector = (v: Vector3 | null | undefined): void => {
  put(v?.x);
  put(v?.y);
  put(v?.z);
};
const texture = (t: BaseTexture | null): void => {
  put(t);
  if (!t) return;
  put(t._texture);
  put(t.isReady());
  put(t.level);
  put(t.coordinatesIndex);
  put(t.getTextureMatrix().updateFlag);
  put(t.wrapU);
  put(t.wrapV);
  put(t.anisotropicFilteringLevel);
  put(t._texture?.samplingMode);
};
const reflection = (r: BaseTexture | null): void => {
  texture(r);
  if (!r) return;
  const box = r as unknown as { boundingBoxPosition?: Vector3; boundingBoxSize?: Vector3 };
  put(r.getReflectionTextureMatrix().updateFlag);
  put(r.lodGenerationScale);
  put(r.lodGenerationOffset);
  vector(box.boundingBoxPosition);
  vector(box.boundingBoxSize);
  const p = r.sphericalPolynomial;
  if (!p) return;
  // One by one: an array literal here was made each read.
  vector(p.x);
  vector(p.y);
  vector(p.z);
  vector(p.xx);
  vector(p.yy);
  vector(p.zz);
  vector(p.xy);
  vector(p.yz);
  vector(p.zx);
};

// --- materials ------------------------------------------------------------------------------------------------------

function plainMaterial(material: PBRBaseMaterial): boolean {
  const m = material as unknown as MaterialFields;
  if (m._onBindObservable || m._vertexPullingMetadata || material.disableColorWrite || material.realTimeFiltering) return false;
  if (material.detailMap.isEnabled) return false;
  if (material.subSurface.isScatteringEnabled) return false;
  const plugins = activePlugins(material);
  if (plugins) for (let i = 0; i < plugins.length; i++) if (!plugins[i]!.keptValues && !BABYLON_PLUGINS.has(plugins[i]!.name)) return false;
  return true;
}

/**
 * The material's values that a bind only writes to its uniforms: a change of these alone leaves the draw's commands as
 * they were (whether a value is set at all, which can change its shader, is the material's shape).
 */
function materialValues(material: PBRBaseMaterial): void {
  const m = material as unknown as MaterialFields;
  put(m._metallic);
  put(m._roughness);
  put(m._baseWeight);
  put(m._baseDiffuseRoughness);
  put(m._directIntensity);
  put(m._emissiveIntensity);
  put(m._environmentIntensity);
  put(m._specularIntensity);
  put(m._ambientTextureStrength);
  put(m._ambientTextureImpactOnAnalyticalLights);
  put(m._parallaxScaleBias);
  put(m._microSurface);
  put(m._metallicF0Factor);
  put(material.pointSize);
  put(material.debugFactor);
  put(material.subSurface._indexOfRefraction);
  for (const v of material.textureRepetitionHexTilingParams) put(v);
  color(m._albedoColor);
  color(m._emissiveColor);
  color(m._ambientColor);
  color(m._reflectivityColor);
  color(m._reflectionColor);
  color(m._metallicReflectanceColor);
}

/** Everything else of the material a draw depends on: its textures, layers, switches and pipeline state. */
function materialShape(material: PBRBaseMaterial): void {
  const m = material as unknown as MaterialFields;
  put(material.alpha); // blending, and the queue it draws in
  put(m._metallic === null);
  put(m._roughness === null);
  put(m._baseDiffuseRoughness === null);
  put(m._invertNormalMapX);
  put(m._invertNormalMapY);
  put(m._disableBumpMap);
  put(m._disableLighting);
  put(material.debugLimit);
  texture(m._albedoTexture);
  texture(m._baseWeightTexture);
  texture(m._baseDiffuseRoughnessTexture);
  texture(m._ambientTexture);
  texture(m._opacityTexture);
  texture(m._emissiveTexture);
  texture(m._lightmapTexture);
  texture(m._metallicTexture);
  texture(m._reflectivityTexture);
  texture(m._metallicReflectanceTexture);
  texture(m._reflectanceTexture);
  texture(m._microSurfaceTexture);
  texture(m._bumpTexture);
  texture(m._environmentBRDFTexture);
  reflection(m._reflectionTexture);
  const { clearCoat, sheen, iridescence, anisotropy } = material;
  if (clearCoat.isEnabled) {
    const l = clearCoat as unknown as Layer;
    put(clearCoat.intensity);
    put(clearCoat.roughness);
    put(clearCoat.indexOfRefraction);
    put(l._isTintEnabled);
    color(clearCoat.tintColor);
    put(clearCoat.tintThickness);
    put(clearCoat.tintColorAtDistance);
    texture(l._texture);
    texture(l._textureRoughness);
    texture(l._bumpTexture);
    texture(l._tintTexture);
  }
  if (sheen.isEnabled) {
    const l = sheen as unknown as Layer;
    put(sheen.intensity);
    color(sheen.color);
    put(l._roughness);
    texture(l._texture);
    texture(l._textureRoughness);
  }
  if (iridescence.isEnabled) {
    const l = iridescence as unknown as Layer;
    put(iridescence.intensity);
    put(iridescence.indexOfRefraction);
    put(iridescence.minimumThickness);
    put(iridescence.maximumThickness);
    texture(l._texture);
    texture(l._thicknessTexture);
  }
  if (anisotropy.isEnabled) {
    put(anisotropy.intensity);
    put(anisotropy.direction.x);
    put(anisotropy.direction.y);
    texture((anisotropy as unknown as Layer)._texture);
  }
  if (beneath(material)) {
    const s = material.subSurface;
    const l = s as unknown as SubSurface;
    put(s.refractionIntensity);
    put(s.translucencyIntensity);
    put(s.volumeIndexOfRefraction);
    put(l._invertRefractionY);
    put(s.minimumThickness);
    put(s.maximumThickness);
    put(s.tintColorAtDistance);
    put(s.dispersion);
    color(s.tintColor);
    color(s.translucencyColor ?? s.tintColor);
    color(s.diffusionDistance);
    texture(l._thicknessTexture);
    texture(l._refractionIntensityTexture);
    texture(l._translucencyIntensityTexture);
    texture(l._translucencyColorTexture);
    reflection(l._getRefractionTexture(material.getScene()));
  }
  // The pipeline state it draws with, and the clip planes Babylon checks without a dirty mark.
  put(material.backFaceCulling);
  put(material.cullBackFaces);
  put(material.separateCullingPass);
  put(material.sideOrientation);
  put(m._twoSidedLighting);
  put(material.fillMode);
  put(material.zOffset);
  put(material.zOffsetUnits);
  for (const mode of material.alphaModes) put(mode);
  put(material.disableDepthWrite);
  put(material.depthFunction);
  put(material.forceDepthWrite);
  put(material.stencil.enabled);
  put(material.clipPlane);
  put(material.clipPlane2);
  put(material.clipPlane3);
  put(material.clipPlane4);
  put(material.clipPlane5);
  put(material.clipPlane6);
}

// --- meshes ---------------------------------------------------------------------------------------------------------

/**
 * What every draw of a geometry reads of it: read once a frame however many meshes and submeshes share it. Its buffers
 * are read by the kinds listed when its buffer object was new: a kind removed or replaced reads as a changed buffer, and
 * one added (Babylon's `setVerticesBuffer`) marks its meshes' defines dirty, which no replay or kept bind passes.
 */
function geometryValues(geometry: Geometry, g: Stamp): void {
  put(geometry.getIndexBuffer()?.underlyingResource);
  const buffers = geometry._vertexBuffers;
  const kinds = g.kinds;
  if (g.owner !== buffers) {
    g.owner = buffers;
    kinds.length = 0;
    for (const kind in buffers) kinds.push(kind);
  }
  for (let i = 0; i < kinds.length; i++) {
    const buffer = buffers[kinds[i]!];
    put(buffer); // it stands for its offset, stride and format, which never change
    put(buffer?.effectiveBuffer?.underlyingResource);
  }
}

function meshValues(subMesh: SubMesh, mesh: Mesh, material: PBRBaseMaterial, geometry: Stamp | null): void {
  put(mesh.visibility);
  put(mesh.geometry);
  put(geometry?.version);
  put(subMesh.indexStart);
  put(subMesh.indexCount);
  put(subMesh.verticesStart);
  put(subMesh.verticesCount);
  if (beneath(material)) put(mesh.getWorldMatrix().updateFlag); // its scale thickens it
  const plugins = activePlugins(material);
  if (plugins) for (let i = 0; i < plugins.length; i++) plugins[i]!.keptValues?.(put, subMesh);
}

// --- scenes ---------------------------------------------------------------------------------------------------------

function sceneValues(scene: Scene): void {
  color(scene.ambientColor);
  put(scene.environmentIntensity);
  put(scene.iblIntensity);
  put(scene.texturesEnabled);
  put(scene.lightsEnabled);
  put(scene._mirroredCameraPosition);
  reflection(scene.environmentTexture);
}

function plainScene(scene: Scene, pass: number): boolean {
  if (scene.useOrderIndependentTransparency || scene.prePassRenderer?.enabled) return false;
  return !(MaterialHelperGeometryRendering as unknown as { _Configurations: Record<number, { reverseCulling: boolean } | undefined> })._Configurations[pass]?.reverseCulling;
}

// --- a draw's -------------------------------------------------------------------------------------------------------

/** The versions of what a draw depends on. */
export interface DrawStamp {
  /** Its material's, as a whole. */
  material: number;
  /** Its material's apart from the values a bind only writes to uniforms (`materialValues`). */
  shape: number;
  mesh: number;
  scene: number;
  /** Which matrix places the mesh (`updateFlag`). A draw whose place alone changed is moved, not bound again. */
  world: number;
}

/** A material's stamps: the values its binds write to uniforms, and the rest. */
interface MaterialStamps {
  values: Stamp;
  shape: Stamp;
}

const materials = new WeakMap<PBRBaseMaterial, MaterialStamps>();
const meshes = new WeakMap<SubMesh, Stamp>();
const geometries = new WeakMap<object, Stamp>();
const scenes = new WeakMap<Scene, Map<number, Stamp>>();

/**
 * The stamps one draw reads, looked up once: a draw that keeps them (`stampsOf`) is stamped again (`restamp`) without
 * looking anything up.
 */
export interface DrawStamps {
  readonly material: PBRBaseMaterial;
  readonly subMesh: SubMesh;
  readonly scene: Scene;
  /** The render pass its scene stamp is of. */
  pass: number;
  materialStamps: MaterialStamps;
  meshStamp: Stamp;
  sceneStamp: Stamp;
}

function materialStampsOf(material: PBRBaseMaterial): MaterialStamps {
  let m = materials.get(material);
  if (!m) materials.set(material, (m = { values: stamp(), shape: stamp() }));
  return m;
}
function meshStampOf(subMesh: SubMesh): Stamp {
  let d = meshes.get(subMesh);
  if (!d) meshes.set(subMesh, (d = stamp()));
  return d;
}
function sceneStampOf(scene: Scene, pass: number): Stamp {
  let passes = scenes.get(scene);
  if (!passes) scenes.set(scene, (passes = new Map()));
  let s = passes.get(pass);
  if (!s) passes.set(pass, (s = stamp()));
  return s;
}

/** The stamps a draw of `subMesh` with `material` reads in the current pass, for `restamp`. */
export function stampsOf(material: PBRBaseMaterial, subMesh: SubMesh, engine: { currentRenderPassId: number }): DrawStamps {
  const scene = material.getScene();
  const pass = engine.currentRenderPassId;
  return { material, subMesh, scene, pass, materialStamps: materialStampsOf(material), meshStamp: meshStampOf(subMesh), sceneStamp: sceneStampOf(scene, pass) };
}

/** The stamp of a geometry. */
function geometryStampOf(geometry: Geometry | null): Stamp | null {
  if (!geometry) return null;
  let g = geometries.get(geometry);
  if (!g) geometries.set(geometry, (g = stamp()));
  return g;
}

/** Reads the draw's stamps, each at most once a frame (the scene's once a pass), into `out`. */
function read(out: DrawStamp, ms: MaterialStamps, d: Stamp, s: Stamp, material: PBRBaseMaterial, mesh: Mesh, subMesh: SubMesh, scene: Scene, frame: number, pass: number): boolean {
  const turn = scene.getFrameId();
  const { values: v, shape } = ms;
  if (begin(v, frame, turn)) {
    materialValues(material);
    end(v, true);
  }
  if (begin(shape, frame, turn)) {
    materialShape(material);
    end(shape, plainMaterial(material));
  }
  if (!shape.plain) return false;
  if (begin(s, frame, scene.getRenderId())) {
    sceneValues(scene);
    end(s, plainScene(scene, pass));
  }
  if (!s.plain) return false;
  if (d.frame !== frame || d.turn !== turn) {
    // The geometry's first (a stamp is read whole before the next begins), its stamp kept on the mesh's while the mesh keeps it.
    const geometry = mesh.geometry as unknown as Geometry | null;
    if (d.owner !== geometry) {
      d.owner = geometry;
      d.geometry = geometryStampOf(geometry);
    }
    const g = d.geometry;
    if (g && begin(g, frame, turn)) {
      geometryValues(geometry!, g);
      end(g, true);
    }
    begin(d, frame, turn);
    meshValues(subMesh, mesh, material, g);
    end(d, true);
  }
  out.material = v.version + shape.version; // each only grows, so the sum changes when either does
  out.shape = shape.version;
  out.mesh = d.version;
  out.scene = s.version;
  out.world = mesh.getWorldMatrix().updateFlag;
  return true;
}

const deformed = (mesh: Mesh): boolean => !!(mesh.skeleton || mesh.morphTargetManager || mesh.bakedVertexAnimationManager);

/**
 * Read what drawing `subMesh` with `material` in the current pass depends on into `out`; false when a bind of it reads or
 * changes something stamps don't cover (a skeleton, refraction, a plugin that doesn't state its values…).
 */
export function stampDraw(out: DrawStamp, material: PBRBaseMaterial, mesh: Mesh, subMesh: SubMesh, engine: { frameId: number; currentRenderPassId: number }): boolean {
  if (deformed(mesh)) return false;
  const scene = material.getScene();
  const pass = engine.currentRenderPassId;
  return read(out, materialStampsOf(material), meshStampOf(subMesh), sceneStampOf(scene, pass), material, mesh, subMesh, scene, engine.frameId, pass);
}

/** `stampDraw` for the draw `stamps` are of (`stampsOf`), drawn by `mesh` in the current pass. */
export function restamp(out: DrawStamp, stamps: DrawStamps, mesh: Mesh, engine: { frameId: number; currentRenderPassId: number }): boolean {
  if (deformed(mesh)) return false;
  const pass = engine.currentRenderPassId;
  if (stamps.pass !== pass) {
    stamps.pass = pass;
    stamps.sceneStamp = sceneStampOf(stamps.scene, pass);
  }
  return read(out, stamps.materialStamps, stamps.meshStamp, stamps.sceneStamp, stamps.material, mesh, stamps.subMesh, stamps.scene, engine.frameId, pass);
}
