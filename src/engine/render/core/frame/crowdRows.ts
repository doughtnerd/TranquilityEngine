/**
 * @internal A World's crowds on the core frame (task D8c′; ADR 0786 §4.3 to §4.6; ruling R125): the port the crowds
 * plugin writes (`crowdFramesOf(world)`, `render/crowds/frames.ts`) as rows of the core's crowd archetype table (26)
 * and crowd agent list (27), and the archetypes' bakes as one host buffer (`crowdBake.ts`), as
 * `render/babylon/crowdDraws.ts` makes them into carriers. Owned by `worldRows.ts`. The core makes the palettes, culls
 * each view and shadow map and draws every tier (`render-core/src/crowds/`).
 *
 * **Agents.** `CrowdAgentTable` (the one Babylon's path uses) puts every crowd's rows into one table in this frame's
 * render space, with global archetype and clip numbers, hiding what has no bake yet; its rows are copied into the list
 * each frame. The history of a row (motion vectors, the far tier's half rate) is the core's.
 *
 * **Bakes.** A model's `.crowdclips`, `.crowdvat` and `.crowdimpostor` (the paths its frame names) and its meshes load
 * when a crowd first draws it. Each time a crowd starts or stops, or a bake arrives, the whole bake is encoded again
 * and given to the core in a new buffer, which the rows name **from the next frame on**: the core plans a frame's draws
 * from the buffers it was given the frame before. In the frame between, the rows of the frame before are drawn again,
 * so running crowds do not blink; then every row is `NEW` once (its number may be another agent's, its clips' another's).
 * A replaced device loses the buffer: it is encoded and given again.
 *
 * **Loaded again** (H7). A model whose file or import settings changed, and a bake whose file did (`Assets.onChanged`: a
 * crowd baked again, or for the first time while it runs), go the same way: once loaded, the whole bake is encoded with
 * them, and its rows and the model's new materials come in one frame. Until then the crowd draws what it did, as it does
 * where a new file cannot be read (said once; a tier whose file is gone is no longer drawn). A bake's three files are
 * read once all were heard of, or {@link QUIET_FRAMES} frames after the last word of one, and taken up only together
 * (H8, `crowdBakeFiles.ts`).
 *
 * **No room** (H10). The new bake is given beside the old. Where the core refuses it and the old one can no longer be
 * drawn (its rows are another layout's), the old one is freed for it: the crowds are hidden for a frame or two. Refused
 * with none left to free, they stay hidden until there is room, asked for each frame, and that is said once.
 *
 * **Materials.** An archetype draws with one material: the first its model's skinned meshes draw with, resolved as
 * Babylon's path does (the asset the model's import settings map its name to, once it gives a material, else the model's
 * own). A model whose
 * meshes draw with more is said once, by name. Its cards draw with a surface of their own: the impostor's colour atlas,
 * cut out at half coverage, rough and two-sided (`crowdDraws.ts`' `impostorMaterial`). A material's vertex code (a
 * graph's Vertex Offset, a plugin's vertex slot) runs for the varyings it writes and moves nothing of a crowd, in view
 * or in shadow (R132, the core's `tier_hooks`): said once, by the material's name.
 *
 * **Back to the crowds:** the render origin the rows are taken in, and the main view's test, by which they spawn agents
 * out of sight.
 *
 * **Not here:** the crossfade byte of a row (`look`'s top one), which Babylon's path does not read either.
 *
 * A World with no crowd costs one map look-up a frame. A steady frame with crowds copies the rows and allocates nothing.
 */
import type { World } from "../../../core/World";
import type { CrowdImpostor } from "../../../models/crowd/impostor";
import { Assets, normalizeAssetPath } from "../../../scene/Assets";
import { DEFAULT_SLOT, loadMeshes, meshesIfLoaded, type ModelMesh, type SurfaceInfo } from "../../../scene/models";
import { CrowdAgentTable, type CrowdBakes } from "../../crowds/agents";
import { crowdFramesOf, type CrowdFrameArchetype, type CrowdFrames, type CrowdViewTest } from "../../crowds/frames";
import { AGENT_FLAGS, AGENT_WORDS } from "../../crowds/layout";
import type { MeshRenderer } from "../../meshRenderer";
import { CROWD_AGENT, CROWD_ARCHETYPE, CROWD_ARCHETYPE_FLAGS, MATERIAL, STATUS_OK, VIEW, VIEW_FLAGS } from "../abi";
import { coreBuffers } from "../coreBuffers";
import type { CoreHost, FrameCapacities, FrameInputs } from "../CoreHost";
import { BUFFER_USAGE } from "../HostBuffers";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { crowdParts, crowdSurfaces, encodeCrowdBake, type EncodedCrowdBake } from "./crowdBake";
import { readCrowdBakes } from "./crowdBakeFiles";
import { slotSource } from "./heldDraws";
import { materialRunsOf, type MaterialRowState } from "./materialRows";
import { sameMeshes } from "./meshLists";
import { shaderRegistry } from "./shaderRegistry";

/** The agent rows a frame may hold, every crowd's capacity together (`crowds/plan.rs`' `AGENTS_MOST`). */
export const CROWD_AGENTS_MOST = 65_536;
/** The largest bake (`exports/buffers.rs`' `HOST_BUFFER_BYTES_MOST`), and the most bytes one write stages. */
const BAKE_BYTES_MOST = 64 << 20;
const WRITE_BYTES_MOST = 4 << 20;
/** An agent's height, its least radius, and tier 1's LOD1 distance, metres (as `babylon/crowdDraws.ts`). */
const AGENT_HEIGHT = 1.9;
const LEAST_RADIUS = 0.3;
const LOD1_DISTANCE = 15;
/** `CrowdArchetype.meshes`' slots, and a view's planes' floats. */
const MESH_SLOTS = 5;
const PLANES = 24;
/** Every file of a bake heard of (`Model.heard`), and the frames with no word of one after which fewer are read. */
const ALL_FILES = 7;
const QUIET_FRAMES = 15;
const NEW_BIT = (AGENT_FLAGS.NEW << 16) >>> 0;
const NO_UV_TRANSFORM: readonly number[] = [1, 1, 0, 0];
const NO_PATHS: readonly string[] = [];

/** One material row of its own: the surface and path it is of, its draw columns, its handle (0: not made yet). */
interface OwnMaterial {
  readonly surface: SurfaceInfo;
  path: string;
  readonly state: MaterialRowState;
  handle: number;
  /** The row's words of code as last looked at (`told`): shader, features, shading model. */
  readonly code: Uint32Array;
}

/** A model the crowds draw. */
interface Model {
  readonly model: string;
  /** The files its bakes are read from: palettes, vertex animation, impostor. */
  readonly files: readonly [palettes: string, vat: string, impostor: string];
  /** The latest reading of its bakes, by number: an earlier one's answer is not listened to. */
  reading: number;
  /** The files heard of since the bake read last, a bit each: the clips begin a bake, so they clear the others'. */
  heard: number;
  /** A file was heard of and not read since, and the frames since the last word of one. */
  due: boolean;
  quiet: number;
  /** The bakes read last, and those the table has. */
  read: CrowdBakes | null;
  bakes: CrowdBakes | null;
  /** The meshes the table's bakes are drawn with; null until both are there. */
  meshes: readonly ModelMesh[] | null;
  /** Its materials are to be made again with the bake of the table's layout. */
  renewed: boolean;
  material: OwnMaterial | null;
  card: OwnMaterial | null;
}

/** A bake given to the core, and the layout of the agent table it is of. */
interface Given {
  readonly buffer: number;
  readonly layout: number;
  readonly meshes: readonly Uint32Array[];
  readonly archetypes: readonly CrowdFrameArchetype[];
}

/** See the file's header. One a World's rows. */
export class CrowdRows {
  private frames: CrowdFrames | null = null;
  /** Made with the first crowd (its rows are a few MiB). */
  private table: CrowdAgentTable | null = null;
  private readonly models = new Map<string, Model>();
  /** The same models, for the frame's walks (a Map's iterator allocates). */
  private readonly list: Model[] = [];
  private readonly names: string[] = [];
  /** The archetype rows, one an archetype of the table; kept while the World's, so a layout reuses them. */
  private readonly rows: number[] = [];
  private live: Given | null = null;
  private next: Given | null = null;
  /** The bake encoded for the table's layout and not taken by the core yet, and the layout nothing draws in. */
  private encoded: { readonly layout: number; readonly bake: EncodedCrowdBake } | null = null;
  private empty = -1;
  /** The layout whose bake the core last refused; -1 for none. */
  private refused = -1;
  /** The archetype rows are to be written again. */
  private stale = false;
  /** This frame's agents: of the table's rows now or of the frame before (`drawn`), all `NEW`, and how many. */
  private count = 0;
  private before = false;
  private fresh = false;
  /** The layout and count of the table's rows as last written, and the origin they are in. */
  private lastLayout = -1;
  private lastCount = 0;
  private readonly origin = new Float64Array(3);
  private attaches: number;
  private materials = -1;
  private readonly state: MaterialRowState = { kind: 0, flags: 0, alphaCutoff: 0 };
  private readonly said = new Set<string>();
  /** Ends listening for changed files (`Assets.onChanged`), while there is a crowd. */
  private unheard: (() => void) | null = null;
  // (apart from `sync`: a closure there would cost every frame an object)
  private readonly fileChanged = (path: string): void => {
    for (const m of this.list) {
      const file = m.files.indexOf(path);
      if (file < 0) continue;
      m.heard = file === 0 ? 1 : m.heard | (1 << file);
      m.due = true;
      m.quiet = 0;
      m.reading++; // (what is being read is of before)
    }
  };
  /** The main view's planes (origin-relative), and the test the crowds read (§4.3). */
  private readonly planes = new Float32Array(PLANES);
  private readonly viewTest: CrowdViewTest;

  constructor(private readonly host: CoreHost) {
    this.attaches = host.deviceAttaches;
    const planes = this.planes, origin = this.origin;
    this.viewTest = {
      inView(x: number, y: number, z: number): boolean {
        const px = x - origin[0]!, py = y - origin[1]!, pz = z - origin[2]!;
        for (let i = 0; i < PLANES; i += 4) if (planes[i]! * px + planes[i + 1]! * py + planes[i + 2]! * pz + planes[i + 3]! < 0) return false;
        return true;
      },
    };
  }

  /** The World's crowds as they started or stopped since the last call, and the bakes and meshes that arrived, or arrived anew. */
  sync(world: World): void {
    const frames = crowdFramesOf(world);
    if (frames !== this.frames) {
      this.release();
      this.frames = frames;
    }
    if (frames.list.length === 0) {
      if (this.table !== null) this.release();
      this.frames = frames;
      return;
    }
    const table = (this.table ??= new CrowdAgentTable(CROWD_AGENTS_MOST));
    this.unheard ??= Assets.onChanged(this.fileChanged);
    if (table.syncFrames(frames)) this.follow(table, frames);
    const list = this.list;
    for (let i = 0; i < list.length; i++) {
      const m = list[i]!;
      if (m.due && (m.heard === ALL_FILES || ++m.quiet > QUIET_FRAMES)) this.read(m);
      if (m.read === null) continue;
      // (asked each frame: it is what loads a model again whose file changed)
      const meshes = meshesIfLoaded(m.model);
      if (meshes === null || meshes.length === 0 || (m.read === m.bakes && m.meshes !== null && sameMeshes(meshes, m.meshes))) continue;
      const first = m.meshes === null;
      m.meshes = meshes;
      m.bakes = m.read;
      if (first) this.materialsOf(m);
      else m.renewed = true;
      table.setBakes(m.model, m.bakes);
    }
  }

  /**
   * The draws one list of a pass makes of this frame's crowds at most (after {@link prepare}; `listRoom.ts`): a bin for
   * each level of detail of each archetype, drawn once a list. The core draws 1,024 over every view (`crowds/plan.rs`'
   * `BINS_MOST`) and says what it left out past them.
   */
  get bins(): number {
    return this.count === 0 ? 0 : this.table!.archetypes.length * MESH_SLOTS;
  }

  /** Before `frame_begin`, after the World's other rows: this frame's agents, and room for the rows. */
  prepare(capacities: FrameCapacities, settings: FrameInputs): void {
    const table = this.table, frames = this.frames;
    this.count = 0;
    if (table === null || frames === null) return;
    const o = this.origin, to = settings.renderOrigin;
    const moved = o[0] !== to[0] || o[1] !== to[1] || o[2] !== to[2];
    for (let k = 0; k < 3; k++) o[k] = frames.origin[k] = to[k]!;
    const count = table.write(frames, o);
    if (this.host.deviceAttaches !== this.attaches) {
      this.attaches = this.host.deviceAttaches;
      this.live = this.next = null; // their buffers went with the device
    }
    this.fresh = false;
    if (this.next !== null) {
      if (this.live !== null) coreBuffers(this.host).free(this.live.buffer);
      this.live = this.next;
      this.next = null;
      this.stale = this.fresh = true;
    }
    const layout = table.layoutVersion;
    if (this.live !== null) {
      if (this.live.layout === layout) {
        this.renew();
        this.before = false;
        this.count = count;
      } else if (this.live.layout === this.lastLayout && !moved) {
        this.before = true;
        this.count = this.lastCount;
      } else if (this.refused === layout) {
        coreBuffers(this.host).free(this.live.buffer); // drawn no more: room for the one refused beside it
        this.live = null;
      }
    }
    this.lastLayout = layout;
    this.lastCount = count;
    this.resolveMaterials();

    settings.crowdAgentCount = this.count;
    capacities.crowdAgents = Math.max(capacities.crowdAgents ?? 0, this.count);
    capacities.crowdArchetypes = Math.max(capacities.crowdArchetypes ?? 0, table.archetypes.length);
    const list = this.list;
    for (let i = 0; i < list.length; i++) capacities.materials += (list[i]!.material === null ? 0 : 1) + (list[i]!.card === null ? 0 : 1);
  }

  /** Between `frame_begin` and `plan`, after the views were planned (`planned` rows): the rows written. */
  write(planned: number): void {
    const table = this.table, frames = this.frames;
    if (table === null || frames === null) return;
    this.watch(frames, planned);
    const list = this.list;
    for (let i = 0; i < list.length; i++) {
      const { model, material, card } = list[i]!;
      this.make(material);
      this.make(card);
      this.tell(model, material);
      this.tell(model, card);
    }
    if (this.stale) this.stale = !this.writeArchetypes();
    if (this.count > 0) this.writeAgents(table);
    // apart from `give`, whose closure would cost every frame an object
    const layout = table.layoutVersion;
    if (this.next === null && this.live?.layout !== layout && this.empty !== layout) this.give(table, layout);
  }

  /** Every row and buffer given back (the World goes, or its last crowd stopped). */
  release(): void {
    const host = this.host;
    if (this.live !== null) coreBuffers(host).free(this.live.buffer);
    if (this.next !== null) coreBuffers(host).free(this.next.buffer);
    for (const row of this.rows) if (row !== 0) host.free(CROWD_ARCHETYPE.id, row);
    for (const m of this.list) {
      this.drop(m.material);
      this.drop(m.card);
    }
    this.forget();
  }

  /** Everything forgotten without a call (the core's rows went with it). */
  forget(): void {
    if (this.frames !== null) this.frames.view = null;
    this.unheard?.();
    this.unheard = null;
    this.frames = this.table = this.live = this.next = this.encoded = null;
    this.models.clear();
    this.rows.length = this.list.length = 0;
    this.count = this.lastCount = 0;
    this.lastLayout = this.empty = this.refused = this.materials = -1;
    this.stale = false;
  }

  // --- Models -------------------------------------------------------------------------------------------------------

  /** The crowds changed: the models no longer drawn are let go, the new ones start loading. */
  private follow(table: CrowdAgentTable, frames: CrowdFrames): void {
    const names = table.models(this.names);
    for (const m of [...this.list]) {
      if (names.includes(m.model)) continue;
      this.drop(m.material);
      this.drop(m.card);
      this.models.delete(m.model);
      this.list.splice(this.list.indexOf(m), 1);
      table.setBakes(m.model, null);
    }
    const rows = table.archetypes.length - this.rows.length;
    if (rows > 0) this.host.reserve(CROWD_ARCHETYPE.id, rows); // the table has no rows until it is asked for some
    for (const e of table.archetypes) if (!this.models.has(e.source.model)) this.load(e.source);
    let room = 0;
    for (const f of frames.list) room += f.capacity;
    if (room > CROWD_AGENTS_MOST) this.say(`the running crowds hold ${room} agents; the first ${CROWD_AGENTS_MOST} rows are drawn`);
  }

  private load(a: CrowdFrameArchetype): void {
    const files = [a.palettes, a.vat, a.impostor].map(normalizeAssetPath) as [string, string, string];
    const m: Model = { model: a.model, files, reading: 0, heard: 0, quiet: 0, due: false, read: null, bakes: null, meshes: null, renewed: false, material: null, card: null };
    this.models.set(a.model, m);
    this.list.push(m);
    void loadMeshes(a.model).catch(() => undefined);
    this.read(m);
  }

  /**
   * Reads `m`'s bake from its files, for {@link sync} to take once whole. Where it cannot be read or is not whole, the
   * bake it has stays, and that is said; the next word of one of its files reads it again.
   */
  private read(m: Model): void {
    const reading = ++m.reading, held = m.read;
    m.due = false;
    void readCrowdBakes(m.files, held, m.heard === ALL_FILES).then(
      ({ bakes, left }) => {
        if (m.reading !== reading) return;
        m.heard = 0;
        m.read = bakes;
        for (const what of left) this.say(`${m.model}: ${what}`);
      },
      (e: unknown) => {
        if (m.reading !== reading) return;
        const why = (e as Error).message ?? e;
        this.say(held === null ? `${m.model} has no baked clips (${why}); run Bake crowd on its crowd set` : `${m.model} draws the bake it had: ${why}`);
      },
    );
  }

  /** The bake of the table's layout is drawn from now on: each model that came anew in it takes its new materials. */
  private renew(): void {
    const list = this.list;
    for (let i = 0; i < list.length; i++) {
      const m = list[i]!;
      if (!m.renewed) continue;
      m.renewed = false;
      this.drop(m.material);
      this.drop(m.card);
      this.materialsOf(m);
    }
  }

  // --- Materials ----------------------------------------------------------------------------------------------------

  /** The materials `m`'s agents and cards draw with (their rows are made in `write`). */
  private materialsOf(m: Model): void {
    const surfaces = crowdSurfaces(crowdParts(m.meshes!));
    if (surfaces.length > 1) this.say(`${m.model} draws with ${surfaces.length} materials; its crowd draws with the first alone, "${surfaces[0]!.name}"`);
    m.material = this.own(m.model, surfaces[0] ?? DEFAULT_SLOT);
    const card = m.bakes!.impostor;
    m.card = card === null ? null : this.own("", cardSurface(card));
  }

  private own(model: string, surface: SurfaceInfo): OwnMaterial {
    const own: OwnMaterial = { surface, path: this.pathOf(surface, model), state: { kind: 0, flags: 0, alphaCutoff: 0 }, handle: 0, code: new Uint32Array(4) };
    materialRunsOf(this.host).rowState(surface, own.path, own.state);
    return own;
  }

  /** The material `surface` of `model` ("": of none) draws with, by the slot rule: the one its import settings name while that gives one (H6), else its own (""). */
  private pathOf(surface: SurfaceInfo, model: string): string {
    if (model === "") return "";
    const source = slotSource({ mesh: model, material: "", materials: NO_PATHS });
    return materialRunsOf(this.host).slotPath(source as MeshRenderer, 0, surface); // (its type names a renderer; it reads what a `SlotSource` has)
  }

  /** The material writer's answers moved: the rows whose material is now of another kind, or another, are made again. */
  private resolveMaterials(): void {
    const version = materialRunsOf(this.host).version;
    if (version === this.materials) return;
    this.materials = version;
    for (const m of this.list) {
      if (m.material !== null) this.resolve(m.material, m.model);
      if (m.card !== null) this.resolve(m.card, "");
    }
  }

  private resolve(own: OwnMaterial, model: string): void {
    const path = this.pathOf(own.surface, model), now = this.state, was = own.state;
    materialRunsOf(this.host).rowState(own.surface, path, now);
    if (path === own.path && now.kind === was.kind && now.flags === was.flags && now.alphaCutoff === was.alphaCutoff) return;
    this.drop(own);
    own.path = path;
    was.kind = now.kind;
    was.flags = now.flags;
    was.alphaCutoff = now.alphaCutoff;
  }

  private make(own: OwnMaterial | null): void {
    if (own === null || own.handle !== 0) return;
    const host = this.host;
    if ((own.handle = host.alloc(MATERIAL.id)) === 0) return;
    host.meshes.writeMaterial(own.handle, own.state.kind, own.state.flags, own.state.alphaCutoff, 0, NO_UV_TRANSFORM, 1);
    materialRunsOf(host).runMade([own.handle], [own.surface], [own.path]);
    this.stale = true;
  }

  /** Says, once a material, that a displacement by its vertex code is not applied on a crowd (R132): asked when its row's words of code move. */
  private tell(model: string, own: OwnMaterial | null): void {
    if (own === null || own.handle === 0) return;
    const t = this.host.table(MATERIAL), row = own.handle & HANDLE_INDEX_MASK, was = own.code;
    const shader = t.shader[row]!, low = t.features[row * 2]!, high = t.features[row * 2 + 1]!, lit = t.shadingModel[row]!;
    if (was[0] === shader && was[1] === low && was[2] === high && was[3] === lit) return;
    was[0] = shader;
    was[1] = low;
    was[2] = high;
    was[3] = lit;
    if (!shaderRegistry(this.host).vertexCode(shader, low, high, lit)) return;
    const name = own.path !== "" ? `"${own.path}"` : `"${own.surface.name}" of ${model}`;
    this.say(`the material ${name} has vertex code: a displacement by it is not applied on a crowd, in view or in shadow (the code runs on each agent's posed vertex, for what it hands the fragment code)`);
  }

  private drop(own: OwnMaterial | null): void {
    if (own === null || own.handle === 0) return;
    materialRunsOf(this.host).runFreed([own.handle]);
    this.host.free(MATERIAL.id, own.handle);
    own.handle = 0;
    this.stale = true;
  }

  // --- Rows ---------------------------------------------------------------------------------------------------------

  /** The archetype rows for the bake they name; those past its archetypes are dead. False while a material has no row. */
  private writeArchetypes(): boolean {
    const live = this.live, host = this.host;
    if (live === null) return true;
    let done = true;
    for (let g = 0; g < this.rows.length; g++) {
      if (this.rows[g] === 0) continue;
      const row = host.meshes.markWritten(CROWD_ARCHETYPE, this.rows[g]!);
      if (row === 0) continue;
      const t = host.table(CROWD_ARCHETYPE);
      const a = live.archetypes[g], meshes = live.meshes[g], m = a && this.models.get(a.model);
      const material = m?.material?.handle ?? 0, card = m?.card?.handle ?? 0;
      const ready = m !== undefined && material !== 0 && (m.card === null || card !== 0);
      if (m !== undefined && m.meshes !== null && !ready) done = false;
      if (a === undefined || meshes === undefined || meshes[0] === 0 || !ready) {
        t.flags[row] = 0;
        continue;
      }
      t.flags[row] = CROWD_ARCHETYPE_FLAGS.LIVE | CROWD_ARCHETYPE_FLAGS.CASTS; // which agents cast is their own flag's
      for (let s = 0; s < MESH_SLOTS; s++) t.meshes[row * MESH_SLOTS + s] = meshes[s]!;
      t.material[row] = material;
      t.impostorMaterial[row] = card;
      t.lod1[row] = LOD1_DISTANCE;
      t.maxDistance[row] = 0;
      t.size[row * 2] = Math.max(LEAST_RADIUS, a.radius);
      t.size[row * 2 + 1] = AGENT_HEIGHT;
      t.clips[row] = live.buffer;
    }
    return done;
  }

  /** This frame's agents into the list. */
  private writeAgents(table: CrowdAgentTable): void {
    const t = this.host.table(CROWD_AGENT), W = AGENT_WORDS.WORDS, rows = this.rows;
    const f32 = this.before ? table.previousF32 : table.rowsF32, u32 = this.before ? table.previousU32 : table.rowsU32;
    const { position, heading, clips, phases, look, archetype, flags } = t;
    const count = Math.min(this.count, flags.length), all = this.fresh ? NEW_BIT : 0;
    for (let i = 0; i < count; i++) {
      const at = i * W, word = u32[at + AGENT_WORDS.ARCHETYPE]! | all;
      position[i * 3] = f32[at]!;
      position[i * 3 + 1] = f32[at + 1]!;
      position[i * 3 + 2] = f32[at + 2]!;
      heading[i] = f32[at + AGENT_WORDS.HEADING]!;
      clips[i] = u32[at + AGENT_WORDS.CLIPS]!;
      phases[i] = u32[at + AGENT_WORDS.PHASES]!;
      look[i] = u32[at + AGENT_WORDS.LOOK]!;
      const row = (rows[word & 0xffff] ?? 0) & HANDLE_INDEX_MASK;
      archetype[i] = row;
      flags[i] = row === 0 ? (word >>> 16) | AGENT_FLAGS.HIDDEN : word >>> 16;
    }
  }

  /** The bake of `table`'s layout encoded and given to the core. The rows name it from the next frame. */
  private give(table: CrowdAgentTable, layout: number): void {
    const host = this.host;
    while (this.rows.length < table.archetypes.length) this.rows.push(0);
    for (let g = 0; g < table.archetypes.length; g++) if (this.rows[g] === 0 && (this.rows[g] = host.alloc(CROWD_ARCHETYPE.id)) === 0) return;
    if (this.encoded?.layout !== layout) {
      this.encoded = null;
      const at = this.rows.map((row) => row & HANDLE_INDEX_MASK);
      const bake = encodeCrowdBake(table, at, (model) => this.models.get(model)?.meshes ?? null, BAKE_BYTES_MOST);
      if (bake === null) this.say(`the crowds' bakes are more than ${BAKE_BYTES_MOST >>> 20} MiB together: no crowd is drawn`);
      else for (const left of bake.left) this.say(left);
      if (bake === null || !bake.meshes.some((meshes) => meshes[0] !== 0)) {
        this.empty = layout; // nothing to draw until the layout changes
        return;
      }
      this.encoded = { layout, bake };
    }
    const { words, meshes } = this.encoded.bake, buffers = coreBuffers(host);
    const buffer = buffers.alloc(words.byteLength, BUFFER_USAGE.COPY_SRC | BUFFER_USAGE.COPY_DST | BUFFER_USAGE.STORAGE);
    if (buffer === 0) return this.noRoom(layout);
    for (let from = 0; from < words.byteLength; from += WRITE_BYTES_MOST) {
      const bytes = new Uint8Array(words.buffer, from, Math.min(WRITE_BYTES_MOST, words.byteLength - from));
      if (buffers.write(buffer, from, bytes) === STATUS_OK) continue;
      buffers.free(buffer);
      return this.noRoom(layout);
    }
    this.encoded = null;
    this.refused = -1;
    this.next = { buffer, layout, meshes, archetypes: table.archetypes.map((e) => e.source) };
  }

  /** The core refused the bake of `layout`: {@link prepare} makes room where an older one is held; with none it is said. */
  private noRoom(layout: number): void {
    this.refused = layout;
    if (this.live === null && this.host.deviceAttaches > 0) this.say("the render core has no room for the crowds' bakes: no crowd is drawn until it has");
  }

  /** The main view's test for the crowds, from the view rows just planned. */
  private watch(frames: CrowdFrames, planned: number): void {
    frames.view = planned > 0 ? this.viewTest : null;
    if (planned === 0) return;
    const views = this.host.table(VIEW);
    let main = 0;
    for (let row = 0; row < planned; row++) if (views.flags[row]! & VIEW_FLAGS.MAIN) main = row;
    for (let k = 0; k < PLANES; k++) this.planes[k] = views.planes[main * PLANES + k]!;
  }

  private say(what: string): void {
    if (this.said.has(what)) return;
    this.said.add(what);
    console.warn(`[myco] crowds: ${what}.`);
  }
}

/** The surface an impostor's cards draw with: its colour atlas, whose first row is the cards' top. */
function cardSurface(card: CrowdImpostor): SurfaceInfo {
  // The texture source sends an image's rows bottom first, where the cards' UVs start at the atlas's first row.
  const { width, height, color } = card, pixels = new Uint8ClampedArray(color.length), stride = width * 4;
  for (let y = 0; y < height; y++) pixels.set(color.subarray(y * stride, (y + 1) * stride), (height - 1 - y) * stride);
  const image = typeof ImageData === "undefined" ? { width, height, data: pixels } : new ImageData(pixels, width, height);
  return { ...DEFAULT_SLOT, name: "crowd card", roughness: 1, doubleSided: true, alphaMode: "cutout", alphaCutoff: 0.5, map: { image, src: null } };
}
