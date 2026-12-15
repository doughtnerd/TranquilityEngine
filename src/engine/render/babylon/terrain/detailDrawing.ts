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
 * - **Materials.** Model materials are shared by every renderer, so each kind draws a copy of its own (`cloneMaterial`)
 *   with the `MycoWind` plugin (`detailMaterial.ts`): fade, thinning, wind and tint. A shader graph material can't be
 *   copied that way and draws as it is: no fade or wind (warned once).
 * - **Instances.** Each chunk mesh takes the chunk's matrix and `mycoDetail` buffers (the same arrays the field
 *   rewrites, re-uploaded only when it hands them in again); its bounds are the chunk's box grown by the mesh, frozen.
 * - **Shadows.** Kinds that cast draw into shadow maps through a `ShadowDepthWrapper` over their own material, so the
 *   shadow sways and fades with the mesh. They always receive shadows.
 */
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo.js";
import type { Material } from "@babylonjs/core/Materials/material.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { ShadowDepthWrapper } from "@babylonjs/core/Materials/shadowDepthWrapper.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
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
import { DETAIL_ATTRIBUTE, FAR_DENSITY, MycoWindPlugin, type DetailFrameState, type DetailShaderState } from "./detailMaterial";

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
}

/** The generated grass clump's geometry. */
export interface DetailGrassGeometry {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly colors: Float32Array;
  readonly indices: Uint32Array;
  readonly height: number;
}

/** Where detail meshes and their materials come from: the renderer's model loading and material library. */
export interface DetailMeshSources {
  /** The clump `builtin:grass` draws. */
  readonly grass: DetailGrassGeometry;
  /** A mesh reference's meshes when ready (a model's LOD0 meshes, a built-in mesh); null while it loads, empty when it can't. */
  meshes(ref: string): readonly ModelMesh[] | null;
  /** A material asset's Babylon material, or null. */
  material(path: string): Material | null;
  /** What each of a model's meshes draws, as a MeshRenderer of `mesh` with `material` would. */
  slotMaterials(req: { mesh: string; material: string }, sources: readonly ModelMesh[]): (src: ModelMesh, mesh: Mesh) => Material;
  /** Whether a material is a shader graph's (which can't be copied with a plugin of its own). */
  isGraph(m: Material): boolean;
  warnOnce(key: string, message: string): void;
}

/** One mesh a kind draws per chunk: its geometry and material. */
interface Template {
  /** The built-in grass clump (the drawing's shared geometry), or else the model mesh `src`. */
  readonly grass: boolean;
  readonly src: ModelMesh | null;
  material: Material | null;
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

class KindDrawing {
  readonly state: DetailShaderState;
  templates: Template[] | null = null;
  readonly chunks = new Map<number, Chunk>();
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
      this.templates = [{ grass: true, src: null, material, owned: [], top: o.sources.grass.height, radius: 0.25 }];
      if (!own) this.templates[0]!.owned.push(() => material?.dispose(true, false));
      else this.templates[0]!.owned.push(...this.owned.splice(0));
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
        return { grass: false, src, material: null, owned: [], top: Math.max(top, 1e-3), radius };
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
    if (base instanceof PBRMaterial && !o.sources.isGraph(base)) {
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
    o.sources.warnOnce(`detail-material:${base.name}`, `Terrain details: the material "${base.name}" can't take the detail shader (a shader graph?); it draws without fading or swaying in the wind.`);
    return base;
  }

  private castWith(m: Material | null): void {
    if (!m || m.shadowDepthWrapper || !this.mine.has(m)) return;
    if (m instanceof MultiMaterial) {
      for (const s of m.subMaterials) this.castWith(s);
      return;
    }
    const scene = this.owner.scene;
    const wrapper = new ShadowDepthWrapper(m, scene, { remappedVariables: shadowRemappedVariables(scene) });
    shareShadowEffects(wrapper);
    m.shadowDepthWrapper = wrapper;
    this.wrappers.push(wrapper);
  }

  /** The chunk's meshes, made when first needed (with the template's material, copied from the model's on the first). */
  private meshesOf(key: number, chunk: Chunk): void {
    if (chunk.meshes.length || !this.templates) return;
    const o = this.owner;
    this.templates.forEach((t, i) => {
      const name = `detail:${o.name}:${this.index}:${key}:${i}`;
      let mesh: Mesh;
      if (t.grass) {
        mesh = new Mesh(name, o.scene);
        o.grassVertices().applyToMesh(mesh);
      } else {
        mesh = meshOf(o.scene, name, t.src!);
        if (!t.material) {
          const pick = o.sources.slotMaterials({ mesh: this.kind.mesh, material: this.kind.material }, [t.src!]);
          t.material = this.copy(pick(t.src!, mesh), `${o.name}:${this.index}`);
          t.owned.push(...this.owned.splice(0));
          if (this.kind.castShadows) this.castWith(t.material);
        } else if (t.material instanceof MultiMaterial) modelSubMeshes(t.src!, mesh);
      }
      mesh.material = t.material;
      mesh.isPickable = false;
      mesh.receiveShadows = true;
      mesh.doNotSerialize = true;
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
        // Plants don't move: their previous matrices are their matrices (motion vectors come from the camera alone).
        // Given here, Babylon doesn't copy the matrices into its own previous-world buffer after every draw of every
        // pass (some 2 MB a frame for the demo's meadow).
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

  /** Chunks set before the mesh had loaded draw once it has. */
  catchUp(): void {
    if (this.templates || this.failed) return;
    if (!this.resolve()) return;
    for (const [key, chunk] of this.chunks) this.upload(key, chunk);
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

  casters(out: AbstractMesh[]): void {
    if (!this.kind.castShadows) return;
    for (const c of this.chunks.values()) for (const m of c.meshes) if (m.isEnabled()) out.push(m);
  }

  dispose(): void {
    for (const [key, c] of this.chunks) this.dropChunk(key, c);
    for (const w of this.wrappers) w.dispose();
    for (const t of this.templates ?? []) {
      if (t.material && t.material.shadowDepthWrapper) t.material.shadowDepthWrapper = null;
      for (const free of t.owned) free();
    }
    for (const free of this.owned) free();
    this.templates = null;
  }
}

const identity = Matrix.Identity();
const tmp = new Matrix();

/** @internal One terrain's details' Babylon objects (the Terrain plugin's `TerrainDetailsPort`). */
export class BabylonTerrainDetails {
  readonly matrix = Matrix.Identity();
  visible = true;
  private kinds: KindDrawing[] = [];
  private vertices: VertexData | null = null;
  private readonly frame: DetailFrameState = { eye: [0, 0, 0, 0], wind: [0, 1, 0, 0], windB: [0, 0, 0, 0] };
  private waiting = false;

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

  setKinds(kinds: readonly DetailDrawKind[]): void {
    for (const k of this.kinds) k.dispose();
    this.kinds = kinds.map((k, i) => new KindDrawing(this, k, i, this.frame));
    this.waiting = false;
  }

  setChunk(chunk: number, kind: number, count: number, matrices: Float32Array, params: Float32Array, box: DetailDrawBox): void {
    const k = this.kinds[kind];
    if (!k) return;
    k.setChunk(chunk, count, matrices, params, box);
    if (count > 0 && !k.templates) this.waiting = true;
  }

  setMatrix(m: ArrayLike<number> | null, offset = 0): void {
    if (m) Matrix.FromArrayToRef(m as unknown as number[], offset, tmp);
    else tmp.copyFrom(identity);
    if (tmp.equals(this.matrix)) return;
    this.matrix.copyFrom(tmp);
    for (const k of this.kinds) k.freeze(this.matrix);
  }

  setFrame(f: DetailDrawFrame): void {
    const s = this.frame;
    s.eye[0] = f.eyeX;
    s.eye[1] = f.eyeY;
    s.eye[2] = f.eyeZ;
    s.eye[3] = f.time;
    s.wind[0] = f.windX;
    s.wind[1] = f.windZ;
    s.wind[2] = f.windStrength;
    s.wind[3] = f.windTurbulence;
    s.windB[0] = f.windPulse;
    if (this.waiting) {
      // Models that were loading: their chunks draw once they have.
      this.waiting = false;
      for (const k of this.kinds) {
        k.catchUp();
        if (!k.templates && k.chunks.size > 0) this.waiting = true;
      }
    }
  }

  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    for (const k of this.kinds) k.setVisible(visible);
  }

  casters(out: unknown[]): void {
    if (!this.visible) return;
    for (const k of this.kinds) k.casters(out as AbstractMesh[]);
  }

  dispose(): void {
    for (const k of this.kinds) k.dispose();
    this.kinds = [];
  }
}
