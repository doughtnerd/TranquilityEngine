/**
 * One terrain's details on the Babylon backend (ADR 0761 §3, §4): for each detail kind, each 64 m chunk's instances as
 * thin instances of the kind's mesh (one Babylon mesh per chunk and model mesh), so Babylon culls chunks to each view's
 * frustum and a view has a few dozen draws. Renderer-neutral code (the Terrain plugin's `DetailField`) chooses the
 * cells and hands plain arrays in; this module only turns them into Babylon objects and names no plugin type.
 *
 * - **Meshes.** `builtin:grass` is the generated clump (a `Geometry` of its own in each chunk), drawn two-sided with a
 *   PBR material lit by its vertex colours unless the kind names a material asset. Any other mesh reference resolves as
 *   a MeshRenderer's does (`meshesIfLoaded`: a model's LOD0 meshes, or a built-in mesh) with the materials a
 *   MeshRenderer of it would draw (`slotMaterials`: the kind's material, else the model's import settings, else its own);
 *   chunks wait while the model loads. Each chunk mesh shares the model mesh's vertex buffers (`meshOf`).
 * - **Materials.** Model materials are shared by every renderer, so each kind draws a copy of its own (`cloneMaterial`,
 *   which keeps the engine's plugins: parallax, cutouts…) with the `MycoWind` plugin (`detailMaterial.ts`): fade,
 *   thinning, wind and tint. A shader graph's material copies with its graph (the graph plugin's twin), so it fades and
 *   sways too; a material that can't be copied draws as it is (warned once).
 * - **Edits.** A copy follows what it was made from, as a MeshRenderer's material does: each frame the kind asks again
 *   what it would draw (the material asset, the model's meshes and their slot materials, which the library rebuilds when
 *   their files change) and which textures that has (they arrive after a material is made: a parallax map, a normal map);
 *   when any differs, the kind starts again: new copies and chunk meshes, the same instances.
 * - **Instances.** Each chunk mesh takes the chunk's matrix and `mycoDetail` buffers (the same arrays the field
 *   rewrites, re-uploaded only when it hands them in again); its bounds are the chunk's box grown by the mesh, frozen.
 *   Plants don't move: their previous matrices are their matrices, so motion vectors get the camera's motion and the
 *   sway (`detailMaterial.ts`), which keeps last frame's camera, time and wind (`setFrame`).
 * - **Shadows.** Kinds that cast draw into shadow maps through a `ShadowDepthWrapper` over their own material, so the
 *   shadow sways and fades with the mesh. They always receive shadows.
 * - **Warm-up** (ADR 0080, 0616). A kind's pipelines compile before its first chunk is seen, as Unreal precaches a
 *   component's PSOs when it's created: `setKinds` hands the renderer's warm-up one item per kind (`DetailMeshSources.warm`),
 *   which draws one hidden instance of each of its meshes with the material its chunks draw with, in every pass they are
 *   in (the main and geometry passes, and the shadow maps when it casts). A load or activation waiting for readiness
 *   waits for them; the tier's re-warm draws them again.
 */
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShadowDepthWrapper } from "@babylonjs/core/Materials/shadowDepthWrapper.js";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Sink } from "../refill";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData.js";
import "@babylonjs/core/Meshes/thinInstanceMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { ModelMesh } from "../../../scene/models";
import { useSpecularAntiAliasing } from "../enginePbr";
import { shadowRemappedVariables, shareShadowEffects } from "../graphMaterial";
import { cloneMaterial } from "../materialClone";
import { meshOf, modelSubMeshes } from "../modelVertices";
import { setThinInstanceMatrices } from "../thinInstanceMatrices";
import { WARM_PREFIX, type WarmCustom, type WarmParts } from "../warmUp";
import { DETAIL_ATTRIBUTE, FAR_DENSITY, MycoWindPlugin, type DetailFrameState, type DetailShaderState } from "./detailMaterial";
import type { DrawableId } from "../../feature/ids";
import { drawableOf } from "../drawableIds";

/** The reference of the generated grass clump. */
export const BUILTIN_GRASS_MESH = "builtin:grass";

/** One detail kind as the drawing takes it (the Terrain plugin's `TerrainDetailKind`). */
export interface DetailDrawKind {
  readonly mesh: string;
  readonly material: string;
  readonly distance: number;
  readonly density: number;
  readonly healthy: readonly [number, number, number];
  readonly dry: readonly [number, number, number];
  readonly castShadows: boolean;
  readonly wind: number;
  readonly maxScale: number;
}

/** A chunk's box in the terrain's local space. */
export interface DetailDrawBox {
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
  readonly minY: number;
  readonly maxY: number;
}

/** What the camera and the wind are this frame, in world space (every terrain's details get the same). */
export interface DetailDrawFrame {
  readonly eyeX: number;
  readonly eyeY: number;
  readonly eyeZ: number;
  readonly windX: number;
  readonly windZ: number;
  readonly windStrength: number;
  readonly windTurbulence: number;
  readonly windPulse: number;
  readonly time: number;
  /**
   * The render origin's x and z (ADR 0786 §3.2; 0 at the world origin): the eye and the instances are render space, the
   * gusts and the pulse are read at render + origin so they don't jump on a rebase.
   */
  readonly originX?: number;
  readonly originZ?: number;
}

/** The generated grass clump's geometry. */
export interface DetailGrassGeometry {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly colors: Float32Array;
  readonly indices: Uint32Array;
  readonly height: number;
}

/** Where detail meshes and their materials come from: the renderer's model loading, material library and warm-up. */
export interface DetailMeshSources {
  /** The clump `builtin:grass` draws. */
  readonly grass: DetailGrassGeometry;
  /** A mesh reference's meshes when ready (a model's LOD0 meshes, a built-in mesh); null while it loads, empty when it can't. */
  meshes(ref: string): readonly ModelMesh[] | null;
  /** A material asset's Babylon material, or null. */
  material(path: string): Material | null;
  /**
   * What each of a model's meshes draws, as a MeshRenderer of `mesh` with `material` would: a multi-material's submeshes
   * set on `mesh` when given (without one, the caller sets them).
   */
  slotMaterials(req: { mesh: string; material: string }, sources: readonly ModelMesh[]): (src: ModelMesh, mesh?: Mesh) => Material;
  /** Warm these items up (ADR 0080): drawn once, hidden, unless warmed already. */
  warm(items: readonly WarmCustom[]): void;
  warnOnce(key: string, message: string): void;
}

/** One mesh a kind draws per chunk: its geometry and material. */
interface Template {
  /** The built-in grass clump (the drawing's shared geometry), or else the model mesh `src`. */
  readonly grass: boolean;
  readonly src: ModelMesh | null;
  material: Material | null;
  /** What `material` was copied from (null: the built-in grass look), and the textures that had then. */
  source: Material | null;
  textures: readonly BaseTexture[];
  /** The material's copies this kind made (freed with it). */
  readonly owned: (() => void)[];
  /** The mesh's bounds' top (local units), for the chunk's box. */
  readonly top: number;
  readonly radius: number;
}

interface Chunk {
  count: number;
  matrices: Float32Array;
  params: Float32Array;
  box: DetailDrawBox;
  /** One Babylon mesh per template, once the kind's templates are ready. */
  meshes: Mesh[];
  /** The arrays the meshes were last given. */
  given: Float32Array | null;
  givenParams: Float32Array | null;
}

/** What a warm item builds for a kind that is gone, or for a mesh that can't load: nothing to draw. */
const NOTHING: WarmParts = { meshes: [], ready: () => true, dispose: () => {} };

/** The textures `m` draws with (each of a multi-material's parts'): a copy taken before one arrived is stale. */
function texturesOf(m: Material | null): BaseTexture[] {
  if (!m) return [];
  if (m instanceof MultiMaterial) return m.subMaterials.flatMap((s) => (s ? s.getActiveTextures() : []));
  return m.getActiveTextures();
}

function sameList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

class KindDrawing {
  readonly state: DetailShaderState;
  templates: Template[] | null = null;
  readonly chunks = new Map<number, Chunk>();
  /** What its warm item is known by: kinds that draw alike compile the same pipelines. */
  readonly warmKey: string;
  private readonly wrappers: ShadowDepthWrapper[] = [];
  /** Copies made and not yet handed to a template (which frees them). */
  private readonly owned: (() => void)[] = [];
  /** The materials this kind made (only those get a shadow wrapper: the others are shared). */
  private readonly mine = new Set<Material>();
  private failed = false;

  constructor(
    private readonly owner: BabylonTerrainDetails,
    readonly kind: DetailDrawKind,
    readonly index: number,
    frame: DetailFrameState,
  ) {
    this.state = {
      frame,
      a: [kind.distance, kind.density, FAR_DENSITY, 1],
      b: [Math.min(Math.max(kind.wind, 0), 1), 0, 0, 0],
      healthy: [kind.healthy[0], kind.healthy[1], kind.healthy[2], 1],
      dry: [kind.dry[0], kind.dry[1], kind.dry[2], 1],
    };
    this.warmKey = `terrain-detail|${kind.mesh}|${kind.material}|${kind.castShadows ? "casts" : ""}`;
  }

  /** Make the templates once the mesh is ready; false while it isn't. */
  resolve(): boolean {
    if (this.templates) return true;
    if (this.failed) return false;
    const o = this.owner, k = this.kind;
    if (k.mesh === BUILTIN_GRASS_MESH) {
      const own = k.material ? o.sources.material(k.material) : null;
      const material = own ? this.copy(own, `${o.name}:grass`) : o.grassMaterial(this.state, this.index);
      if (!own) this.mine.add(material);
      const t: Template = { grass: true, src: null, material, source: own, textures: texturesOf(own), owned: [], top: o.sources.grass.height, radius: 0.25 };
      if (!own) t.owned.push(() => material.dispose(true, false));
      else t.owned.push(...this.owned.splice(0));
      this.templates = [t];
    } else {
      const meshes = o.sources.meshes(k.mesh);
      if (!meshes) return false;
      if (meshes.length === 0) {
        this.failed = true;
        return false;
      }
      this.templates = meshes.filter((m) => !m.hidden).map((src) => {
        const p = src.data.positions;
        let top = 0, radius = 0;
        for (let i = 0; i < p.length; i += 3) {
          top = Math.max(top, p[i + 1]!);
          radius = Math.max(radius, Math.hypot(p[i]!, p[i + 2]!));
        }
        return { grass: false, src, material: null, source: null, textures: [], owned: [], top: Math.max(top, 1e-3), radius };
      });
    }
    // The mesh's height scales the sway: the tallest template's.
    this.state.a[3] = Math.max(...this.templates.map((t) => t.top), 1e-3);
    if (k.castShadows) for (const t of this.templates) this.castWith(t.material);
    return true;
  }

  /** The kind's own copy of `base` with the detail plugin (a multi-material's parts each copied), or `base` itself if it can't be. */
  copy(base: Material, name: string): Material {
    const o = this.owner;
    if (base instanceof MultiMaterial) {
      const multi = new MultiMaterial(`${name}:multi`, o.scene);
      multi.subMaterials = base.subMaterials.map((m) => (m ? this.copy(m, name) : null));
      multi.doNotSerialize = true;
      this.mine.add(multi);
      this.owned.push(() => multi.dispose(false, false, false));
      return multi;
    }
    // A shader graph's material copies too: its graph plugin puts a twin on the copy (`copyOnto`), so it fades and sways.
    if (base instanceof PBRMaterial) {
      const made = cloneMaterial(base, `${name}:${base.name}`);
      if (made) {
        made.material.doNotSerialize = true;
        // Grass is seen from both sides whatever the material says.
        if (this.kind.mesh === BUILTIN_GRASS_MESH) made.material.backFaceCulling = false;
        this.mine.add(made.material);
        new MycoWindPlugin(made.material, this.state);
        this.owned.push(made.dispose);
        return made.material;
      }
    }
    o.sources.warnOnce(`detail-material:${base.name}`, `Terrain details: the material "${base.name}" can't be copied with the detail shader; it draws without fading or swaying in the wind.`);
    return base;
  }

  private castWith(m: Material | null): void {
    if (!m || m.shadowDepthWrapper || !this.mine.has(m)) return;
    if (m instanceof MultiMaterial) {
      for (const s of m.subMaterials) this.castWith(s);
      return;
    }
    const scene = this.owner.scene;
    // Standalone, though the material is its own surface's: the shadow maps then ask it for the shader theirs is made
    // from. Otherwise only a draw of the surface does, and a frame that starts with shadow maps waits for them first (K72).
    const wrapper = new ShadowDepthWrapper(m, scene, { standalone: true, remappedVariables: shadowRemappedVariables(scene) });
    shareShadowEffects(wrapper);
    m.shadowDepthWrapper = wrapper;
    this.wrappers.push(wrapper);
  }

  /** What the kind's model meshes draw now: the materials a MeshRenderer of the kind would draw them with. */
  private picker(srcs: readonly ModelMesh[]): (src: ModelMesh) => Material {
    return this.owner.sources.slotMaterials({ mesh: this.kind.mesh, material: this.kind.material }, srcs);
  }

  /** A template's material, a model's copied the first time it's needed. */
  private materialOf(t: Template): Material | null {
    if (t.material || t.grass) return t.material;
    const base = this.picker([t.src!])(t.src!);
    t.source = base;
    t.textures = texturesOf(base);
    t.material = this.copy(base, `${this.owner.name}:${this.index}`);
    t.owned.push(...this.owned.splice(0));
    if (this.kind.castShadows) this.castWith(t.material);
    return t.material;
  }

  /** A Babylon mesh of a template, with its material and no instances yet. */
  private newMesh(t: Template, name: string): Mesh {
    const o = this.owner;
    let mesh: Mesh;
    if (t.grass) {
      mesh = new Mesh(name, o.scene);
      o.grassVertices().applyToMesh(mesh);
    } else mesh = meshOf(o.scene, name, t.src!);
    const material = this.materialOf(t);
    if (material instanceof MultiMaterial && t.src) modelSubMeshes(t.src, mesh);
    mesh.material = material;
    mesh.isPickable = false;
    mesh.receiveShadows = true;
    mesh.doNotSerialize = true;
    return mesh;
  }

  /** The chunk's meshes, made when first needed. */
  private meshesOf(key: number, chunk: Chunk): void {
    if (chunk.meshes.length || !this.templates) return;
    const o = this.owner;
    this.templates.forEach((t, i) => {
      const mesh = this.newMesh(t, `detail:${o.name}:${this.index}:${key}:${i}`);
      mesh.doNotSyncBoundingInfo = true;
      mesh.freezeWorldMatrix(o.matrix);
      chunk.meshes.push(mesh);
    });
  }

  setChunk(key: number, count: number, matrices: Float32Array, params: Float32Array, box: DetailDrawBox): void {
    let chunk = this.chunks.get(key);
    if (count <= 0) {
      if (chunk) this.dropChunk(key, chunk);
      return;
    }
    if (!chunk) {
      chunk = { count, matrices, params, box: { ...box }, meshes: [], given: null, givenParams: null };
      this.chunks.set(key, chunk);
    }
    chunk.count = count;
    chunk.matrices = matrices;
    chunk.params = params;
    chunk.box = { ...box };
    this.upload(key, chunk);
  }

  /** Hand a chunk's instances to its meshes (once the templates are ready). */
  upload(key: number, chunk: Chunk): void {
    if (!this.resolve()) return;
    this.meshesOf(key, chunk);
    const t0 = this.templates!;
    let top = 0, radius = 0;
    for (const t of t0) {
      top = Math.max(top, t.top);
      radius = Math.max(radius, t.radius);
    }
    const s = this.kind.maxScale, b = chunk.box;
    const reach = (radius + top) * s; // a tilted or swaying instance's widest
    const min = new Vector3(b.x0 - reach, b.minY - reach, b.z0 - reach), max = new Vector3(b.x1 + reach, b.maxY + top * s + reach, b.z1 + reach);
    for (const mesh of chunk.meshes) {
      // The box is in the terrain's local space: placed by the frozen world matrix here, as Babylon won't sync it
      // (doNotSyncBoundingInfo). Without the matrix every chunk sat at its local place and was culled from the view.
      mesh.setBoundingInfo(new BoundingInfo(min, max, mesh.getWorldMatrix()));
      if (chunk.given !== chunk.matrices || chunk.givenParams !== chunk.params) {
        setThinInstanceMatrices(mesh, chunk.matrices);
        // Plants don't move: their previous matrices are their matrices (motion vectors come from the camera and the
        // sway). Given here, Babylon doesn't copy the matrices into its own previous-world buffer after every draw of
        // every pass (some 2 MB a frame for the demo's meadow).
        mesh.thinInstanceSetBuffer("previousMatrix", chunk.matrices, 16, false);
        mesh.thinInstanceSetBuffer(DETAIL_ATTRIBUTE, chunk.params, 4, false);
      } else {
        mesh.thinInstanceBufferUpdated("matrix");
        mesh.thinInstanceBufferUpdated("previousMatrix");
        mesh.thinInstanceBufferUpdated(DETAIL_ATTRIBUTE);
      }
      mesh.thinInstanceCount = chunk.count;
      mesh.setEnabled(this.owner.visible);
    }
    chunk.given = chunk.matrices;
    chunk.givenParams = chunk.params;
  }

  /**
   * Once a frame: chunks set before the mesh had loaded draw once it has, and a kind whose sources changed since its
   * copies were taken (an edited material asset or model, textures that arrived) starts again.
   */
  refresh(): void {
    if (!this.templates) {
      if (this.failed || !this.resolve()) return;
      for (const [key, chunk] of this.chunks) this.upload(key, chunk);
      return;
    }
    if (this.stale()) this.restart();
  }

  /** Whether what the kind draws now differs from what its copies were made of. */
  private stale(): boolean {
    const k = this.kind, templates = this.templates!;
    const changed = (t: Template, now: Material | null) => now !== t.source || !sameList(texturesOf(now), t.textures);
    if (k.mesh === BUILTIN_GRASS_MESH) return !!k.material && changed(templates[0]!, this.owner.sources.material(k.material));
    const meshes = this.owner.sources.meshes(k.mesh);
    if (!meshes) return false; // loading again: it draws what it has meanwhile
    if (!sameList(meshes.filter((m) => !m.hidden), templates.map((t) => t.src))) return true;
    const pick = this.picker(templates.map((t) => t.src!));
    return templates.some((t) => t.material !== null && changed(t, pick(t.src!)));
  }

  /** Make the kind again from its sources as they are now: its copies, wrappers and chunk meshes, the same instances. */
  private restart(): void {
    for (const c of this.chunks.values()) {
      for (const m of c.meshes) m.dispose(false, false);
      c.meshes = [];
      c.given = c.givenParams = null;
    }
    this.freeMaterials();
    this.templates = null;
    this.refresh();
  }

  /** What its warm item draws (`WarmCustom.build`): one hidden instance of each of its meshes at `at`; null while the mesh loads. */
  warmParts(at: Matrix): WarmParts | null {
    if (!this.resolve()) return this.failed ? NOTHING : null;
    const instance = at.toArray() as Float32Array;
    const meshes = this.templates!.map((t, i) => {
      const mesh = this.newMesh(t, `${WARM_PREFIX}detail:${this.owner.name}:${this.index}:${i}`);
      mesh.freezeWorldMatrix(Matrix.Identity());
      // Laid out as a chunk's: matrices, previous matrices and the detail attribute (part of the pipeline's vertex layout).
      setThinInstanceMatrices(mesh, instance, true);
      mesh.thinInstanceSetBuffer("previousMatrix", instance, 16, true);
      mesh.thinInstanceSetBuffer(DETAIL_ATTRIBUTE, new Float32Array(4), 4, true);
      return mesh;
    });
    return {
      meshes,
      casters: this.kind.castShadows ? meshes : [],
      ready: () => meshes.every((m) => m.isReady(true)),
      dispose: () => {
        for (const m of meshes) m.dispose(false, false);
      },
    };
  }

  private dropChunk(key: number, chunk: Chunk): void {
    for (const mesh of chunk.meshes) mesh.dispose(false, false);
    this.chunks.delete(key);
  }

  setVisible(visible: boolean): void {
    for (const c of this.chunks.values()) for (const m of c.meshes) m.setEnabled(visible);
  }

  freeze(matrix: Matrix): void {
    for (const c of this.chunks.values())
      for (const m of c.meshes) {
        m.freezeWorldMatrix(matrix);
        m.getBoundingInfo().update(m.getWorldMatrix());
      }
  }

  casters(out: Sink<DrawableId>): void {
    if (!this.kind.castShadows) return;
    for (const c of this.chunks.values()) for (const m of c.meshes) if (m.isEnabled()) out.push(drawableOf(m));
  }

  /** Free the shadow wrappers and the copies it made. */
  private freeMaterials(): void {
    for (const w of this.wrappers) w.dispose();
    this.wrappers.length = 0;
    for (const m of this.mine) if (m.shadowDepthWrapper) m.shadowDepthWrapper = null;
    for (const t of this.templates ?? []) for (const free of t.owned) free();
    for (const free of this.owned.splice(0)) free();
    this.mine.clear();
  }

  dispose(): void {
    for (const [key, c] of this.chunks) this.dropChunk(key, c);
    this.freeMaterials();
    this.templates = null;
  }
}

const identity = Matrix.Identity();
const tmp = new Matrix();
/** Seconds between two frames' values past which the earlier one isn't the frame before (paused, hidden): no motion then. */
const MAX_FRAME_GAP = 0.25;

function copy4(to: number[], from: readonly number[]): void {
  for (let i = 0; i < 4; i++) to[i] = from[i]!;
}

/** @internal One terrain's details' Babylon objects (the Terrain plugin's `TerrainDetailsPort`). */
export class BabylonTerrainDetails {
  readonly matrix = Matrix.Identity();
  visible = true;
  private kinds: KindDrawing[] = [];
  private vertices: VertexData | null = null;
  private readonly frame: DetailFrameState = { eye: [0, 0, 0, 0], wind: [0, 1, 0, 0], windB: [0, 0, 0, 0], prevEye: [0, 0, 0, 0], prevWind: [0, 1, 0, 0] };
  /** Whether `frame` holds a frame's values yet. */
  private framed = false;

  constructor(
    readonly scene: Scene,
    readonly name: string,
    readonly sources: DetailMeshSources,
  ) {}

  /**
   * The grass clump's vertices, which each chunk mesh takes into a `Geometry` of its own. Babylon keeps a mesh's thin
   * instance buffers in its geometry, so chunks sharing one each overwrote the others' matrices: a chunk then drew more
   * instances than the buffer it found held, and WebGPU dropped the pass. The clump is a few kilobytes a chunk.
   */
  grassVertices(): VertexData {
    if (!this.vertices) {
      const g = this.sources.grass;
      const data = new VertexData();
      data.positions = g.positions;
      data.normals = g.normals;
      data.colors = g.colors;
      data.indices = g.indices;
      this.vertices = data;
    }
    return this.vertices;
  }

  /** The built-in grass look for one kind: two-sided, lit by its root-to-tip vertex colours. */
  grassMaterial(state: DetailShaderState, index: number): PBRMaterial {
    const m = new PBRMaterial(`detail:${this.name}:grass:${index}`, this.scene);
    m.albedoColor = new Color3(1, 1, 1);
    m.metallic = 0;
    m.roughness = 0.8;
    m.backFaceCulling = false;
    m.doNotSerialize = true;
    useSpecularAntiAliasing(m);
    new MycoWindPlugin(m, state);
    return m;
  }

  /** New kinds (the old ones' objects freed), each warmed up before its first chunk draws (ADR 0080). */
  setKinds(kinds: readonly DetailDrawKind[]): void {
    for (const k of this.kinds) k.dispose();
    this.kinds = kinds.map((k, i) => new KindDrawing(this, k, i, this.frame));
    const keys = [...new Set(this.kinds.map((k) => k.warmKey))];
    if (keys.length) this.sources.warm(keys.map((key) => ({ key, build: (at) => this.warmParts(key, at) })));
  }

  /** A warm item's parts: a kind drawing alike (`warmKey`), whichever is current when the warm-up gets to it. */
  private warmParts(key: string, at: Matrix): WarmParts | null {
    const kind = this.kinds.find((k) => k.warmKey === key);
    return kind ? kind.warmParts(at) : NOTHING;
  }

  setChunk(chunk: number, kind: number, count: number, matrices: Float32Array, params: Float32Array, box: DetailDrawBox): void {
    this.kinds[kind]?.setChunk(chunk, count, matrices, params, box);
  }

  setMatrix(m: ArrayLike<number> | null, offset = 0): void {
    if (m) Matrix.FromArrayToRef(m as unknown as number[], offset, tmp);
    else tmp.copyFrom(identity);
    if (tmp.equals(this.matrix)) return;
    this.matrix.copyFrom(tmp);
    for (const k of this.kinds) k.freeze(this.matrix);
  }

  /**
   * The frame's camera, time and wind (once a frame, before it draws), last frame's kept for motion vectors: after a
   * pause or a gap (`MAX_FRAME_GAP`) last frame's are this frame's. Then each kind follows its sources (`refresh`).
   */
  setFrame(f: DetailDrawFrame): void {
    const s = this.frame;
    const dt = f.time - s.eye[3];
    const follows = this.framed && dt >= 0 && dt <= MAX_FRAME_GAP;
    this.framed = true;
    copy4(s.prevEye, s.eye);
    copy4(s.prevWind, s.wind);
    s.windB[1] = s.windB[0];
    // A rebase: last frame's eye into this frame's render space (its motion vectors start there).
    const ox = f.originX ?? 0, oz = f.originZ ?? 0;
    s.prevEye[0] += s.windB[2] - ox;
    s.prevEye[2] += s.windB[3] - oz;
    s.windB[2] = ox;
    s.windB[3] = oz;
    s.eye[0] = f.eyeX;
    s.eye[1] = f.eyeY;
    s.eye[2] = f.eyeZ;
    s.eye[3] = f.time;
    s.wind[0] = f.windX;
    s.wind[1] = f.windZ;
    s.wind[2] = f.windStrength;
    s.wind[3] = f.windTurbulence;
    s.windB[0] = f.windPulse;
    if (!follows) {
      copy4(s.prevEye, s.eye);
      copy4(s.prevWind, s.wind);
      s.windB[1] = s.windB[0];
    }
    for (const k of this.kinds) k.refresh();
  }

  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    for (const k of this.kinds) k.setVisible(visible);
  }

  /** Its kinds' meshes that cast shadows now, by id (the `casters` hook, ADR 0827 A2). */
  casters(out: Sink<DrawableId>): void {
    if (!this.visible) return;
    for (const k of this.kinds) k.casters(out);
  }

  dispose(): void {
    for (const k of this.kinds) k.dispose();
    this.kinds = [];
  }
}
