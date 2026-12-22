/**
 * Dynamic meshes on Babylon (ADR 0396): the backend half of `DynamicMeshHost`. Each mesh is one Babylon `Mesh` with
 * updatable buffers (vertex colours on); with ribbon data its material carries `MycoRibbonPlugin`, which turns the
 * vertices to each camera in the vertex shader. Materials are shared per look: the built-in line material (unlit,
 * alpha-blended, two-sided, the texture's colour and alpha) per texture, or one copy of a material asset or shader
 * graph per asset (the material library's `copy`, ADR 0127), never the asset itself. Depth-tested and sorted by Babylon
 * with the scene's other meshes. Knows nothing of lines or trails.
 */
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Sink } from "./refill";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { DynamicGeometry, DynamicMesh, DynamicMeshHost } from "../dynamicMeshes";
import type { BabylonMaterialLibrary } from "./materialLibrary";
import { markThinInstancesChanged } from "./localShadows";
import { MycoRibbonPlugin, RIBBON_EXTENT, RIBBON_TANGENT } from "./ribbonPlugin";
import { linearRgba } from "./linearColor";
import { SharedLooks, type SharedLook } from "./sharedLooks";
import { surfaceOf } from "../surfaceRules";
import { stampSurface } from "./queues";

/** What the dynamic meshes borrow from the renderer. */
export interface BabylonDynamicMeshDeps {
  readonly scene: Scene;
  readonly materials: BabylonMaterialLibrary;
  warnOnce(key: string, message: string): void;
}

/** @internal */
export class BabylonDynamicMeshes implements DynamicMeshHost {
  private readonly looks: SharedLooks;
  private readonly meshes = new Set<BabylonDynamicMesh>();

  constructor(private readonly deps: BabylonDynamicMeshDeps) {
    this.looks = new SharedLooks(deps);
  }

  createMesh(name: string): DynamicMesh {
    const m = new BabylonDynamicMesh(this, name);
    this.meshes.add(m);
    return m;
  }

  /** @internal The Babylon mesh a dynamic mesh of these draws, or null while it has no geometry or isn't one of these. */
  meshOf(mesh: DynamicMesh): Mesh | null {
    return mesh instanceof BabylonDynamicMesh && this.meshes.has(mesh) ? mesh.mesh : null;
  }

  /** Add the visible meshes that cast shadows (ADR 0276 casters; the renderer collects them after `content`). */
  casters(out: Sink<AbstractMesh>): void {
    for (const m of this.meshes) if (m.casts()) out.push(m.mesh!);
  }

  /** @internal */
  get scene(): Scene {
    return this.deps.scene;
  }

  /** @internal The shared look for `key`, made (or retried, while its asset loads) now: an asset's copy once the asset has loaded, else the built-in line material. */
  acquire(key: string, material: string, texture: string, ribbon: boolean): SharedLook {
    const suffix = ribbon ? ":ribbon" : "";
    return this.looks.acquire(key, {
      asset: material,
      texture,
      name: material ? `line:${material}${suffix}` : `line:${texture || "plain"}${suffix}`,
      missing: { key: `line-material|${material}`, message: `line material "${material}" couldn't be loaded; the line draws with the built-in line material.` },
      adapt: (m) => {
        if (ribbon) new MycoRibbonPlugin(m);
        m.backFaceCulling = false; // a ribbon is seen from both sides
      },
      configure: (m) => {
        m.unlit = true;
        m.backFaceCulling = false;
        m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
        stampSurface(m, surfaceOf("transparent")); // ADR 0779 §3: the built-in line material blends with its alpha
        if (ribbon) new MycoRibbonPlugin(m);
      },
    });
  }

  /** @internal Retry a look whose asset was loading, or whose texture wasn't on yet. */
  refresh(key: string): void {
    this.looks.refresh(key);
  }

  /** @internal */
  release(key: string): void {
    this.looks.release(key);
  }

  /** @internal */
  forget(m: BabylonDynamicMesh): void {
    this.meshes.delete(m);
  }

  dispose(): void {
    for (const m of [...this.meshes]) m.dispose();
    this.looks.dispose();
  }
}

/**
 * Room for at least `n` (a power of two, 16 at least). A line or trail renderer builds its geometry afresh each frame, and
 * a trail's point count changes as it grows and fades: buffers sized exactly were made again (a new mesh, its shader
 * defines prepared again in every pass, its garbage) each time. Like Unity's trail renderer, the buffers only grow, and
 * the room past the geometry is filled with degenerate triangles at its first vertex (no area, no change to the bounds).
 */
function capacity(n: number): number {
  return Math.max(16, 2 ** Math.ceil(Math.log2(Math.max(1, n))));
}

/**
 * `data` (`size` floats a vertex, `vertices` of them) into `out`, which has room for more: the room past them is filled
 * with copies of the first vertex.
 */
function fill(out: Float32Array, data: Float32Array, size: number, vertices: number): void {
  const used = vertices * size;
  if (data.length === used) out.set(data);
  else for (let i = 0; i < used; i++) out[i] = data[i] ?? 0;
  padFrom(out, size, vertices);
}

/** `out`'s room past its first `vertices` vertices (`size` floats each) filled with copies of its first vertex. */
function padFrom(out: Float32Array, size: number, vertices: number): void {
  for (let i = vertices * size; i < out.length; i += size) for (let k = 0; k < size; k++) out[i + k] = out[k]!;
}

/**
 * A mesh's vertex data as its buffers hold it: room for `shape.vertices` vertices each, written in place at every
 * `setGeometry` that fits (ADR 0821 gap 22: a line that moves every frame makes no arrays here).
 */
interface Buffers {
  readonly positions: Float32Array;
  readonly uvs: Float32Array;
  readonly normals: Float32Array;
  /** Whether `normals` holds +Z for every vertex (geometry that gave none: a ribbon's are set in the shader). */
  facingZ: boolean;
  /** Linear RGB and alpha. */
  readonly colors: Float32Array | null;
  readonly tangents: Float32Array | null;
  readonly extents: Float32Array | null;
}

/**
 * Write `indices` into `drawn`, the mesh's own index array, which held `count` of them: the room past them is zeros
 * (degenerate triangles at the first vertex). Whether anything changed. The array is the mesh's own because Babylon
 * keeps the one it is given, and a feature's is shared between its meshes or written again by its next sync.
 */
function writeIndices(drawn: Uint32Array, count: number, indices: Uint32Array): boolean {
  let changed = false;
  for (let i = 0; i < indices.length; i++) {
    if (drawn[i] === indices[i]) continue;
    drawn[i] = indices[i]!;
    changed = true;
  }
  for (let i = indices.length; i < count; i++) {
    if (drawn[i] === 0) continue;
    drawn[i] = 0;
    changed = true;
  }
  return changed;
}

class BabylonDynamicMesh implements DynamicMesh {
  mesh: Mesh | null = null;
  private material = "";
  private texture = "";
  private lookKey: string | null = null;
  private look: SharedLook | null = null;
  private ribbon = false;
  /** What the buffers were made for: room for vertices and indices (`capacity`), and which kinds of data. */
  private shape: { vertices: number; indices: number; colors: boolean; ribbon: boolean } | null = null;
  private buffers: Buffers | null = null;
  /** The mesh's index array, with room for `shape.indices`, and how many of them are the geometry's (the rest are zeros). */
  private drawn: Uint32Array = new Uint32Array(0);
  private indexCount = 0;
  private readonly matrix = Matrix.Identity();
  private castShadows = false;
  private receiveShadows = true;
  private visible = false;
  private disposed = false;

  constructor(
    private readonly owner: BabylonDynamicMeshes,
    private readonly name: string,
  ) {}

  setGeometry(g: DynamicGeometry): void {
    if (this.disposed) return;
    const vertices = g.positions.length / 3;
    const ribbon = !!g.ribbon;
    const colors = !!g.colors;
    const s = this.shape;
    if (this.mesh && s && this.buffers && vertices <= s.vertices && g.indices.length <= s.indices && s.colors === colors && s.ribbon === ribbon && g.indices.length >= 3) {
      const mesh = this.mesh, b = this.buffers;
      const normals = this.write(b, g, vertices);
      mesh.updateVerticesData(VertexBuffer.PositionKind, b.positions);
      mesh.updateVerticesData(VertexBuffer.UVKind, b.uvs);
      if (normals) mesh.updateVerticesData(VertexBuffer.NormalKind, b.normals);
      if (b.colors) mesh.updateVerticesData(VertexBuffer.ColorKind, b.colors);
      if (b.tangents) mesh.updateVerticesData(RIBBON_TANGENT, b.tangents);
      if (b.extents) mesh.updateVerticesData(RIBBON_EXTENT, b.extents);
      // Written into the array the mesh already holds, and only its GPU copy sent: a trail whose point count changes
      // every frame makes no index array (Babylon copies the one it is given otherwise).
      if (writeIndices(this.drawn, this.indexCount, g.indices)) mesh.updateIndices(this.drawn, 0, true);
      this.indexCount = g.indices.length;
      this.refreshBounds(g);
      markThinInstancesChanged(mesh); // shadow maps that keep what they drew draw it again
      return;
    }
    this.mesh?.dispose(false, false);
    this.mesh = null;
    this.shape = null;
    this.buffers = null;
    if (g.indices.length < 3) return;
    const room = capacity(vertices);
    const indexRoom = capacity(g.indices.length);
    const b: Buffers = {
      positions: new Float32Array(room * 3),
      uvs: new Float32Array(room * 2),
      normals: new Float32Array(room * 3),
      facingZ: false,
      colors: colors ? new Float32Array(room * 4) : null,
      tangents: ribbon ? new Float32Array(room * 4) : null,
      extents: ribbon ? new Float32Array(room * 2) : null,
    };
    this.write(b, g, vertices);
    const mesh = new Mesh(this.name, this.owner.scene);
    mesh.setVerticesData(VertexBuffer.PositionKind, b.positions, true, 3);
    mesh.setVerticesData(VertexBuffer.UVKind, b.uvs, true, 2);
    mesh.setVerticesData(VertexBuffer.NormalKind, b.normals, true, 3);
    if (b.colors) {
      mesh.setVerticesData(VertexBuffer.ColorKind, b.colors, true, 4);
      mesh.hasVertexAlpha = true;
    }
    if (b.tangents && b.extents) {
      mesh.setVerticesData(RIBBON_TANGENT, b.tangents, true, 4);
      mesh.setVerticesData(RIBBON_EXTENT, b.extents, true, 2);
    }
    this.drawn = new Uint32Array(indexRoom);
    this.drawn.set(g.indices);
    this.indexCount = g.indices.length;
    mesh.setIndices(this.drawn, null, true);
    mesh.freezeWorldMatrix(this.matrix);
    mesh.receiveShadows = this.receiveShadows;
    mesh.setEnabled(this.visible);
    this.mesh = mesh;
    this.shape = { vertices: room, indices: indexRoom, colors, ribbon };
    this.buffers = b;
    this.refreshBounds(g);
    if (ribbon !== this.ribbon) {
      this.ribbon = ribbon;
      this.releaseLook();
    }
    this.applyLook();
  }

  /** Write `g`'s `vertices` vertices into the buffers, padded to their room. Whether the normals changed. */
  private write(b: Buffers, g: DynamicGeometry, vertices: number): boolean {
    fill(b.positions, g.positions, 3, vertices);
    fill(b.uvs, g.uvs, 2, vertices);
    if (b.colors && g.colors) {
      linearRgba(g.colors, b.colors, vertices);
      padFrom(b.colors, 4, vertices);
    }
    if (b.tangents && b.extents && g.ribbon) {
      fill(b.tangents, g.ribbon.tangents, 4, vertices);
      fill(b.extents, g.ribbon.extents, 2, vertices);
    }
    if (g.normals) {
      fill(b.normals, g.normals, 3, vertices);
      b.facingZ = false;
      return true;
    }
    if (b.facingZ) return false;
    // Normals for geometry that gave none: +Z (a ribbon's are set in the shader).
    b.normals.fill(0);
    for (let i = 2; i < b.normals.length; i += 3) b.normals[i] = 1;
    b.facingZ = true;
    return true;
  }

  /** Bounds around the centre line, grown by the widest half width (a camera-facing ribbon's vertices move by up to it). */
  private refreshBounds(g: DynamicGeometry): void {
    const mesh = this.mesh!;
    let grow = 0;
    if (g.ribbon) for (let i = 0; i < g.ribbon.extents.length; i += 2) grow = Math.max(grow, Math.abs(g.ribbon.extents[i]!) * (1 + Math.abs(g.ribbon.extents[i + 1]!)));
    // From the geometry's own vertices (the buffers' room past them repeats the first), without Babylon's
    // `refreshBoundingInfo`, which makes a new set of vectors each call.
    const p = g.positions;
    let minX = Number.MAX_VALUE, minY = Number.MAX_VALUE, minZ = Number.MAX_VALUE;
    let maxX = -Number.MAX_VALUE, maxY = -Number.MAX_VALUE, maxZ = -Number.MAX_VALUE;
    for (let i = 0; i + 2 < p.length; i += 3) {
      const x = p[i]!, y = p[i + 1]!, z = p[i + 2]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    boundsMin.set(minX - grow, minY - grow, minZ - grow);
    boundsMax.set(maxX + grow, maxY + grow, maxZ + grow);
    mesh.getBoundingInfo().reConstruct(boundsMin, boundsMax, mesh.getWorldMatrix());
  }

  setLook(material: string, texture: string): void {
    if (this.disposed) return;
    if (material === this.material && texture === this.texture && this.look) {
      if (!this.look.ready || !this.look.material) this.owner.refresh(this.lookKey!);
      // A look shared by several meshes is made ready by whichever asks first: every other mesh on it takes its
      // material here too (only the first of the market's four bunting lines had one, the rest drew Babylon's default).
      if (this.mesh && this.look.material && this.mesh.material !== this.look.material) this.mesh.material = this.look.material;
      return;
    }
    this.material = material;
    this.texture = texture;
    this.releaseLook();
    this.applyLook();
  }

  private applyLook(): void {
    if (!this.mesh) return;
    if (!this.look) {
      this.lookKey = `${this.material}|${this.texture}|${this.ribbon ? 1 : 0}`;
      this.look = this.owner.acquire(this.lookKey, this.material, this.texture, this.ribbon);
    }
    this.mesh.material = this.look.material;
  }

  private releaseLook(): void {
    if (this.lookKey !== null) this.owner.release(this.lookKey);
    this.lookKey = null;
    this.look = null;
  }

  setMatrix(m: ArrayLike<number>, offset = 0): void {
    Matrix.FromArrayToRef(m as unknown as number[], offset, tmp);
    if (tmp.equals(this.matrix)) return;
    this.matrix.copyFrom(tmp);
    this.mesh?.freezeWorldMatrix(this.matrix);
  }

  setShadows(cast: boolean, receive: boolean): void {
    this.castShadows = cast;
    this.receiveShadows = receive;
    if (this.mesh) this.mesh.receiveShadows = receive;
  }

  /** Whether it casts shadows now: visible, with geometry and a material. */
  casts(): boolean {
    return this.castShadows && this.visible && !!this.mesh && !!this.mesh.material;
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.mesh?.setEnabled(visible);
  }

  loaded(): boolean {
    return !this.look || (this.look.ready && !!this.look.material);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.mesh?.dispose(false, false);
    this.mesh = null;
    this.releaseLook();
    this.owner.forget(this);
  }
}

const tmp = new Matrix();
const boundsMin = new Vector3();
const boundsMax = new Vector3();
