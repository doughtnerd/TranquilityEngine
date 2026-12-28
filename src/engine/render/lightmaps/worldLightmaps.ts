/**
 * A World's baked lightmaps at runtime (ADR 0690 §1, §6, §7), with no renderer types: which atlas and scale-offset each
 * lightmapped `MeshRenderer` mesh samples, read from its scene's `<scene>.lightmaps/lightmaps.json`.
 *
 * - **Which file.** A renderer belongs to the nearest scene node above it (a loaded scene or a sub-scene instance); that
 *   scene file's lightmaps folder holds its bake. Files are read once per scene (synchronously, as JSON assets are) and
 *   again when its folder holds a new bake (`bakeWrites.ts`: the JSON is a bake's last word, not each file). A drawer that
 *   keeps the old bake until the new one's images are there takes it up itself (`defer`, `coming`, `take`: the core
 *   frame's `lightmapRows.ts`); for the others it is drawn at once.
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
import { lightmapsGeneration, lightmapsVersion, readLightmapsAgain } from "./bakeWrites";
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
  /** The asset generation it was read in: a later generation's atlases replace it. */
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

/** What reading a scene's folder gave: its bake, null for none; `failed`: it has one, which could not be read. */
interface SceneRead {
  readonly bake: SceneBake | null;
  /** Its folder's `lightmapsVersion` when it was read. */
  readonly version: number;
  readonly failed: boolean;
}

/** The bakes read for a generation not drawn yet ({@link WorldLightmaps.coming}). */
interface Coming {
  readonly generation: number;
  readonly scenes: Map<string, SceneRead>;
  readonly atlases: readonly LightmapAtlas[];
}

/** A renderer's resolved lightmap. */
interface RendererState {
  generation: number;
  /** Its mesh reference when resolved: another mesh means other charts (it's resolved again). */
  mesh: string;
  /** Its slots, or null when it has none. */
  slots: RendererLightmap | null;
  /** Its world matrix when it first got slots. */
  matrix: Float32Array | null;
  /** It moved after getting a lightmap: not lightmapped again until a new bake is read. */
  fellBack: boolean;
}

/** @internal Make every World read its lightmaps again (the editor, after a bake writes files no asset source reports). */
export function _reloadLightmaps(): void {
  readLightmapsAgain();
}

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
  private scenes = new Map<string, SceneRead>();
  private readonly renderers = new WeakMap<MeshRenderer, RendererState>();
  private readonly surfaces = new WeakMap<GameObject, { generation: number; slot: LightmapSlot | null; matrix: Float32Array | null }>();
  /** The generation {@link scenes} is of, and the next one while a drawer readies it. */
  private taken = lightmapsGeneration();
  private next: Coming | null = null;
  /** Drawers that take a new bake themselves ({@link defer}). */
  private deferring = 0;
  /** Renderers given slots this frame and last frame (`beginFrame`): `active` reads both, so a frame's order doesn't matter. */
  private current = 0;
  private previous = 0;

  constructor(
    private readonly world: World,
    private readonly warnOnce: WarnOnce = onceWarner({ prefix: "[myco] " }),
  ) {}

  /** The asset generation the World's atlases come from: it changes when a bake written is taken up. */
  get generation(): number {
    if (this.deferring === 0) {
      const now = lightmapsGeneration();
      if (now !== this.taken) {
        this.taken = now;
        this.scenes.clear(); // read again as they are asked for
      }
    }
    return this.taken;
  }

  /**
   * From now a new bake is drawn when {@link take} says so, not at once: a drawer that keeps the old one until the new
   * one's images are there. Returns the end of it.
   */
  defer(): () => void {
    void this.generation;
    this.deferring++;
    return () => {
      this.deferring--;
      this.next = null;
    };
  }

  /**
   * While it is deferred: the atlases of the new bakes to be taken up ({@link LightmapAtlas.scene} says whose), or null
   * when there is no new generation. The same list until another bake is written. A scene whose new bake can't be read
   * keeps the one it has; one whose folder nothing was written in too.
   */
  coming(): readonly LightmapAtlas[] | null {
    const now = lightmapsGeneration();
    if (now === this.taken) return null;
    if (this.next?.generation !== now) {
      const scenes = new Map<string, SceneRead>(), atlases: LightmapAtlas[] = [];
      for (const [scene, held] of this.scenes) {
        const version = lightmapsVersion(lightmapsFolderOf(normalizeAssetPath(scene)));
        let read = held;
        if (version !== held.version) {
          read = this.read(scene, now);
          if (read.failed && held.bake !== null) read = { bake: held.bake, version, failed: false };
          else for (const atlas of read.bake?.atlases ?? []) if (atlas !== null) atlases.push(atlas);
        }
        scenes.set(scene, read);
      }
      this.next = { generation: now, scenes, atlases };
    }
    return this.next.atlases;
  }

  /**
   * Draws what is {@link coming} from now on. The scenes of `broken`, an image of whose new bake could not be read, keep
   * the bake they have, said once a bake.
   */
  take(broken: ReadonlySet<string>): void {
    const next = this.next;
    if (next === null) return;
    for (const [scene, held] of this.scenes) {
      const read = next.scenes.get(scene);
      if (read === undefined) next.scenes.set(scene, held); // (loaded since, so read since)
      else if (broken.has(scene)) {
        next.scenes.set(scene, { ...held, version: read.version });
        this.warnOnce(`lightmap:broken:${scene}:${next.generation}`, `an image of the new lightmaps of "${scene}" couldn't be read; the scene draws with those it had. Bake the lighting again.`);
      }
    }
    this.scenes = next.scenes;
    this.taken = next.generation;
    this.next = null;
  }

  /** Start a frame's queries (the mesh feature calls it before asking for every renderer). */
  beginFrame(): void {
    this.previous = this.current;
    this.current = 0;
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
      s = { generation, slot: this.resolveSurface(node), matrix: null };
      this.surfaces.set(node, s);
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

  private resolveSurface(node: GameObject): LightmapSlot | null {
    const scene = sceneOf(node);
    const bake = scene ? this.bakeOf(scene) : null;
    const key = bake ? lightmapNodeKey(node) : null;
    const entry = key ? bake!.file.renderers[key] : undefined;
    if (!entry || "meshes" in entry) return null;
    const atlas = bake!.atlases[entry.atlas];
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
      s = { generation: -1, mesh: "", slots: null, matrix: null, fellBack: false };
      this.renderers.set(r, s);
    }
    if (s.generation !== generation || s.mesh !== r.mesh) {
      // A new bake (or another mesh) is read afresh: a renderer that fell back gets the new bake's lightmap.
      s.generation = generation;
      s.mesh = r.mesh;
      s.slots = this.resolve(r);
      s.matrix = null; // kept again from where it stands now
      s.fellBack = false;
    }
    return s.fellBack ? null : s;
  }

  /** The renderer's slots from its scene's bake, or null. */
  private resolve(r: MeshRenderer): RendererLightmap | null {
    const scene = sceneOf(r.node);
    if (!scene) return null;
    const bake = this.bakeOf(scene);
    if (!bake) return null;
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

  /** A scene's bake, read once per asset generation; null when it has none (or it can't be read, warned once). */
  private bakeOf(scene: string): SceneBake | null {
    const generation = this.generation;
    let held = this.scenes.get(scene);
    if (held === undefined) this.scenes.set(scene, (held = this.read(scene, generation)));
    return held.bake;
  }

  /** Reads the bake of `scene` for `generation`; what is wrong with it is said once. */
  private read(scene: string, generation: number): SceneRead {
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
          return { scene, index, width: a.width, height: a.height, lightUrl, directionUrl, filtering: file.settings.filtering, scale: a.scale ?? 1, generation };
        });
        bake = { file, atlases };
      }
    }
    return { bake, version: lightmapsVersion(folder), failed };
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
