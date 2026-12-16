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
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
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

/** `data` (`size` floats a vertex, `vertices` of them) padded to `room` vertices with copies of its first vertex. */
function padded(data: Float32Array, size: number, vertices: number, room: number): Float32Array {
  if (vertices === room) return data;
  const out = new Float32Array(room * size);
  out.set(data.subarray(0, vertices * size));
  for (let v = vertices; v < room; v++) for (let k = 0; k < size; k++) out[v * size + k] = data[k] ?? 0;
  return out;
}

/** `indices` padded to `room` with zeros (degenerate triangles at the first vertex). */
function paddedIndices(indices: Uint32Array, room: number): Uint32Array {
  if (indices.length === room) return indices;
  const out = new Uint32Array(room);
  out.set(indices);
  return out;
}

/** Whether two index arrays hold the same indices. */
function sameIndices(a: Uint32Array, b: Uint32Array): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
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
  /** The indices last drawn, unpadded. */
  private indices: Uint32Array = new Uint32Array(0);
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
    const data = (room: number) => ({
      positions: padded(g.positions, 3, vertices, room),
      uvs: padded(g.uvs, 2, vertices, room),
      normals: padded(g.normals ?? flatNormals(vertices), 3, vertices, room),
      colors: g.colors ? padded(linearRgba(g.colors), 4, vertices, room) : null,
      tangents: g.ribbon ? padded(g.ribbon.tangents, 4, vertices, room) : null,
      extents: g.ribbon ? padded(g.ribbon.extents, 2, vertices, room) : null,
    });
    if (this.mesh && s && vertices <= s.vertices && g.indices.length <= s.indices && s.colors === colors && s.ribbon === ribbon && g.indices.length >= 3) {
      const mesh = this.mesh;
      const d = data(s.vertices);
      mesh.updateVerticesData(VertexBuffer.PositionKind, d.positions);
      mesh.updateVerticesData(VertexBuffer.UVKind, d.uvs);
      mesh.updateVerticesData(VertexBuffer.NormalKind, d.normals);
      if (d.colors) mesh.updateVerticesData(VertexBuffer.ColorKind, d.colors);
      if (d.tangents) mesh.updateVerticesData(RIBBON_TANGENT, d.tangents);
      if (d.extents) mesh.updateVerticesData(RIBBON_EXTENT, d.extents);
      if (!sameIndices(this.indices, g.indices)) {
        mesh.updateIndices(paddedIndices(g.indices, s.indices));
        this.indices = g.indices;
      }
      this.refreshBounds(g);
      markThinInstancesChanged(mesh); // shadow maps that keep what they drew draw it again
      return;
    }
    this.mesh?.dispose(false, false);
    this.mesh = null;
    this.shape = null;
    if (g.indices.length < 3) return;
    const room = capacity(vertices);
    const indexRoom = capacity(g.indices.length);
    const d = data(room);
    const mesh = new Mesh(this.name, this.owner.scene);
    mesh.setVerticesData(VertexBuffer.PositionKind, d.positions, true, 3);
    mesh.setVerticesData(VertexBuffer.UVKind, d.uvs, true, 2);
    mesh.setVerticesData(VertexBuffer.NormalKind, d.normals, true, 3);
    if (d.colors) {
      mesh.setVerticesData(VertexBuffer.ColorKind, d.colors, true, 4);
      mesh.hasVertexAlpha = true;
    }
    if (d.tangents && d.extents) {
      mesh.setVerticesData(RIBBON_TANGENT, d.tangents, true, 4);
      mesh.setVerticesData(RIBBON_EXTENT, d.extents, true, 2);
    }
    mesh.setIndices(paddedIndices(g.indices, indexRoom), null, true);
    mesh.freezeWorldMatrix(this.matrix);
    mesh.receiveShadows = this.receiveShadows;
    mesh.setEnabled(this.visible);
    this.mesh = mesh;
    this.shape = { vertices: room, indices: indexRoom, colors, ribbon };
    this.indices = g.indices;
    this.refreshBounds(g);
    if (ribbon !== this.ribbon) {
      this.ribbon = ribbon;
      this.releaseLook();
    }
    this.applyLook();
  }

  /** Bounds around the centre line, grown by the widest half width (a camera-facing ribbon's vertices move by up to it). */
  private refreshBounds(g: DynamicGeometry): void {
    const mesh = this.mesh!;
    let grow = 0;
    if (g.ribbon) for (let i = 0; i < g.ribbon.extents.length; i += 2) grow = Math.max(grow, Math.abs(g.ribbon.extents[i]!) * (1 + Math.abs(g.ribbon.extents[i + 1]!)));
    mesh.refreshBoundingInfo({ updatePositionsArray: false });
    if (grow > 0) {
      const box = mesh.getBoundingInfo().boundingBox;
      const min = box.minimum.clone().subtractFromFloats(grow, grow, grow);
      const max = box.maximum.clone().addInPlaceFromFloats(grow, grow, grow);
      mesh.getBoundingInfo().reConstruct(min, max, mesh.getWorldMatrix());
    }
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

/** Normals for geometry that gave none: +Z (a ribbon's are set in the shader). */
function flatNormals(vertices: number): Float32Array {
  const n = new Float32Array(vertices * 3);
  for (let i = 2; i < n.length; i += 3) n[i] = 1;
  return n;
}
