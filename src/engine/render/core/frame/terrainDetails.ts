/**
 * @internal A terrain's details on the core frame (task D17a part 2; `docs/design/0827-render-core/layouts.md` §23):
 * the grass and the scattered meshes of the Terrain plugin's detail kinds (`render/feature/terrain.ts`'
 * `TerrainDetailsPort`), written as the rows of table 30, the meshes and materials they draw with, and one buffer of
 * instances on the core's device. The core draws them (`native/render/crates/render-core/src/terrain/details`, the
 * kind of key 10): the sway, the thinning, the distance fade and the shadows are its shaders'. `terrainRows.ts` makes
 * one {@link TerrainDetailRows} a core and runs its two steps beside the terrains'.
 *
 * **How a chunk's instances reach the GPU.** The plugin hands a chunk of a kind as plain arrays (`setChunk`), which
 * stay its own. They are written into **one host buffer** (`HostBuffers.ts`; `terrainDetailSlots.ts` has the
 * layout: an instance a slot) **when the chunk is handed, and never in a steady frame**: a chunk handed again is
 * written again in place, one of another size takes another run of slots. Everything else that changes a chunk's
 * look (the terrain's matrix, the kind's colours, distance, sway and density, whether it shows) is in its row, which
 * has no instance in it. The buffer doubles when it is full: a new buffer (the core has no call that grows one), every chunk
 * written again at the slots it had, from the arrays the plugin left with the port; the same after the core's device
 * was replaced (`CoreHost.deviceAttaches`). The core never copies the instances through its memory: the kind copies
 * the ranges of the rows written in a frame, device to device.
 *
 * **Rows.** One row of table 30 a chunk, kind and mesh (a model kind draws each of its model's meshes: a row and a
 * run of slots each, since a slot names its row). A row is live while its terrain's row is, the terrain shows, its
 * mesh's bytes are with the device, its material rows are made and its instances are written; until then it is
 * written not live, so the core says nothing of it. A row's own columns (layout revision 13): `firstInstance` the
 * slot of its first instance, `sway`, `density` and `meshHeight` what its kind and its mesh say, `material` the first
 * row of the mesh's material run (one a surface, as a batch's) and `materialCount` the run's rows; `instances` the
 * buffer. `bounds` is the world's: the chunk's box, in the terrain's own space, through the terrain's matrix.
 *
 * **Meshes and materials.** `builtin:grass` is the plugin's clump, one mesh row a core, drawn two-sided with its
 * vertex colours over a rough white surface unless the kind names a material (as `babylon/terrain/detailDrawing.ts`),
 * and lit by its own normals from both sides, whatever the material (`TERRAIN_DETAIL_FLAGS.KEEPS_NORMALS`).
 * Any other mesh reference is resolved as a MeshRenderer's (`meshesIfLoaded`; its hidden meshes left out), with the
 * materials a MeshRenderer of it would draw (the slot rule, `materialRows.ts`). Kinds that name the same mesh and
 * material share the rows. These mesh rows are the details' own: a model a MeshRenderer draws too has its bytes with
 * the device twice. A model loaded anew, or a material resolved to another kind, makes the rows again and the chunks
 * follow.
 *
 * **The frame.** `setFrame`'s wind goes into the frame's settings (`FrameInputs.detailWind`, `detailPulse`); the eye
 * and the time are the core's own (the main camera's view row, `FrameSettings.time`), and so is last frame's of each.
 *
 * **A detail stands in its terrain's axes**: the core places an instance by its terrain's matrix (`Terrain.world`,
 * which `terrainRows.ts` writes), so details turn and scale with their terrain. The port's own `setMatrix` (the same
 * node's matrix) makes the rows' boxes. A kind's distance is written as the port hands it, and the core holds the
 * world's metres from the camera to an instance's root against it, as Babylon's shader does.
 *
 * **What it does not do.** `casters` appends nothing: a detail is no drawable of the core's, and the core's shadow
 * maps take the details that cast from table 30 (`details/feed.rs`).
 *
 * **Cost.** A steady frame compares a few numbers a terrain and a kind and allocates nothing.
 */
import { DEFAULT_SLOT, materialSlots, meshesIfLoaded, type MeshData, type ModelMesh, type SurfaceInfo } from "../../../scene/models";
import type { MeshRenderer } from "../../meshRenderer";
import type { DetailChunkBox, DetailFrame, TerrainDetailKind, TerrainDetailsPort, TerrainGrassGeometry } from "../../feature/terrain";
import { MATERIAL, MATERIAL_FLAGS, MESH, MESH_FLAGS, MESH_INDEX_FORMAT_U32, STATUS_OK, SUBMESH, TERRAIN_DETAIL, TERRAIN_DETAIL_FLAGS } from "../abi";
import { coreBuffers } from "../coreBuffers";
import type { CoreHost, FrameCapacities, FrameInputs } from "../CoreHost";
import { BUFFER_USAGE } from "../HostBuffers";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { slotSource, type SlotSource } from "./heldDraws";
import { materialRunsOf, type MaterialRowState } from "./materialRows";
import { fillMesh, meshLayoutWord, meshStreams, meshVertexBytes, vertexLayout, type MeshTangents } from "./meshBytes";
import { sameMeshes } from "./meshLists";
import { DETAIL_SLOT_BYTES, DETAIL_SLOT_WORDS, fillInstances, SlotRanges } from "./terrainDetailSlots";

/** The reference of the plugin's grass clump (`plugins/terrain/runtime/format.ts`' `BUILTIN_GRASS`). */
const BUILTIN_GRASS_MESH = "builtin:grass";
/** The buffer's slots when it is first made, and the most a buffer can have (1 GiB of instances; a device's own limit is under it). */
const FIRST_SLOTS = 4096;
const SLOTS_MOST = 1 << 24;
const IDENTITY: readonly number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** The slots written in one call: what the staging block of the core's memory grows to (64 KiB). */
const PIECE_SLOTS = 1024;
/** The clump's widest reach from its root, in mesh units (`detailDrawing.ts`' grass template). */
const GRASS_RADIUS = 0.25;
const NO_UV_TRANSFORM: readonly number[] = [1, 1, 0, 0];
const NO_PATHS: readonly string[] = [];
const NO_RUN: readonly number[] = [];

/** A run of the one row `handle` names; none for the null handle. */
function one(handle: number): readonly number[] {
  return handle === 0 ? NO_RUN : [handle];
}

/** The built-in grass look: rough, no metal, seen from both sides, lit by the clump's vertex colours. */
const GRASS_SURFACE: SurfaceInfo = Object.freeze<SurfaceInfo>({ name: "Grass", color: [1, 1, 1], opacity: 1, transparent: false, metalness: 0, roughness: 0.8, doubleSided: true, map: null, vertexColors: true });

/**
 * The box of the world's axes around the box `x0, y0, z0` to `x1, y1, z1` as the matrix `m` (column-major) places it,
 * into `out` from `at`: min x, y, z, max x, y, z. Along each of the world's axes, the matrix's place plus the lesser
 * and the greater of each of its axes' two ends.
 */
function worldBox(m: ArrayLike<number>, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, out: Float32Array, at: number): void {
  for (let k = 0; k < 3; k++) {
    const ax = m[k]!, ay = m[4 + k]!, az = m[8 + k]!;
    out[at + k] = m[12 + k]! + Math.min(ax * x0, ax * x1) + Math.min(ay * y0, ay * y1) + Math.min(az * z0, az * z1);
    out[at + 3 + k] = m[12 + k]! + Math.max(ax * x0, ax * x1) + Math.max(ay * y0, ay * y1) + Math.max(az * z0, az * z1);
  }
}

/** The terrain a port's details stand on, as its rows read it (`terrainRows.ts`' terrain). */
export interface DetailTerrain {
  /** Its row of table 28; 0 until the core gave one. */
  readonly row: number;
  /** The row as written last is live. */
  readonly rowLive: boolean;
}

/** One mesh a source draws: its bytes, its rows and its material run. */
interface Part {
  readonly data: MeshData;
  readonly tangents: MeshTangents;
  /** A surface a material row. */
  readonly surfaces: readonly SurfaceInfo[];
  /** Each surface's slot among those a MeshRenderer of the source's mesh has. */
  readonly slots: readonly number[];
  /** Min x, y, z, max x, y, z, mesh units. */
  readonly bounds: Float32Array;
  mesh: number;
  submeshes: number[];
  /** Its bytes: with the device; staged in the core, to commit again; refused once for want of memory. */
  sent: boolean;
  staged: boolean;
  short: boolean;
  /** Its material rows (none until made), and what each resolves to. */
  run: number[];
  readonly paths: string[];
  readonly states: MaterialRowState[];
}

/** What kinds of one mesh and material draw with. */
interface Source {
  readonly key: string;
  readonly mesh: string;
  readonly grass: boolean;
  /** What the slot rule reads of it. */
  readonly slot: SlotSource;
  users: number;
  /** The model's meshes its parts were made of; null: not there yet. */
  meshes: readonly ModelMesh[] | null;
  /** Null until the mesh is there; empty for one that names none. */
  parts: Part[] | null;
  /** Its parts' tallest vertex and widest reach from the root, mesh units. */
  top: number;
  radius: number;
}

interface Kind {
  readonly kind: TerrainDetailKind;
  readonly index: number;
  readonly source: Source;
  readonly chunks: Map<number, Chunk>;
}

/** A chunk of a kind: the plugin's arrays, and its rows and runs of slots, one a part of its source. */
interface Chunk {
  readonly owner: CoreDetails;
  readonly kind: Kind;
  count: number;
  matrices: Float32Array;
  params: Float32Array;
  /** x0, z0, x1, z1, min y, max y, in the terrain's own space. */
  readonly box: Float64Array;
  /** A row of table 30 a part; 0: not given yet. */
  rows: number[];
  /** The first slot of each part's run of `held` slots (an instance a slot); 0: none yet. */
  firsts: number[];
  held: number;
  /** Its instances are to be written; its rows are. */
  dirty: boolean;
  stale: boolean;
  /** How many of its rows were live as written last. */
  live: number;
  /** On the store's list of chunks with something to do. */
  queued: boolean;
  dropped: boolean;
}

/** One terrain's details: the plugin's port. */
class CoreDetails implements TerrainDetailsPort {
  kinds: Kind[] = [];
  visible = true;
  /** The terrain node's matrix, column-major, in render space: what the rows' boxes are made through. */
  readonly world = new Float64Array(IDENTITY);
  /** The terrain's row and whether it was live, as the rows were last written with. */
  private row = 0;
  private live = false;
  private disposed = false;

  constructor(
    private readonly store: TerrainDetailRows,
    readonly terrain: DetailTerrain | null,
  ) {}

  setKinds(kinds: readonly TerrainDetailKind[]): void {
    const store = this.store, before = this.kinds;
    // (the new kinds' sources first: one both lists name keeps its rows)
    this.kinds = this.disposed ? [] : kinds.map((kind, index) => ({ kind, index, source: store.use(kind.mesh, kind.material), chunks: new Map() }));
    for (const k of before) {
      for (const c of k.chunks.values()) store.drop(c);
      k.chunks.clear();
      store.release(k.source);
    }
  }

  setChunk(chunk: number, kind: number, count: number, matrices: Float32Array, params: Float32Array, box: Readonly<DetailChunkBox>): void {
    const k = this.kinds[kind];
    if (!k) return;
    let c = k.chunks.get(chunk);
    if (!(count > 0)) {
      if (!c) return;
      this.store.drop(c);
      k.chunks.delete(chunk);
      return;
    }
    if (!c) {
      c = { owner: this, kind: k, count: 0, matrices, params, box: new Float64Array(6), rows: [], firsts: [], held: 0, dirty: true, stale: true, live: 0, queued: false, dropped: false };
      k.chunks.set(chunk, c);
    }
    c.count = count;
    c.matrices = matrices;
    c.params = params;
    const b = c.box;
    b[0] = box.x0;
    b[1] = box.z0;
    b[2] = box.x1;
    b[3] = box.z1;
    b[4] = box.minY;
    b[5] = box.maxY;
    c.dirty = c.stale = true;
    this.store.touch(c);
  }

  setMatrix(m: ArrayLike<number> | null, offset = 0): void {
    const w = this.world;
    let moved = false;
    for (let i = 0; i < 16; i++) {
      const value = m ? m[offset + i]! : IDENTITY[i]!;
      if (w[i] !== value) {
        w[i] = value;
        moved = true;
      }
    }
    if (moved) this.touchAll(); // the rows' boxes; the instances are in the terrain's own space
  }

  setFrame(frame: Readonly<DetailFrame>): void {
    this.store.heard(frame);
  }

  setVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    this.touchAll();
  }

  /** Nothing: a detail is no drawable of the core's (the file's header). */
  casters(): void {}

  dispose(): void {
    if (this.disposed) return;
    this.setKinds([]);
    this.disposed = true;
    this.store.remove(this);
  }

  /** Whether its rows may be live now. */
  get shows(): boolean {
    return this.visible && this.terrain !== null && this.terrain.row !== 0 && this.terrain.rowLive;
  }

  /** The terrain's row moved or its liveness did: every row follows. */
  follow(): void {
    const t = this.terrain;
    if (t === null || (t.row === this.row && t.rowLive === this.live)) return;
    this.row = t.row;
    this.live = t.rowLive;
    this.touchAll();
  }

  /** Every row is to be written again. */
  touchAll(): void {
    const kinds = this.kinds;
    for (let i = 0; i < kinds.length; i++) {
      for (const c of kinds[i]!.chunks.values()) {
        c.stale = true;
        this.store.touch(c);
      }
    }
  }
}

/** One core's terrain details. See the file's header. */
export class TerrainDetailRows {
  private readonly list: CoreDetails[] = [];
  private readonly sources = new Map<string, Source>();
  private readonly sourceList: Source[] = [];
  /** The chunks with something to do, each once. */
  private queue: Chunk[] = [];
  /** The parts whose bytes the device took and has yet to say it had the memory for (`CoreHost.meshAnswer`). */
  private readonly unheard: Part[] = [];
  // --- the buffer of instances ---
  private buffer = 0;
  private ranges = new SlotRanges(1);
  /** The core's device attach the buffer and the meshes' bytes are of. */
  private attaches: number;
  /** A piece of the buffer on its way: floats, words and bytes of the same memory. */
  private readonly floats = new Float32Array(PIECE_SLOTS * DETAIL_SLOT_WORDS);
  private readonly words = new Uint32Array(this.floats.buffer);
  private readonly bytes = new Uint8Array(this.floats.buffer);
  // --- what the frame hears ---
  private readonly wind = new Float32Array(4);
  private pulse = 0;
  /** The material writer's answers the runs were resolved with. */
  private materials: number;
  private readonly state: MaterialRowState = { kind: 0, flags: 0, alphaCutoff: 0 };
  private readonly said = new Set<string>();
  /** The chunks {@link place} had rows and slots to give in this frame's `write`. */
  private placed = 0;

  constructor(
    private readonly host: CoreHost,
    private readonly grass: TerrainGrassGeometry,
  ) {
    this.attaches = host.deviceAttaches;
    this.materials = materialRunsOf(host).version;
  }

  /** A new terrain's details, on `terrain` (null: none is known, and nothing of them is drawn). */
  create(name: string, terrain: DetailTerrain | null): TerrainDetailsPort {
    if (terrain === null) this.say("unpaired", `the details of the terrain "${name}" were made for a terrain that is none of this core's: the core frame draws none of them.`);
    const details = new CoreDetails(this, terrain);
    this.list.push(details);
    return details;
  }

  remove(details: CoreDetails): void {
    const at = this.list.indexOf(details);
    if (at >= 0) this.list.splice(at, 1);
  }

  /** `setFrame`'s wind (every terrain's details hear the same). */
  heard(frame: Readonly<DetailFrame>): void {
    const w = this.wind;
    w[0] = frame.windX;
    w[1] = frame.windZ;
    w[2] = frame.windStrength;
    w[3] = frame.windTurbulence;
    this.pulse = frame.windPulse;
  }

  touch(chunk: Chunk): void {
    if (chunk.queued || chunk.dropped) return;
    chunk.queued = true;
    this.queue.push(chunk);
  }

  /** A chunk the plugin dropped: its rows and its slots are given back. */
  drop(chunk: Chunk): void {
    if (chunk.dropped) return;
    chunk.dropped = true;
    this.unplace(chunk, 0);
  }

  // --- Sources ------------------------------------------------------------------------------------------------------

  /** The source kinds of `mesh` and `material` draw with, used once more. */
  use(mesh: string, material: string): Source {
    const key = `${mesh}\u0000${material}`;
    let s = this.sources.get(key);
    if (!s) {
      const grass = mesh === BUILTIN_GRASS_MESH;
      // (the clump is no model: the slot rule reads its material alone)
      s = { key, mesh, grass, slot: slotSource({ mesh: grass ? "" : mesh, material, materials: NO_PATHS }), users: 0, meshes: null, parts: null, top: 1e-3, radius: 0 };
      this.sources.set(key, s);
      this.sourceList.push(s);
    }
    s.users++;
    return s;
  }

  release(source: Source): void {
    if (--source.users > 0) return;
    this.unmake(source);
    this.sources.delete(source.key);
    this.sourceList.splice(this.sourceList.indexOf(source), 1);
  }

  /** What `source` draws now: its parts made when its mesh is there, and made again when the model was loaded anew. */
  private resolve(source: Source): void {
    if (source.grass) {
      if (source.parts !== null) return;
      const g = this.grass;
      const data: MeshData = { positions: g.positions, normals: g.normals, uvs: null, colors: g.colors, indices: g.indices, groups: [] };
      source.parts = [this.part(data, null, [GRASS_SURFACE], [0])];
      source.top = Math.max(g.height, 1e-3);
      source.radius = GRASS_RADIUS;
      this.resolveRuns(source);
      return;
    }
    const meshes = meshesIfLoaded(source.mesh);
    if (meshes === null || (source.parts !== null && sameMeshes(meshes, source.meshes))) return; // loading (again: it draws what it has), or the same
    this.remake(source, meshes);
  }

  /** `source`'s parts from the model's `meshes`, its rows of before given back. (Not in `resolve`: a frame's call of that makes no closure.) */
  private remake(source: Source, meshes: readonly ModelMesh[]): void {
    this.unmake(source);
    source.meshes = meshes;
    const slots = materialSlots(meshes);
    const parts: Part[] = [];
    let top = 1e-3, radius = 0;
    for (const src of meshes) {
      if (src.hidden) continue;
      const surfaces = src.surfaces.length ? src.surfaces : [DEFAULT_SLOT];
      const part = this.part(src.data, src.tangents, surfaces, surfaces.map((surface) => Math.max(0, slots.findIndex((slot) => slot.surface === surface))));
      const p = src.data.positions;
      for (let i = 0; i + 2 < p.length; i += 3) radius = Math.max(radius, Math.hypot(p[i]!, p[i + 2]!));
      top = Math.max(top, part.bounds[4]!);
      parts.push(part);
    }
    source.parts = parts;
    source.top = top;
    source.radius = radius;
    this.resolveRuns(source);
    this.touchSource(source, true);
  }

  private part(data: MeshData, tangents: MeshTangents, surfaces: readonly SurfaceInfo[], slots: readonly number[]): Part {
    const bounds = new Float32Array(6), p = data.positions;
    if (p.length >= 3) {
      bounds.fill(Infinity, 0, 3);
      bounds.fill(-Infinity, 3, 6);
    }
    for (let i = 0; i + 2 < p.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        bounds[k] = Math.min(bounds[k]!, p[i + k]!);
        bounds[3 + k] = Math.max(bounds[3 + k]!, p[i + k]!);
      }
    }
    const states = surfaces.map((): MaterialRowState => ({ kind: 0, flags: 0, alphaCutoff: 0 }));
    return { data, tangents, surfaces, slots, bounds, mesh: 0, submeshes: [], sent: false, staged: false, short: false, run: [], paths: surfaces.map(() => ""), states };
  }

  /** What each surface of `source`'s parts resolves to now; true when one changed (its run is let go, to be made again). */
  private resolveRuns(source: Source): boolean {
    const runs = materialRunsOf(this.host), now = this.state;
    let changed = false;
    for (const part of source.parts ?? []) {
      let same = true;
      for (let j = 0; j < part.surfaces.length; j++) {
        const surface = part.surfaces[j]!;
        const path = runs.slotPath(source.slot as MeshRenderer, part.slots[j]!, surface); // (its type names a renderer; it reads what a `SlotSource` has)
        runs.rowState(surface, path, now);
        if (source.grass) now.flags |= MATERIAL_FLAGS.DOUBLE_SIDED; // grass is seen from both sides whatever the material says
        const was = part.states[j]!;
        if (path === part.paths[j] && now.kind === was.kind && now.flags === was.flags && now.alphaCutoff === was.alphaCutoff) continue;
        same = false;
        part.paths[j] = path;
        was.kind = now.kind;
        was.flags = now.flags;
        was.alphaCutoff = now.alphaCutoff;
      }
      if (same) continue;
      changed = true;
      this.freeRun(part);
    }
    return changed;
  }

  private freeRun(part: Part): void {
    if (part.run.length === 0) return;
    materialRunsOf(this.host).runFreed(part.run);
    for (let i = 0; i < part.run.length; i++) this.host.free(MATERIAL.id, part.run[i]!);
    part.run = [];
  }

  /** `source`'s rows are given back: its meshes, their bytes and its material rows. */
  private unmake(source: Source): void {
    const host = this.host;
    for (const part of source.parts ?? []) {
      this.freeRun(part);
      if (part.mesh !== 0) {
        host.meshFree(part.mesh);
        host.free(MESH.id, part.mesh);
        for (let i = 0; i < part.submeshes.length; i++) host.free(SUBMESH.id, part.submeshes[i]!);
      }
      part.mesh = 0;
      part.submeshes = [];
      const at = this.unheard.indexOf(part);
      if (at >= 0) this.unheard.splice(at, 1);
    }
    source.parts = null;
    source.meshes = null;
  }

  /**
   * Every chunk drawn with `source` writes its rows again (they hold the mesh's height and its material run); with
   * `slots`, its instances too (they name their rows).
   */
  private touchSource(source: Source, slots: boolean): void {
    const list = this.list;
    for (let i = 0; i < list.length; i++) {
      const kinds = list[i]!.kinds;
      for (let k = 0; k < kinds.length; k++) {
        if (kinds[k]!.source !== source) continue;
        for (const c of kinds[k]!.chunks.values()) {
          if (slots) c.dirty = true;
          c.stale = true;
          this.touch(c);
        }
      }
    }
  }

  /** The rows of `source`'s parts still to be made, and the bytes still to be handed over; true when one became ready. */
  private make(source: Source): boolean {
    const parts = source.parts;
    if (parts === null) return false;
    const host = this.host, w = host.meshes;
    let ready = false;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (part.mesh !== 0 && part.sent && part.run.length > 0) continue;
      if (part.mesh === 0) {
        const data = part.data, groups = data.groups, count = Math.max(1, groups.length);
        const handle = host.alloc(MESH.id);
        const run = handle === 0 ? NO_RUN : count === 1 ? one(host.alloc(SUBMESH.id)) : host.allocRun(SUBMESH.id, count);
        if (run.length < count) {
          if (handle !== 0) host.free(MESH.id, handle);
          continue;
        }
        part.mesh = handle;
        part.submeshes = [...run];
        const lastSlot = part.surfaces.length - 1;
        if (groups.length) for (let g = 0; g < count; g++) w.writeSubmesh(part.submeshes[g]!, groups[g]!.start, groups[g]!.count, Math.min(groups[g]!.materialIndex, lastSlot), 0);
        else w.writeSubmesh(part.submeshes[0]!, 0, data.indices.length, 0, 0);
        w.writeMesh(handle, MESH_FLAGS.LIVE, vertexLayout(data), MESH_INDEX_FORMAT_U32, data.positions.length / 3, data.indices.length, part.bounds, part.submeshes[0]! & HANDLE_INDEX_MASK, count, meshStreams(data, part.tangents));
        part.sent = part.staged = part.short = false;
      }
      if (!part.sent && (part.sent = this.send(part))) ready = true;
      if (part.run.length === 0) {
        const n = part.surfaces.length;
        const rows = n === 1 ? one(host.alloc(MATERIAL.id)) : host.allocRun(MATERIAL.id, n);
        if (rows.length < n) continue;
        part.run = [...rows];
        for (let j = 0; j < n; j++) {
          const s = part.states[j]!;
          w.writeMaterial(part.run[j]!, s.kind, s.flags, s.alphaCutoff, 0, NO_UV_TRANSFORM, 1);
        }
        materialRunsOf(host).runMade(part.run, part.surfaces, part.paths); // the surface columns of the same rows
        ready = true;
      }
    }
    return ready;
  }

  /** Hands `part`'s bytes to the core, as `worldRows.ts` hands a model mesh's (`meshBytes.ts`' layout). */
  private send(part: Part): boolean {
    const host = this.host;
    if (!part.staged) {
      const data = part.data, tangents = part.tangents;
      const vertexBytes = meshVertexBytes(data, tangents), indexBytes = data.indices.length * 4;
      if (vertexBytes === 0 || indexBytes === 0) return true; // nothing to draw: nothing to hand over
      const at = host.meshAlloc(part.mesh, vertexBytes, indexBytes, meshLayoutWord(data, tangents));
      if (at === 0) return false;
      const buffer = host.buffer();
      fillMesh(data, new Float32Array(buffer, at, vertexBytes / 4), tangents);
      new Uint32Array(buffer, at + Math.ceil(vertexBytes / 4) * 4, data.indices.length).set(data.indices);
    }
    const taken = host.meshCommit(part.mesh), waits = taken && host.meshWaits;
    part.staged = !taken || (waits && part.short);
    if (part.staged) return false;
    part.short = false;
    if (waits) this.unheard.push(part);
    return true;
  }

  /** What the device said since of the bytes it took (`CoreHost.meshAnswer`): a part it had no memory for is sent again. */
  private hear(): void {
    const list = this.unheard;
    let kept = 0;
    for (let i = 0; i < list.length; i++) {
      const part = list[i]!;
      if (part.mesh === 0) continue;
      const answer = this.host.meshAnswer(part.mesh);
      if (answer === "waits") list[kept++] = part;
      if (answer === "waits" || answer === "taken") continue;
      part.sent = false;
      part.short = true;
      part.staged = answer === "refused";
    }
    list.length = kept;
  }

  // --- The frame ----------------------------------------------------------------------------------------------------

  /** Before `frame_begin`: what the kinds draw now, room for their rows, and the wind. */
  prepare(capacities: FrameCapacities, settings: FrameInputs): void {
    const sources = this.sourceList;
    if (sources.length === 0) return;
    const runs = materialRunsOf(this.host);
    const resolveAgain = runs.version !== this.materials;
    this.materials = runs.version;
    let meshes = 0, submeshes = 0, materials = 0;
    for (let i = 0; i < sources.length; i++) {
      const s = sources[i]!;
      this.resolve(s);
      if (resolveAgain && this.resolveRuns(s)) this.touchSource(s, false);
      const parts = s.parts;
      if (parts === null) continue;
      meshes += parts.length;
      for (let k = 0; k < parts.length; k++) {
        submeshes += Math.max(1, parts[k]!.data.groups.length);
        materials += parts[k]!.surfaces.length;
      }
    }
    let rows = 0;
    const list = this.list;
    for (let i = 0; i < list.length; i++) {
      const kinds = list[i]!.kinds;
      for (let k = 0; k < kinds.length; k++) rows += kinds[k]!.chunks.size * (kinds[k]!.source.parts?.length ?? 0);
    }
    // (after the World's rows, whose lines take the largest of what is asked: these rows are beside theirs)
    capacities.meshes += meshes;
    capacities.submeshes += submeshes;
    capacities.materials += materials;
    capacities.terrainDetails = Math.max(capacities.terrainDetails ?? 0, rows);
    // (a table on demand has no row, whatever the capacities say, until it is asked for once: a World's first chunks)
    if (this.host.room(TERRAIN_DETAIL.id) === 0) this.host.reserve(TERRAIN_DETAIL.id, Math.max(1, rows));
    settings.detailWind = this.wind;
    settings.detailPulse = this.pulse;
  }

  /** Between `frame_begin` and `plan`: the meshes, the material rows, the instances and the rows that changed. */
  write(): void {
    const host = this.host, sources = this.sourceList;
    if (sources.length === 0 && this.queue.length === 0) return;
    if (host.deviceAttaches !== this.attaches) {
      this.attaches = host.deviceAttaches;
      this.again();
    }
    if (this.unheard.length > 0) this.hear();
    for (let i = 0; i < sources.length; i++) if (this.make(sources[i]!)) this.touchSource(sources[i]!, false);
    const list = this.list;
    for (let i = 0; i < list.length; i++) list[i]!.follow();
    if (this.queue.length === 0) return;

    // Rows and runs of slots first: a buffer too small is made again once, for all of them.
    this.placed = 0;
    let lacking = 0;
    for (let i = 0; i < this.queue.length; i++) lacking += this.place(this.queue[i]!);
    if (lacking > 0 || (this.buffer === 0 && this.placed > 0)) {
      this.room(lacking);
      // (the list may have grown: a new buffer lists every chunk)
      for (let i = 0; i < this.queue.length; i++) this.place(this.queue[i]!);
    }
    // Then the instances and the rows; a chunk that still waits (its mesh, a row, the buffer) stays listed.
    const queue = this.queue;
    let kept = 0;
    for (let i = 0; i < queue.length; i++) {
      const c = queue[i]!;
      if (!c.dropped && !this.flush(c)) queue[kept++] = c;
      else c.queued = false;
    }
    queue.length = kept;
  }

  /** The core is on another device: the buffer went with the old one, and every mesh's bytes are handed over again. */
  private again(): void {
    this.buffer = 0;
    this.unheard.length = 0;
    for (const s of this.sourceList) {
      for (const part of s.parts ?? []) part.sent = part.staged = part.short = false;
      this.touchSource(s, true);
    }
  }

  /** Gives `chunk` its rows and its runs of slots; the slots it could not be given. */
  private place(chunk: Chunk): number {
    if (chunk.dropped) return 0;
    const parts = chunk.kind.source.parts;
    if (parts === null || parts.length === 0) return 0; // its mesh is not there yet, or names none
    this.placed++;
    const n = parts.length, want = chunk.count; // an instance a slot
    if (chunk.held !== want || chunk.firsts.length !== n) this.unplace(chunk, n);
    chunk.held = want;
    const host = this.host;
    let lacking = 0, short = 0;
    for (let p = 0; p < n; p++) {
      if (!chunk.rows[p]) {
        // (a slot names its row: a row given now has its instances written)
        if ((chunk.rows[p] = host.room(TERRAIN_DETAIL.id) === 0 ? 0 : host.alloc(TERRAIN_DETAIL.id)) === 0) short++;
        else chunk.dirty = chunk.stale = true;
      }
      if (!chunk.firsts[p]) {
        if ((chunk.firsts[p] = this.ranges.alloc(want)) === 0) lacking += want;
        else chunk.dirty = chunk.stale = true;
      }
    }
    if (short > 0) host.reserve(TERRAIN_DETAIL.id, short); // (more chunks in one write than there was room for: the rest's rows are the next frame's)
    return lacking;
  }

  /** Gives back `chunk`'s runs of slots, and its rows past the first `keep` (the core frees a row at the frame's plan: it draws no more). */
  private unplace(chunk: Chunk, keep: number): void {
    for (let p = 0; p < chunk.firsts.length; p++) if (chunk.firsts[p]! !== 0) this.ranges.free(chunk.firsts[p]!, chunk.held);
    chunk.firsts.length = 0;
    chunk.held = 0;
    for (let p = keep; p < chunk.rows.length; p++) if (chunk.rows[p]) this.host.free(TERRAIN_DETAIL.id, chunk.rows[p]!);
    if (chunk.rows.length > keep) chunk.rows.length = keep;
    chunk.dirty = chunk.stale = true;
  }

  /**
   * A buffer with room for `lacking` slots more than the runs handed out: made when there is none (the first chunk, the
   * device replaced) or the one there is full. Every chunk is written again, at the slots it has.
   */
  private room(lacking: number): void {
    const ranges = this.ranges, buffers = coreBuffers(this.host);
    let slots = Math.max(ranges.slots, FIRST_SLOTS);
    // (a run needs its slots next to each other, and the free ones may be in pieces: the new slots alone hold what lacks)
    while (slots < SLOTS_MOST && slots - ranges.slots < lacking) slots *= 2;
    const limit = this.host.deviceLimit("maxStorageBufferBindingSize");
    if (limit > 0) slots = Math.min(slots, Math.floor(limit / DETAIL_SLOT_BYTES));
    slots = Math.max(Math.min(slots, SLOTS_MOST), ranges.slots);
    if (lacking > 0 && slots <= ranges.slots) {
      this.say("full", `the terrain details hold more instances than one buffer of this device can (${ranges.slots} slots): the chunks past it are not drawn.`);
      if (this.buffer !== 0) return;
    }
    const buffer = buffers.alloc(slots * DETAIL_SLOT_BYTES, BUFFER_USAGE.STORAGE | BUFFER_USAGE.COPY_SRC | BUFFER_USAGE.COPY_DST);
    if (buffer === 0) return; // no device yet, or no memory now: asked again the next frame, drawn with what there is
    if (this.buffer !== 0) buffers.free(this.buffer);
    this.buffer = buffer;
    ranges.grow(slots);
    const list = this.list;
    for (let i = 0; i < list.length; i++) {
      const kinds = list[i]!.kinds;
      for (let k = 0; k < kinds.length; k++) {
        for (const c of kinds[k]!.chunks.values()) {
          c.dirty = c.stale = true;
          this.touch(c);
        }
      }
    }
  }

  /** Writes what `chunk` still has to: its instances, then its rows. True when it has nothing more to do. */
  private flush(chunk: Chunk): boolean {
    const parts = chunk.kind.source.parts;
    if (parts === null) return false;
    const n = parts.length;
    if (n === 0) return true; // a mesh reference that names none: nothing to draw
    let placed = this.buffer !== 0 && chunk.firsts.length === n;
    for (let p = 0; p < n && placed; p++) placed = chunk.rows[p]! !== 0 && chunk.firsts[p]! !== 0;
    // (Whatever marks a chunk dirty marks it stale too: the core copies the slots of the rows written in a frame, so
    // instances written without their row would stay off the device.)
    if (placed && chunk.dirty && this.sendSlots(chunk, n)) chunk.dirty = false;
    const written = placed && !chunk.dirty;
    // How many of its rows are live: the rows are written when that changed, or when something of theirs did.
    let live = 0;
    if (written && chunk.owner.shows) for (let p = 0; p < n; p++) if (parts[p]!.sent && parts[p]!.run.length > 0) live++;
    if (chunk.stale || live !== chunk.live) {
      for (let p = 0; p < n; p++) if (chunk.rows[p]) this.row(chunk, p, parts[p]!, written && parts[p]!.sent && parts[p]!.run.length > 0);
      chunk.stale = false;
      chunk.live = live;
    }
    // (a chunk whose terrain does not show waits for nothing: `follow` lists it again)
    return live === n || !chunk.owner.shows;
  }

  /** `chunk`'s instances into each of its runs of slots, each naming its row; false when the core did not take them all. */
  private sendSlots(chunk: Chunk, parts: number): boolean {
    const buffers = coreBuffers(this.host), floats = this.floats, words = this.words;
    for (let p = 0; p < parts; p++) {
      const row = chunk.rows[p]! & HANDLE_INDEX_MASK;
      for (let done = 0, slot = chunk.firsts[p]!; done < chunk.count; ) {
        const count = Math.min(chunk.count - done, PIECE_SLOTS);
        fillInstances(floats, words, 0, chunk.matrices, chunk.params, done, count, row);
        if (buffers.write(this.buffer, slot * DETAIL_SLOT_BYTES, this.bytes.subarray(0, count * DETAIL_SLOT_BYTES)) !== STATUS_OK) return false;
        slot += count;
        done += count;
      }
    }
    return true;
  }

  /** Row `p` of `chunk`, whole. */
  private row(chunk: Chunk, p: number, part: Part, live: boolean): void {
    const host = this.host, handle = chunk.rows[p]!;
    const row = host.meshes.markWritten(TERRAIN_DETAIL, handle);
    if (row === 0) return;
    const t = host.table(TERRAIN_DETAIL);
    const owner = chunk.owner, kind = chunk.kind.kind, source = chunk.kind.source;
    // The clump's normals are bent towards up, to light a blade alike from both its sides: never turned round (K77).
    const kept = source.grass ? TERRAIN_DETAIL_FLAGS.KEEPS_NORMALS : 0;
    t.flags[row] = live && owner.shows ? TERRAIN_DETAIL_FLAGS.LIVE | (kind.castShadows ? TERRAIN_DETAIL_FLAGS.CASTS : 0) | kept : 0;
    t.terrain[row] = owner.terrain?.row ?? 0;
    // The chunk's box grown by what an instance reaches when tilted or swaying (`detailDrawing.ts`' `upload`), in the
    // terrain's own space; then the world's box of its eight corners through the terrain's matrix.
    const b = chunk.box, scale = kind.maxScale, reach = (source.radius + source.top) * scale;
    worldBox(owner.world, b[0]! - reach, b[4]! - reach, b[1]! - reach, b[2]! + reach, b[5]! + source.top * scale + reach, b[3]! + reach, t.bounds, row * 6);
    t.distance[row] = kind.distance;
    t.mesh[row] = part.mesh;
    t.material[row] = part.run.length > 0 ? part.run[0]! : 0;
    t.materialCount[row] = part.run.length;
    for (let k = 0; k < 3; k++) {
      t.healthy[row * 4 + k] = kind.healthy[k]!;
      t.dry[row * 4 + k] = kind.dry[k]!;
    }
    t.healthy[row * 4 + 3] = t.dry[row * 4 + 3] = 0;
    // the row's own columns of revision 13 (a head slot held the three of the kind, `healthy`'s spare lane the first)
    t.firstInstance[row] = chunk.firsts[p]!;
    t.sway[row] = Math.min(Math.max(kind.wind, 0), 1);
    t.density[row] = kind.density;
    t.meshHeight[row] = source.top;
    t.instanceCount[row] = chunk.count;
    t.instances[row] = this.buffer;
    t.kind[row] = chunk.kind.index;
  }

  private say(key: string, text: string): void {
    if (this.said.has(key)) return;
    this.said.add(key);
    console.warn(`[myco] ${text}`);
  }
}
