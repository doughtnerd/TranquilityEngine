/**
 * A World's baked lightmaps at runtime (ADR 0690 §1, §6, §7), with no renderer types: which atlas and scale-offset each
 * lightmapped `MeshRenderer` mesh samples, read from its scene's `<scene>.lightmaps/lightmaps.json`.
 *
 * - **Which file.** A renderer belongs to the nearest scene node above it (a loaded scene or a sub-scene instance); that
 *   scene file's lightmaps folder holds its bake. Files are read once per scene, when first asked for (synchronously, as
 *   JSON assets are; a folder the editor is writing then has none until it is done), and again when its folder holds a
 *   new bake: at the end of the editor's own, else once its files are quiet (`render/bakeWrites.ts`).
 * - **When.** Only as a frame begins, so all of a frame's renderers draw one bake: in `beginFrame` (Babylon's mesh
 *   feature calls it before it asks for any), or in `coming`, called once a frame by a drawer that keeps the old bake
 *   until the new one's images are there and takes it up itself (`defer`, `take`, `refuse`: the core frame's
 *   `lightmapRows.ts`). For the others a bake read is drawn at once. What the quiet time counts is the World's frames,
 *   each once, whoever looks and however often: its steps (`Time.frameCount`); of a World drawn without being stepped
 *   (paused, or the editor's), the looks a sixtieth of a second apart.
 * - **Which entry.** By `lightmapNodeKey`: the node ids from just below its scene node down to it, joined by `/`. The
 *   editor's bake writes the same keys (it calls this function on its own World's nodes).
 * - **Static check (§1).** A renderer's world matrix is kept when it first gets its lightmap. If its node moves after
 *   that, it warns once and falls back (to the probes and the environment) until a new bake is read, since its baked light no longer
 *   matches where it is.
 *
 * Renderer backends ask per renderer each frame (`slotsOf`), which allocates nothing once the renderer is resolved.
 * Static surfaces that aren't renderers (a Terrain, ADR 0808) ask by node (`surfaceSlot`): one placement under their
 * node's key, the same static check.
 * Not public API.
 */
import { Assets } from "../../scene/Assets";
import { normalizeAssetPath } from "../../scene/assetPath";
import { lightmapsFolderOf } from "../../scene/scenePath";
import { SceneInstance } from "../../scene/SceneLoader";
import type { GameObject } from "../../core/GameObject";
import type { World } from "../../core/World";
import { onceWarner, type WarnOnce } from "../../core/onceWarnings";
import type { MeshRenderer } from "../meshRenderer";
import { BakeWatch } from "../bakeWrites";
import { LIGHTMAPS_FILE, parseLightmaps, type LightmapsFile } from "./format";
import type { LightmapFiltering } from "./settings";

/** One atlas of one scene's bake, as a renderer backend binds it. Compared by identity (it names a batch). */
export interface LightmapAtlas {
  /** The scene file it was baked for. */
  readonly scene: string;
  readonly index: number;
  readonly width: number;
  readonly height: number;
  /** The RGBD irradiance texture's URL; "" stands for a 1 × 1 placeholder (the warm-up's). */
  readonly lightUrl: string;
  /** The direction texture's URL, or null when the bake wasn't directional. "" stands for a placeholder. */
  readonly directionUrl: string | null;
  readonly filtering: LightmapFiltering;
  /** What the decoded RGBD texels are multiplied by (the file's `scale`, 1 when absent). */
  readonly scale: number;
  /** The World's generation as long as it is drawn ({@link WorldLightmaps.generation}): one of an earlier was replaced. */
  readonly generation: number;
}

/** Where one mesh of a renderer samples its lightmap. */
export interface LightmapSlot {
  readonly atlas: LightmapAtlas;
  /** `[sx, sy, ox, oy]`: atlas UV = `uv2 · s + o`. */
  readonly scaleOffset: Float32Array;
}

/** The shader variant a lightmapped mesh draws with: flat, or directional (a direction texture too). */
export type LightmapVariant = "flat" | "directional";

/** A renderer's lightmap: per model mesh, where it samples (null for a mesh that has none). */
export interface RendererLightmap {
  slot(mesh: number): LightmapSlot | null;
  /** The variant its first lightmapped mesh draws with (the warm-up's, ADR 0080). */
  readonly variant: LightmapVariant;
  /** Its first lightmapped mesh's atlas scale (`MYCO_LIGHTMAP_SCALE`, part of the shader variant). */
  readonly scale: number;
}

/** One placement for every mesh, or one per mesh. */
class Slots implements RendererLightmap {
  readonly variant: LightmapVariant;
  readonly scale: number;
  constructor(
    private readonly list: readonly (LightmapSlot | null)[],
    private readonly shared: boolean,
  ) {
    const first = list.find(Boolean)?.atlas;
    this.variant = first?.directionUrl != null ? "directional" : "flat";
    this.scale = first?.scale ?? 1;
  }
  slot(mesh: number): LightmapSlot | null {
    return this.shared ? this.list[0]! : (this.list[mesh] ?? null);
  }
}

/** A scene's bake, read. */
interface SceneBake {
  readonly file: LightmapsFile;
  readonly atlases: readonly (LightmapAtlas | null)[];
}

/** A scene's new bake, read and not drawn yet ({@link WorldLightmaps.coming}). */
export interface ComingBake {
  readonly scene: string;
  /** Its atlases; none where the scene's bake went. */
  readonly atlases: readonly LightmapAtlas[];
}

interface Coming extends ComingBake {
  readonly bake: SceneBake | null;
}

/** A scene asked for: the bake it draws with (null: none), the one coming, and the watch of its folder. */
interface SceneLightmaps {
  readonly scene: string;
  readonly watch: BakeWatch;
  bake: SceneBake | null;
  coming: Coming | null;
}

/** A renderer's resolved lightmap. */
interface RendererState {
  generation: number;
  /** Its scene's bake when it was resolved (undefined: not yet). */
  bake: SceneBake | null | undefined;
  /** Its mesh reference when resolved: another mesh means other charts (it's resolved again). */
  mesh: string;
  /** Its slots, or null when it has none. */
  slots: RendererLightmap | null;
  /** Its world matrix when it first got slots. */
  matrix: Float32Array | null;
  /** It moved after getting a lightmap: not lightmapped again until a new bake is read. */
  fellBack: boolean;
}

/** A static surface's resolved lightmap, as {@link RendererState}. */
interface SurfaceState {
  generation: number;
  bake: SceneBake | null;
  slot: LightmapSlot | null;
  matrix: Float32Array | null;
}

/** A frame of a World that is drawn without being stepped, and how much sooner than that its next look may come. */
const FRAME_MS = 1000 / 60, EARLY_MS = 2;

/** The last generation of any World's: Worlds drawn by one surface in turn share its textures, which it frees by it. */
let generations = 0;
const NONE_COMING: readonly ComingBake[] = [];

/**
 * The key a renderer's node has in its scene's `lightmaps.json`: its node ids from just below its scene node down to
 * it, joined by `/`; null for a node in no scene, or one without ids (made at runtime).
 */
export function lightmapNodeKey(node: GameObject): string | null {
  const ids: string[] = [];
  const world = node.world;
  for (let n: GameObject | null = node; n; n = n.parent) {
    if (n.isSceneNode) return ids.length ? ids.reverse().join("/") : null;
    const id = world.ids[n.entity];
    if (!id) return null;
    ids.push(id);
  }
  return null;
}

/** The scene file a node belongs to (its nearest scene node's source), or null. */
function sceneOf(node: GameObject): string | null {
  for (let n: GameObject | null = node.parent; n; n = n.parent) {
    if (n.isSceneNode) return n.getBehavior(SceneInstance)?.source || null;
  }
  return null;
}

/** The URL of a file in a lightmaps folder, or null when the project doesn't have it. */
function urlOf(path: string): string | null {
  try {
    return Assets.has(path) ? Assets.url(path) : null;
  } catch {
    return null;
  }
}

/** @internal One World's lightmaps (`worldLightmaps`). */
export class WorldLightmaps {
  private readonly scenes = new Map<string, SceneLightmaps>();
  /** The same scenes, for the frame's look (a Map's iterator allocates). */
  private readonly list: SceneLightmaps[] = [];
  private readonly renderers = new WeakMap<MeshRenderer, RendererState>();
  private readonly surfaces = new WeakMap<GameObject, SurfaceState>();
  private drawn = generations;
  /** What {@link coming} answers. */
  private arriving: readonly ComingBake[] = NONE_COMING;
  /** Drawers that take a new bake themselves ({@link defer}), and the bakes they refused. */
  private deferring = 0;
  private refused = 0;
  /** Renderers given slots this frame and last frame (`beginFrame`): `active` reads both, so a frame's order doesn't matter. */
  private current = 0;
  private previous = 0;
  /** The World's step counted last ({@link nextFrame}), and when a look was counted since (-1: none was). */
  private frame = -1;
  private frameAt = -1;

  constructor(
    private readonly world: World,
    private readonly warnOnce: WarnOnce = onceWarner({ prefix: "[myco] " }),
  ) {}

  /** Moves when another bake is drawn; the same all through a frame. The atlases drawn are all of it. */
  get generation(): number {
    return this.drawn;
  }

  /**
   * From now a new bake is drawn when {@link take} says so, not at once: a drawer that keeps the old one until the new
   * one's images are there. Returns the end of it; with the last drawer's what is still coming is drawn at once.
   */
  defer(): () => void {
    this.deferring++;
    return () => {
      if (--this.deferring > 0 || this.arriving.length === 0) return;
      for (const s of this.list) if (s.coming !== null) s.bake = s.coming.bake;
      this.settle();
      this.turn();
    };
  }

  /**
   * Once a frame, by a drawer that {@link defer}red: the new bakes not drawn yet, each to be answered by {@link take} or
   * {@link refuse}. The same list until one comes or goes (one goes when its folder changes again before it is taken).
   * A scene whose new bake can't be read keeps the one it has, and none comes.
   */
  coming(): readonly ComingBake[] {
    this.look();
    return this.arriving;
  }

  /** Draws `bake`, one that is {@link coming}, in its scene from now on. */
  take(bake: ComingBake): void {
    const s = this.settle(bake);
    if (s === null) return;
    s.bake = (bake as Coming).bake;
    this.turn();
  }

  /** `bake`, one that is {@link coming}, can't be drawn, for `why`: its scene keeps the bake it has, which is said. */
  refuse(bake: ComingBake, why: string): void {
    if (this.settle(bake) === null) return;
    this.warnOnce(`lightmap:refused:${this.refused++}`, `the new lightmaps of "${bake.scene}" couldn't be taken (${why}); the scene draws with those it had. Bake the lighting again.`);
  }

  /** Start a frame's queries (the mesh feature calls it before asking for every renderer): a new bake is taken up here. */
  beginFrame(): void {
    this.previous = this.current;
    this.current = 0;
    this.look();
  }

  /** The frame's look at the folders: reads those that hold a new bake. With nothing heard of, a few comparisons. */
  private look(): void {
    let turned = false, moved = false, asked = false, frame = false;
    for (let i = 0; i < this.list.length; i++) {
      const s = this.list[i]!;
      if (!s.watch.pending) continue;
      if (s.coming !== null) {
        s.coming = null; // its files are being written again
        moved = true;
      }
      if (!asked) {
        asked = true;
        frame = this.nextFrame();
      }
      if (!s.watch.step(frame)) continue;
      const { bake, failed } = this.read(s.scene);
      if (this.deferring === 0) {
        s.bake = bake;
        turned = true;
      } else if (!failed || s.bake === null) {
        s.coming = { scene: s.scene, atlases: bake?.atlases.filter((a) => a !== null) ?? [], bake };
        moved = true;
      }
    }
    if (moved) this.arriving = this.list.flatMap((s) => s.coming ?? []);
    if (turned) this.turn();
  }

  /** Whether this look is the first in a frame of the World's (see the file's header). */
  private nextFrame(): boolean {
    const frame = this.world.time.frameCount;
    if (frame !== this.frame) {
      this.frame = frame;
      this.frameAt = -1; // not asked for: a World that is stepped needs no clock
      return true;
    }
    if (this.world.inFrame) return false;
    const now = performance.now();
    if (this.frameAt < 0) this.frameAt = now;
    if (now - this.frameAt < FRAME_MS) return false;
    this.frameAt = Math.max(this.frameAt + FRAME_MS, now - EARLY_MS);
    return true;
  }

  /** `bake`, or every one, comes no more; the scene it was of, or null when it was not coming. */
  private settle(bake?: ComingBake): SceneLightmaps | null {
    let of: SceneLightmaps | null = null;
    for (const s of this.list) {
      if (s.coming === null || (bake !== undefined && s.coming !== bake)) continue;
      s.coming = null;
      of = s;
    }
    if (of !== null) this.arriving = this.list.flatMap((s) => s.coming ?? []);
    return of;
  }

  /** Another bake is drawn from now on: the generation moves, and the atlases that stay go on with it. */
  private turn(): void {
    this.drawn = ++generations;
    for (const s of this.list) for (const atlas of s.bake?.atlases ?? []) if (atlas !== null) (atlas as { generation: number }).generation = this.drawn;
  }

  /** Whether any renderer draws with a lightmap (this frame or the last): `baked` lights then light nothing at runtime. */
  get active(): boolean {
    return this.current > 0 || this.previous > 0;
  }

  /**
   * Where `r`'s model meshes sample their lightmap, or null when it isn't lightmapped:
   * `contributeGI` off, no bake for its scene or entry for its node, or it moved after getting one (warned once).
   */
  slotsOf(r: MeshRenderer): RendererLightmap | null {
    const s = this.stateOf(r);
    if (!s?.slots) return null;
    const e = r.node.entity;
    const m = this.world.worldMatrix(e);
    const o = e * 16;
    if (!s.matrix) s.matrix = m.slice(o, o + 16);
    else if (moved(s.matrix, m, o)) {
      s.fellBack = true;
      s.slots = null;
      this.warnOnce(`lightmap:moved:${r.node.name}:${e}`, `"${r.node.name}" has Contribute GI on and a baked lightmap, but it moved at runtime: it falls back to the light probes. Turn Contribute GI off for renderers that move.`);
      return null;
    }
    this.current++;
    return s.slots;
  }

  /**
   * Where a static surface on `node` (a Terrain, ADR 0808) samples its lightmap, or null: no bake for its scene or entry
   * for its node, or it moved after getting one (warned once; it falls back until a new bake is read). Counts it as
   * drawn with a lightmap this frame. The caller checks that it takes part in baked lighting.
   */
  surfaceSlot(node: GameObject): LightmapSlot | null {
    const generation = this.generation;
    let s = this.surfaces.get(node);
    if (!s || s.generation !== generation) {
      const scene = sceneOf(node), bake = scene ? this.bakeOf(scene) : null;
      if (s?.bake === bake) s.generation = generation; // another scene's bake is new
      else this.surfaces.set(node, (s = { generation, bake, slot: bake ? this.resolveSurface(node, bake) : null, matrix: null }));
    }
    if (!s.slot) return null;
    const e = node.entity, m = this.world.worldMatrix(e), o = e * 16;
    if (!s.matrix) s.matrix = m.slice(o, o + 16);
    else if (moved(s.matrix, m, o)) {
      s.slot = null;
      this.warnOnce(`lightmap:moved:${node.name}:${e}`, `"${node.name}" has Contribute GI on and a baked lightmap, but it moved at runtime: it falls back to the light probes. Turn Contribute GI off for what moves.`);
      return null;
    }
    this.current++;
    return s.slot;
  }

  private resolveSurface(node: GameObject, bake: SceneBake): LightmapSlot | null {
    const key = lightmapNodeKey(node);
    const entry = key ? bake.file.renderers[key] : undefined;
    if (!entry || "meshes" in entry) return null;
    const atlas = bake.atlases[entry.atlas];
    return atlas ? { atlas, scaleOffset: Float32Array.from(entry.scaleOffset) } : null;
  }

  /** A renderer that got slots before hasn't moved or changed: it draws with them this frame too. */
  keep(): void {
    this.current++;
  }

  /**
   * The lightmapped variant `r` draws with, as a warm item's fields (`WarmMesh.lightmapped`, `lightmapScale`), or none
   * when it isn't lightmapped; unlike `slotsOf` it neither counts it as drawn nor checks that it stayed put (the live
   * warm content and the variant report ask, ADR 0616).
   */
  warmFieldsOf(r: MeshRenderer): { lightmapped?: LightmapVariant; lightmapScale?: number } {
    const slots = this.stateOf(r)?.slots;
    if (!slots) return {};
    return { lightmapped: slots.variant, ...(slots.scale !== 1 ? { lightmapScale: slots.scale } : {}) };
  }

  /** `r`'s state, resolved again when the bake or its mesh changed; null when `contributeGI` is off or it fell back. */
  private stateOf(r: MeshRenderer): RendererState | null {
    if (!r.contributeGI) return null;
    const generation = this.generation;
    let s = this.renderers.get(r);
    if (!s) {
      s = { generation: -1, bake: undefined, mesh: "", slots: null, matrix: null, fellBack: false };
      this.renderers.set(r, s);
    }
    if (s.generation !== generation || s.mesh !== r.mesh) {
      const scene = sceneOf(r.node), bake = scene ? this.bakeOf(scene) : null;
      s.generation = generation;
      if (bake !== s.bake || s.mesh !== r.mesh) {
        // A new bake (or another mesh) is read afresh: a renderer that fell back gets the new bake's lightmap.
        s.bake = bake;
        s.mesh = r.mesh;
        s.slots = bake ? this.resolve(r, bake) : null;
        s.matrix = null; // kept again from where it stands now
        s.fellBack = false;
      }
    }
    return s.fellBack ? null : s;
  }

  /** The renderer's slots from its scene's `bake`, or null. */
  private resolve(r: MeshRenderer, bake: SceneBake): RendererLightmap | null {
    const key = lightmapNodeKey(r.node);
    const entry = key ? bake.file.renderers[key] : undefined;
    if (!entry) return null;
    const placements = "meshes" in entry ? entry.meshes : [entry];
    const list = placements.map((p): LightmapSlot | null => {
      const atlas = p ? bake.atlases[p.atlas] : null;
      return p && atlas ? { atlas, scaleOffset: Float32Array.from(p.scaleOffset) } : null;
    });
    return list.some(Boolean) ? new Slots(list, !("meshes" in entry)) : null;
  }

  /** A scene's bake, read when first asked for; null when it has none (or it can't be read, warned once). */
  private bakeOf(scene: string): SceneBake | null {
    let held = this.scenes.get(scene);
    if (held === undefined) {
      const folder = lightmapsFolderOf(normalizeAssetPath(scene)), inside = `${folder}/`;
      const watch = new BakeWatch(folder, (path) => path.startsWith(inside));
      held = { scene, watch, bake: watch.writing ? null : this.read(scene).bake, coming: null };
      this.scenes.set(scene, held);
      this.list.push(held);
    }
    return held.bake;
  }

  /** Reads the bake of `scene`, null for none; `failed`: it has one, which can't be read. What is wrong with it is said once. */
  private read(scene: string): { readonly bake: SceneBake | null; readonly failed: boolean } {
    let bake: SceneBake | null = null, failed = false;
    const folder = lightmapsFolderOf(normalizeAssetPath(scene));
    const path = `${folder}/${LIGHTMAPS_FILE}`;
    if (Assets.has(path)) {
      let raw: unknown;
      try {
        raw = Assets.json(path);
      } catch (err) {
        this.warnOnce(`lightmap:read:${path}`, `couldn't read "${path}" (${err instanceof Error ? err.message : String(err)}); the scene draws without its lightmaps, or with those it had.`);
      }
      const { file, problems } = raw === undefined ? { file: null, problems: [] } : parseLightmaps(raw, path);
      failed = file === null;
      for (const p of problems) this.warnOnce(`lightmap:problem:${p}`, p);
      if (file) {
        const atlases = file.atlases.map((a, index): LightmapAtlas | null => {
          if (!a.light) return null;
          const lightUrl = urlOf(`${folder}/${a.light}`);
          if (!lightUrl) {
            this.warnOnce(`lightmap:missing:${folder}/${a.light}`, `"${path}" names "${a.light}", which isn't in the project; its renderers draw without lightmaps. Bake the lighting again.`);
            return null;
          }
          const directionUrl = a.direction ? urlOf(`${folder}/${a.direction}`) : null;
          if (a.direction && !directionUrl) this.warnOnce(`lightmap:missing:${folder}/${a.direction}`, `"${path}" names "${a.direction}", which isn't in the project; its atlas draws without direction.`);
          return { scene, index, width: a.width, height: a.height, lightUrl, directionUrl, filtering: file.settings.filtering, scale: a.scale ?? 1, generation: this.drawn };
        });
        bake = { file, atlases };
      }
    }
    return { bake, failed };
  }
}

/** Whether a kept matrix differs from the World's now (beyond float noise from re-propagating the same transform). */
function moved(kept: Float32Array, m: Float32Array, o: number): boolean {
  for (let i = 0; i < 16; i++) {
    const a = kept[i]!, b = m[o + i]!;
    if (Math.abs(a - b) > 1e-5 * Math.max(1, Math.abs(a))) return true;
  }
  return false;
}

const perWorld = new WeakMap<World, WorldLightmaps>();

/** @internal The World's lightmaps, made on first use. */
export function worldLightmaps(world: World): WorldLightmaps {
  let l = perWorld.get(world);
  if (!l) perWorld.set(world, (l = new WorldLightmaps(world)));
  return l;
}
