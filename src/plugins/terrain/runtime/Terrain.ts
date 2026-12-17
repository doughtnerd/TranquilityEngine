/**
 * The Terrain Component (ADR 0689 §2): draws a `*.terrain.json` asset as heightmap terrain with splat layers, offers
 * its heights to a `TerrainCollider` (a 3D heightfield source, `engine/physics/heightfieldSource.ts`) and answers
 * scripts' `heightAt` / `normalAt` from the CPU copy of its heights.
 *
 * The terrain lies in its node's local XZ plane from the node's origin to (size.x, size.z), heights up its +Y. Keep
 * terrain nodes upright (turned about Y only): `heightAt` reads the surface straight below a world point.
 */
import { Component } from "../../../engine/core/Component";
import { Mat4, Vector3 } from "../../../engine/core/math";
import { AssetRef, component, field } from "../../../engine/core/registry";
import type { Heightfield3D, HeightfieldSource3D } from "../../../engine/physics/heightfieldSource";
import { HEIGHT_MAX, localHeightAt, localNormalAt } from "./heightmap";
import type { TerrainData } from "./terrainData";

const inv = new Float64Array(16);
const local = [0, 1, 0];
let nextDataId = 1;
const dataIds = new WeakMap<TerrainData, number>();
const idOf = (data: TerrainData): number => {
  let id = dataIds.get(data);
  if (id === undefined) dataIds.set(data, (id = nextDataId++));
  return id;
};

@component("engine.Terrain")
export class Terrain extends Component implements HeightfieldSource3D {
  @field(AssetRef, { kind: "terrain", animatable: false, description: "The terrain asset (*.terrain.json): its size, heightmap and splat layers." })
  terrain = "";
  @field(Boolean, { description: "Whether the terrain casts shadows (it always receives them)." })
  castShadows = true;
  @field(Number, { description: "Detail: above 1 splits patches sooner (more triangles), below 1 later. Scales the quality tier's terrain detail." })
  lodBias = 1;
  /**
   * Its grid key `[ix, iz]` when it is one tile of a tiled world (ADR 0786 §1.9), placed at `key × size` beside tiles of
   * the same size and resolution: its patches' levels then match its neighbours' along their shared edges. Empty: a
   * terrain on its own.
   */
  @field([Number], { description: "Its grid key [x, z] as a tile of a tiled world, placed at key × size beside tiles of the same size and resolution, whose patch levels it matches along shared edges. Empty: a terrain on its own." })
  tile: number[] = [];

  /** @internal The loaded asset, set by the terrain loader (null while it loads, or with no asset). */
  _data: TerrainData | null = null;
  /** @internal The heightfield last built for physics, and the versions it was built at. */
  private _field: { data: TerrainData; height: number; settings: number; field: Heightfield3D } | null = null;

  /** Whether the asset has loaded, so `heightAt` and `normalAt` have heights to read. */
  get loaded(): boolean {
    return this._data !== null;
  }

  /** The terrain's extent in metres along its node's x and z (before the node's scale), or null until loaded. */
  get size(): { x: number; z: number } | null {
    const s = this._data?.settings.size;
    return s ? { x: s[0], z: s[1] } : null;
  }

  /**
   * The world height of the terrain's surface straight below (or above) world point (x, z): bilinear over its
   * heightmap at full detail. Outside the terrain, the height at the nearest edge. NaN until the asset has loaded.
   */
  heightAt(x: number, z: number): number {
    const data = this._data;
    if (!data) return NaN;
    const m = this.node.transform ? this._world.worldMatrix(this.node.entity) : null;
    const o = this.node.entity * 16;
    const { size, height } = data.settings;
    if (!m) return localHeightAt(data.heights, size[0], size[1], height, x, z);
    const [lx, lz] = this.toLocal(m, o, x, z);
    const h = localHeightAt(data.heights, size[0], size[1], height, lx, lz);
    return m[o + 1]! * lx + m[o + 5]! * h + m[o + 9]! * lz + m[o + 13]!;
  }

  /**
   * The terrain's unit surface normal in world space below world point (x, z), into `out` when given. Straight up
   * until the asset has loaded.
   */
  normalAt(x: number, z: number, out: Vector3 = new Vector3(0, 1, 0)): Vector3 {
    const data = this._data;
    if (!data) return out.set(0, 1, 0);
    const { size, height } = data.settings;
    const m = this.node.transform ? this._world.worldMatrix(this.node.entity) : null;
    const o = this.node.entity * 16;
    if (!m) {
      localNormalAt(data.heights, size[0], size[1], height, x, z, local);
      return out.set(local[0]!, local[1]!, local[2]!);
    }
    const [lx, lz] = this.toLocal(m, o, x, z);
    localNormalAt(data.heights, size[0], size[1], height, lx, lz, local);
    // Normals go through the inverse transpose of the node's matrix.
    const nx = inv[0]! * local[0]! + inv[1]! * local[1]! + inv[2]! * local[2]!;
    const ny = inv[4]! * local[0]! + inv[5]! * local[1]! + inv[6]! * local[2]!;
    const nz = inv[8]! * local[0]! + inv[9]! * local[1]! + inv[10]! * local[2]!;
    const len = Math.hypot(nx, ny, nz) || 1;
    return out.set(nx / len, ny / len, nz / len);
  }

  /** World (x, z) at the node's height to local (x, z); leaves the inverse in `inv`. */
  private toLocal(m: Float32Array, o: number, x: number, z: number): [number, number] {
    Mat4.invert(inv, 0, m, o);
    const y = m[o + 13]!;
    return [inv[0]! * x + inv[4]! * y + inv[8]! * z + inv[12]!, inv[2]! * x + inv[6]! * y + inv[10]! * z + inv[14]!];
  }

  // --- the heightfield physics builds from (ADR 0689 §2: a TerrainCollider on the node) ----------------------------

  heightfieldSignature(): string {
    const data = this._data;
    return data ? `terrain:${idOf(data)}:${data.heightVersion}:${data.settingsVersion}` : "terrain:none";
  }

  heightfield(): Heightfield3D | null {
    const data = this._data;
    if (!data) return null;
    const f = this._field;
    if (f && f.data === data && f.height === data.heightVersion && f.settings === data.settingsVersion) return f.field;
    const n = data.heights.resolution, src = data.heights.data, scale = data.settings.height / HEIGHT_MAX;
    const heights = f && f.data === data && f.field.heights.length === n * n ? f.field.heights : new Float32Array(n * n);
    for (let k = 0; k < n * n; k++) heights[k] = src[k]! * scale;
    const field: Heightfield3D = { columns: n, rows: n, sizeX: data.settings.size[0], sizeZ: data.settings.size[1], heights };
    this._field = { data, height: data.heightVersion, settings: data.settingsVersion, field };
    return field;
  }

  override _onDetach(): void {
    this._world.render?.release(this);
  }
}
