// Skinned mesh sync (ADR 0370 "Rendering"; T16): mirrors the World's SkinnedMeshRenderers into the renderer's skinning
// drawer (the render interface's `SkinHost`, ADR 0827 task A8: skinned drawables and bone palettes by handle), once a
// frame before it renders.
//
// - Each renderer gets one draw per model mesh its `mesh` names, made once the model has loaded and remade when it changes.
// - Each skeleton (the `skeleton` node, else the nearest ancestor with a `Skeleton`) gets one palette, shared by its draws:
//   its skinning matrices are written through the drawer (`writePalette`) once a frame, only when `version` changed since
//   the last write (or a draw needs more joints). The matrices are handed on as the animation runtime gives them (a view
//   of its wasm memory) unless the draws need more joints than the skeleton has, when an identity-padded copy goes (the
//   drawer copies what it keeps: on the render core, into its palette arena). No pose yet (or no skeleton): identities,
//   the bind pose.
// - A draw dispatches the kernel only when its palette was uploaded since it last skinned, its morph weights changed, or it
//   is new: an idle character costs nothing on the GPU. Inactive renderers are hidden and skip both (catching up when shown).
// - Bounds follow `boundsMode`: `bones` unites the used joints' transformed (morphed) rest boxes when the draw dispatches
//   (`skinBounds.ts`), `fixed` takes `boundsCenter`/`boundsSize` around the renderer's node.
// - Draws sit in the skeleton's model space, placed by the skeleton node's world matrix (glTF: a skinned mesh's own node
//   transform is ignored; joints place it).
//
// The Animation plugin's side (its SkinnedMeshRenderers and Skeletons, and the skeleton instances' matrices) comes in as a
// `SkinnedScene` (`scene.ts`): this module and the render feature import none of the plugin's runtime, which reaches the
// audio plugin and its backend (ADR 0827 stage (a): a plugin's render feature reaches no backend through its imports).
import type { Component } from "../../../../../engine/core/Component";
import { Mat4, type Vector3 } from "../../../../../engine/core/math";
import type { World } from "../../../../../engine/core/World";
import { meshesIfLoaded, type ModelMesh } from "../../../../../engine/scene/models";
import type { GameObject } from "../../../../../engine/core/GameObject";
import { morphedBox, morphReach, restBox, skinnedBox, transformBox, type Box6 } from "../../../../../engine/render/skinning/skinBounds";
import { jointsNeeded, skinnedSourceOf, usedJoints, type SkinnedMeshSource } from "../../../../../engine/render/skinning/skinData";
import { paletteFor } from "../../../../../engine/render/skinning/skinKernel";
import type { DrawableId, PaletteId, SkinHost, SkinnedDrawable } from "../../../../../engine/render/feature";
import type { LodMember } from "../../../../../engine/render/visibility/types";
import { renderSpace } from "../../../../../engine/render/renderOrigin";

/** @internal Where a skeleton's skinning matrices come from (row-major 3×4, 12 floats a bone, model × inverse bind). */
export interface SkinningMatrixSource {
  matrices(world: World, skeleton: GameObject): Float32Array | null;
  /** Changes whenever `matrices` does. */
  version(world: World, skeleton: GameObject): number;
}

/** @internal What the sync and the render feature read of a SkinnedMeshRenderer (the Animation plugin's component). */
export interface SkinnedRenderer extends Component, LodMember {
  readonly mesh: string;
  readonly material: string;
  readonly materials: readonly string[];
  readonly receiveShadows: boolean;
  /** The node whose Skeleton deforms it, when named. */
  readonly skeleton: GameObject | null;
  readonly morphWeights: readonly number[];
  /** `bones` or `fixed`. */
  readonly boundsMode: string;
  readonly boundsCenter: Vector3;
  readonly boundsSize: Vector3;
}

/** @internal The Animation plugin's side of skinned drawing: its renderers and skeletons, and the skeletons' matrices. */
export interface SkinnedScene {
  /** The World's SkinnedMeshRenderers (the World's own list: read it, keep nothing). */
  renderers(world: World): readonly SkinnedRenderer[];
  /** Whether `c` is a SkinnedMeshRenderer. */
  isRenderer(c: Component): c is SkinnedRenderer;
  /** The node whose Skeleton deforms `r`: its `skeleton` field, else the nearest ancestor (or itself) with one; null for none. */
  skeletonOf(r: SkinnedRenderer): GameObject | null;
  readonly matrices: SkinningMatrixSource;
}

/** @internal The model meshes a renderer draws skinned, or null while its model loads. */
export type SkinnedMeshResolver = (renderer: SkinnedRenderer) => readonly SkinnedMeshSource[] | null;

const sources = new WeakMap<ModelMesh, SkinnedMeshSource>();

/** The model meshes a renderer's sources were last made from, and those sources (asked once a frame per renderer). */
const resolved = new WeakMap<SkinnedRenderer, { meshes: readonly ModelMesh[]; sources: readonly SkinnedMeshSource[] }>();

/** A model mesh's skinned source: one per model mesh, so every draw of it (a renderer's, a warm-up's) shares its tables. */
function sourceOf(m: ModelMesh): SkinnedMeshSource {
  let s = sources.get(m);
  if (!s) sources.set(m, (s = skinnedSourceOf(m)));
  return s;
}

/**
 * @internal A renderer's model meshes (`meshesIfLoaded`) with the skin fields their importer filled. The same array
 * while the renderer resolves to the same model meshes (render sync asks every frame).
 */
export const modelSkinnedMeshes: SkinnedMeshResolver = (r) => {
  const meshes = meshesIfLoaded(r.mesh);
  if (!meshes) return null;
  const last = resolved.get(r);
  if (last && sameMeshes(last.meshes, meshes)) return last.sources;
  const made = meshes.map(sourceOf);
  resolved.set(r, { meshes, sources: made });
  return made;
};

/**
 * @internal The skinned sources of the model meshes a mesh reference names (what a renderer with that `mesh` draws), or
 * null while its model loads: for a warm-up, which has saved data and no renderer (ADR 0816 §4).
 */
export function skinnedSourcesOf(mesh: string): readonly SkinnedMeshSource[] | null {
  return meshesIfLoaded(mesh)?.map(sourceOf) ?? null;
}

function sameMeshes(a: readonly ModelMesh[], b: readonly ModelMesh[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

interface PaletteUse {
  readonly palette: PaletteId;
  readonly key: object;
  readonly skeleton: GameObject | null;
  users: number;
  /** The version last written (null: never). */
  version: number | null;
  /** Joints the last write covered. */
  joints: number;
  /** The palette last written (bounds read it this frame). */
  data: Float32Array | null;
  /** The identity-padded copy `paletteFor` last wrote (reused while the joints hold). */
  padded: Float32Array | null;
  uploadedAt: number;
  /** Joints this frame's visible draws read; reset each frame. */
  want: number;
  seenAt: number;
}

/** @internal One model mesh of a renderer, as the per-view choices see it. */
export interface LevelDraw {
  /** Levels it has. */
  readonly levels: number;
  /** The drawable that draws `level` (clamped to its last level, ADR 0542 §2). */
  drawable(level: number): DrawableId;
  /** Enable exactly the levels in `mask` (bit i = level i), or only level 0 with null. */
  show(mask: number | null): void;
}

interface DrawState {
  readonly draw: SkinnedDrawable;
  readonly level: LevelDraw;
  /** Every drawable it has drawn as (level 0, and the levels asked for since). */
  readonly all: DrawableId[];
  readonly joints: readonly number[];
  readonly needed: number;
  readonly rest: Box6;
  readonly reach: Float32Array;
  /** The bounds it last set (rewritten in place) and the morphed rest box they're made from. */
  readonly bounds: Box6;
  readonly morphed: Box6;
  /** Dispatch at the next visible sync whatever changed (new, or its palette was swapped). */
  dirty: boolean;
  /** The palette write (its frame) it last skinned with: a draw hidden through a write catches up when shown. */
  skinnedWith: number;
}

/** @internal One renderer as {@link SkinningSync.list} gives it (read-only; current as of the latest sync). */
export interface SkinnedRendererState {
  readonly renderer: SkinnedRenderer;
  /** Its draws' level-0 drawables (empty until its model has loaded). */
  readonly drawables: readonly DrawableId[];
  /** Its model meshes with their levels (empty until its model has loaded). */
  readonly levels: readonly LevelDraw[];
  /** Whether it shows now: active and enabled, with draws. */
  readonly shows: boolean;
}

interface Entry extends SkinnedRendererState {
  sources: readonly SkinnedMeshSource[] | null;
  draws: DrawState[];
  drawables: DrawableId[];
  levels: LevelDraw[];
  shows: boolean;
  palette: PaletteUse | null;
  weights: number[];
  placed: Float32Array | null;
  visible: boolean;
  /** `fixed` bounds, rewritten in place each frame. */
  readonly fixed: Box6;
}

function sameSources(a: readonly SkinnedMeshSource[] | null, b: readonly SkinnedMeshSource[] | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i]!.model !== b[i]!.model) return false;
  return true;
}

function sameWeights(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const scratch = new Float32Array(48);

/** The materials request handed to each draw (`setMaterials` copies what it keeps), rewritten per renderer. */
const request: { mesh: string; material: string; materials: readonly string[] | undefined } = { mesh: "", material: "", materials: undefined };

const NO_LEVELS: readonly LevelDraw[] = [];

/** @internal Mirrors SkinnedMeshRenderers into `skin` (the renderer's skinning drawer). */
export class SkinningSync {
  private readonly entries = new Map<SkinnedRenderer, Entry>();
  /** The entries in the order they were made (what the per-frame walks index). */
  private readonly entryList: Entry[] = [];
  private readonly palettes = new Map<object, PaletteUse>();
  /** The palettes in the order they were made. */
  private readonly paletteList: PaletteUse[] = [];
  private frame = 0;
  /** The drawables of every draw (level 0, and levels made since): what a per-view drawing owns. */
  private readonly owned = new Set<DrawableId>();

  constructor(
    private readonly skin: SkinHost,
    private readonly scene: SkinnedScene,
    private readonly resolve: SkinnedMeshResolver = modelSkinnedMeshes,
  ) {}

  /** Once a frame, before the renderer draws: every SkinnedMeshRenderer of `world`. */
  sync(world: World): void {
    const frame = ++this.frame;
    const palettes = this.paletteList;
    for (let i = 0; i < palettes.length; i++) palettes[i]!.want = 0;
    const renderers = this.scene.renderers(world);
    for (let i = 0; i < renderers.length; i++) this.prepare(renderers[i]!, frame);
    for (let i = 0; i < palettes.length; i++) if (palettes[i]!.seenAt === frame) this.upload(world, palettes[i]!, frame);
    let dispatched = false;
    for (let i = 0; i < renderers.length; i++) {
      const r = renderers[i]!;
      const e = this.entries.get(r);
      if (e?.visible && this.update(world, r, e)) dispatched = true;
    }
    if (dispatched) this.skin.endDispatches();
  }

  /** A SkinnedMeshRenderer went: its draws and its share of the palette go. */
  release(r: SkinnedRenderer): void {
    const e = this.entries.get(r);
    if (!e) return;
    this.disposeDraws(e);
    this.releasePalette(e);
    this.entries.delete(r);
    this.entryList.splice(this.entryList.indexOf(e), 1);
  }

  /** Each renderer with its drawables, and whether it shows now. */
  *renderers(): Iterable<{ renderer: SkinnedRenderer; drawables: DrawableId[]; visible: boolean }> {
    for (const e of this.entryList) yield { renderer: e.renderer, drawables: e.drawables.slice(), visible: e.shows };
  }

  /**
   * Every renderer, in the order `renderers` gives them, without making anything: what the render feature walks each
   * frame. The array and its states are the sync's own, current until the next `sync` or `release`.
   */
  list(): readonly SkinnedRendererState[] {
    return this.entryList;
  }

  /** A renderer's model meshes with their levels (empty until its model has loaded). */
  levelDraws(r: SkinnedRenderer): readonly LevelDraw[] {
    return this.entries.get(r)?.levels ?? NO_LEVELS;
  }

  /** The renderer drawing `drawable` at any level, or null. */
  rendererOf(drawable: DrawableId): SkinnedRenderer | null {
    for (const [r, e] of this.entries) if (e.draws.some((d) => d.all.includes(drawable))) return r;
    return null;
  }

  /** Whether `drawable` is one any renderer draws (level 0 or a level made since). */
  owns(drawable: DrawableId): boolean {
    return this.owned.has(drawable);
  }

  /** Whether every renderer's model has loaded. */
  loaded(): boolean {
    for (const [r, e] of this.entries) if (r.mesh && e.sources === null) return false;
    return true;
  }

  dispose(): void {
    for (const r of [...this.entries.keys()]) this.release(r);
    for (const p of this.palettes.values()) this.skin.freePalette(p.palette);
    this.palettes.clear();
    this.paletteList.length = 0;
  }

  // --- steps -----------------------------------------------------------------------------------------------

  /** Draws, palette, visibility, shadows and materials of one renderer. */
  private prepare(r: SkinnedRenderer, frame: number): void {
    let e = this.entries.get(r);
    if (!e) {
      e = { renderer: r, sources: null, draws: [], drawables: [], levels: [], shows: false, palette: null, weights: [], placed: null, visible: false, fixed: [0, 0, 0, 0, 0, 0] };
      this.entries.set(r, e);
      this.entryList.push(e);
    }
    if (anyLost(e.draws)) {
      this.disposeDraws(e);
      e.sources = null;
    }
    const sources = this.resolve(r);
    if (!sameSources(sources, e.sources)) {
      this.disposeDraws(e);
      e.sources = sources;
      e.weights = [];
      e.draws = (sources ?? []).map((s) => this.createDraw(s, `${r.node.name}:${s.model.name}`, r));
      e.drawables = e.draws.map((d) => d.draw.drawable);
      e.levels = e.draws.map((d) => d.level);
    }
    const skeleton = this.scene.skeletonOf(r);
    const key = skeleton ?? r;
    if (!e.palette || e.palette.key !== key) {
      this.releasePalette(e);
      e.palette = this.acquirePalette(key, skeleton);
    }
    const p = e.palette;
    e.visible = r.isActiveAndEnabled;
    e.shows = e.visible && e.draws.length > 0;
    request.mesh = r.mesh;
    request.material = r.material;
    request.materials = r.materials;
    const draws = e.draws;
    for (let i = 0; i < draws.length; i++) {
      const d = draws[i]!.draw;
      d.setPalette(p.palette);
      d.setEnabled(e.visible);
      d.setShadows(r.castShadows, r.receiveShadows);
      d.setLayer(r.node.layer);
      d.setMaterials(request);
    }
    if (!e.shows) return;
    p.seenAt = frame;
    for (let i = 0; i < draws.length; i++) p.want = Math.max(p.want, draws[i]!.needed);
  }

  /** Write a palette when its skeleton's matrices changed, or its draws read more joints than it holds. */
  private upload(world: World, p: PaletteUse, frame: number): void {
    const version = p.skeleton ? this.scene.matrices.version(world, p.skeleton) : 0;
    if (p.version === version && p.want <= p.joints) return;
    const m = p.skeleton ? this.scene.matrices.matrices(world, p.skeleton) : null;
    const joints = Math.max(p.want, m ? Math.floor(m.length / 12) : 0, 1);
    const data = paletteFor(m, joints, p.padded);
    if (data !== m) p.padded = data;
    this.skin.writePalette(p.palette, data);
    p.version = version;
    p.joints = joints;
    p.data = data;
    p.uploadedAt = frame;
  }

  /** Dispatch, place and bound a visible renderer's draws. Returns whether any dispatched. */
  private update(world: World, r: SkinnedRenderer, e: Entry): boolean {
    const p = e.palette!;
    const weights = r.morphWeights;
    const weightsChanged = !sameWeights(e.weights, weights);
    if (weightsChanged) {
      // The entry's own copy, rewritten in place (the draws copy what they keep).
      const own = e.weights;
      own.length = weights.length;
      for (let i = 0; i < weights.length; i++) own[i] = weights[i]!;
    }
    let dispatched = false;
    const draws = e.draws;
    for (let i = 0; i < draws.length; i++) {
      const d = draws[i]!;
      if (weightsChanged) d.draw.setMorphWeights(e.weights);
      if (!(d.skinnedWith !== p.uploadedAt || weightsChanged || d.dirty)) continue;
      d.draw.dispatch();
      d.dirty = false;
      d.skinnedWith = p.uploadedAt;
      dispatched = true;
      if (r.boundsMode !== "fixed") d.draw.setBounds(skinnedBox(morphedBox(d.rest, d.reach, e.weights, d.morphed), p.data!, d.joints, d.bounds));
    }
    // Placement: the skeleton node's world matrix (else the renderer's own).
    const placeNode = p.skeleton ?? r.node;
    const wm = renderSpace(world).matrix(world, placeNode.entity);
    const o = placeNode.entity * 16;
    let moved = !e.placed;
    if (e.placed) for (let k = 0; k < 16 && !moved; k++) moved = e.placed[k] !== wm[o + k];
    if (moved) {
      const placed = (e.placed ??= new Float32Array(16));
      for (let k = 0; k < 16; k++) placed[k] = wm[o + k]!;
      for (let i = 0; i < draws.length; i++) draws[i]!.draw.setWorldMatrix(placed, 0);
    }
    if (r.boundsMode === "fixed") {
      const box = this.fixedBox(world, r, p.skeleton, e.fixed);
      for (let i = 0; i < draws.length; i++) draws[i]!.draw.setBounds(box);
    }
    return dispatched;
  }

  /** `boundsCenter`/`boundsSize` around the renderer's node, in the skeleton's model space, into `out`. */
  private fixedBox(world: World, r: SkinnedRenderer, skeleton: GameObject | null, out: Box6): Box6 {
    const c = r.boundsCenter;
    const s = r.boundsSize;
    const local = fixedLocal;
    local[0] = c.x - s.x / 2;
    local[1] = c.y - s.y / 2;
    local[2] = c.z - s.z / 2;
    local[3] = c.x + s.x / 2;
    local[4] = c.y + s.y / 2;
    local[5] = c.z + s.z / 2;
    if (!skeleton || skeleton === r.node) return copyInto(local, out);
    // scratch[0..16) = skeleton⁻¹, [16..32) = renderer world, [32..48) = skeleton⁻¹ × renderer.
    const wm = renderSpace(world).matrix(world, skeleton.entity);
    if (!Mat4.invert(scratch, 0, wm, skeleton.entity * 16)) return copyInto(local, out);
    const rm = renderSpace(world).matrix(world, r.node.entity);
    const ro = r.node.entity * 16;
    for (let k = 0; k < 16; k++) scratch[16 + k] = rm[ro + k]!;
    Mat4.multiply(scratch, 32, scratch, 0, scratch, 16);
    return transformBox(local, scratch, 32, out);
  }

  // --- helpers ---------------------------------------------------------------------------------------------

  private createDraw(s: SkinnedMeshSource, name: string, r: SkinnedRenderer): DrawState {
    const g = s.geometry;
    // (the renderer is the draw's LOD member: a drawer that chooses levels itself finds its group through it)
    const draw = this.skin.create(s, name, r);
    const all: DrawableId[] = [draw.drawable];
    this.owned.add(draw.drawable);
    const levels = draw.levelCount;
    const level: LevelDraw = {
      levels,
      drawable: (l) => {
        const d = l > 0 ? draw.level(Math.min(l, levels - 1)) : draw.drawable;
        if (!all.includes(d)) {
          all.push(d);
          this.owned.add(d);
        }
        return d;
      },
      show: (mask) => draw.showLevels(mask),
    };
    const rest = restBox(g);
    return { draw, level, all, joints: usedJoints(g), needed: jointsNeeded(g), rest, reach: morphReach(g), bounds: [...rest], morphed: [...rest], dirty: true, skinnedWith: -1 };
  }

  private disposeDraws(e: Entry): void {
    for (const d of e.draws) {
      for (const m of d.all) this.owned.delete(m);
      d.draw.dispose();
    }
    if (e.draws.length) {
      e.draws = [];
      e.drawables = [];
      e.levels = [];
    }
    e.shows = false;
    e.placed = null;
  }

  private acquirePalette(key: object, skeleton: GameObject | null): PaletteUse {
    let p = this.palettes.get(key);
    if (!p) {
      p = { palette: this.skin.palette(skeleton ? `skeleton ${skeleton.name}` : "bind pose"), key, skeleton, users: 0, version: null, joints: 0, data: null, padded: null, uploadedAt: -1, want: 0, seenAt: -1 };
      this.palettes.set(key, p);
      this.paletteList.push(p);
    }
    p.users++;
    return p;
  }

  private releasePalette(e: Entry): void {
    const p = e.palette;
    if (!p) return;
    e.palette = null;
    for (const d of e.draws) d.dirty = true; // a new palette: skin again
    if (--p.users > 0) return;
    this.skin.freePalette(p.palette);
    this.palettes.delete(p.key);
    this.paletteList.splice(this.paletteList.indexOf(p), 1);
  }
}

/** Whether any of `draws` lost its device. */
function anyLost(draws: readonly DrawState[]): boolean {
  for (let i = 0; i < draws.length; i++) if (draws[i]!.draw.lost) return true;
  return false;
}

/** The fixed bounds in the renderer's own space (rewritten per call). */
const fixedLocal: Box6 = [0, 0, 0, 0, 0, 0];

function copyInto(box: Box6, out: Box6): Box6 {
  for (let k = 0; k < 6; k++) out[k] = box[k];
  return out;
}
