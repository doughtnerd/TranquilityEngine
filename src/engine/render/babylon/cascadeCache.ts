/**
 * Cascaded shadow maps that keep their still casters (ADR 0741): the WebGPU backend's part of
 * `lights/cachedCascade.ts`, which decides per cascade what is drawn. Elsewhere cascades are drawn whole each frame.
 *
 * A cached generator draws its cascades a little wider than Babylon would and leaves them where they were while they still
 * hold the view; a cascade with nothing to draw has no pass at all. Before movers are first drawn over a cascade its
 * texture layers are copied whole (`cascadeCopy.ts`); from then on only the rectangles movers drew in are put back.
 *
 * Relies on Babylon internals (the cascaded generator's matrices and extents, `RenderTargetTexture._renderToTarget`):
 * re-check on each Babylon upgrade. Not public API (ADR 0010).
 */
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { CascadedShadowGenerator } from "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator.js";
import type { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture.js";
import type { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { EventState } from "@babylonjs/core/Misc/observable.js";
import { CASCADE_GUARD, CachedCascade } from "../lights/cachedCascade";
import { resetCasterMotion, stepCasterMotion, type CasterMotion } from "../lights/casterMotion";
import { skippedDraws } from "./asyncPipelines";
import { CascadeCopy } from "./cascadeCopy";
import { thinInstancesVersion } from "./localShadows";
import { fadesIn } from "./lodFade";
import { shadowMoves } from "./movingShadows";
import type { Casters, CascadeExpander, CustomRenderList } from "./shadowCulling";
import type { Sink } from "./refill";

/** The parts of Babylon 9.32's cascaded generator this drives. */
interface Cascades {
  _computeMatrices(): void;
  _computeShadowCastersBoundingInfo(): void;
  _splitFrustum(): void;
  _breaksAreDirty: boolean;
  freezeShadowCastersBoundingInfo: boolean;
  _computeCascadeFrustum(cascade: number): void;
  _cascadeMinExtents: Vector3[];
  _cascadeMaxExtents: Vector3[];
  _frustumCenter: Vector3[];
  _viewMatrices: Matrix[];
  _projectionMatrices: Matrix[];
  _transformMatrices: Matrix[];
  _transformMatricesAsArray: Float32Array;
  isReady(...args: unknown[]): boolean;
}

interface Target {
  _renderToTarget(face: number, postProcess: boolean, dump: boolean, layer?: number): void;
}

/** No movers, no casters. */
const NONE: never[] = [];

/** A caster with a mesh of its own, as last seen; its motion (`casterMotion.ts`'s rule) with it. */
interface Seen extends CasterMotion {
  flag: number;
  thin: number;
  material: unknown;
  at: number;
  /** Where it stood when it became still. */
  readonly box: number[];
}

/** A first sight of a caster on `frame`. */
function seenAt(frame: number, flag: number, thin: number, material: unknown): Seen {
  const s: Seen = { flag, thin, material, at: frame, box: [], movedAt: 0, settle: 0, still: false };
  resetCasterMotion(s, frame);
  return s;
}

/**
 * Follows the casters that have a mesh of their own (those that stand for many are followed by their expander): which
 * move, and where still ones came, went or changed.
 */
function pushAll(out: Sink<number>, values: readonly number[]): void {
  for (let i = 0; i < values.length; i++) out.push(values[i]!);
}

export class CasterWatch {
  private readonly seen = new Map<AbstractMesh, Seen>();
  private frame = 0;

  /**
   * Read this frame's casters, adding to `changed` the boxes where still ones aren't as they were. `again`: a second read
   * in the same frame (the list as it stands later in it), which counts no frame: it adds only what changed since the
   * first, a caster gone from the list or new to it among them.
   */
  read(meshes: readonly AbstractMesh[], expander: CascadeExpander | null, changed: Sink<number>, again = false): void {
    const frame = again ? this.frame : ++this.frame;
    for (let k = 0; k < meshes.length; k++) {
      const mesh = meshes[k]!;
      if (!mesh || expander?.claims(mesh) || !mesh.isEnabled() || !mesh.isVisible) continue;
      mesh.computeWorldMatrix();
      const flag = mesh.getWorldMatrix().updateFlag, thin = thinInstancesVersion(mesh), material = mesh.material;
      let s = this.seen.get(mesh);
      if (!s) this.seen.set(mesh, (s = seenAt(frame, flag, thin, material)));
      s.at = frame;
      const moved = s.flag !== flag || s.thin !== thin;
      s.flag = flag;
      s.thin = thin;
      // A fade batch's instance changes its dither every frame (ADR 0542 §4, `lodFadeShadows.ts`).
      const source = (mesh as { sourceMesh?: AbstractMesh }).sourceMesh ?? mesh;
      const always = !!mesh.skeleton || !!mesh.morphTargetManager || shadowMoves(material) || fadesIn(source);
      const was = s.still;
      const still = stepCasterMotion(s, frame, moved, always);
      const newMaterial = s.material !== material;
      if (was && (!still || newMaterial)) pushAll(changed, s.box);
      s.material = material;
      if (!still || (was && !newMaterial)) continue;
      const { minimumWorld: lo, maximumWorld: hi } = mesh.getBoundingInfo().boundingBox;
      s.box.length = 0;
      s.box.push(lo.x, lo.y, lo.z, hi.x, hi.y, hi.z);
      pushAll(changed, s.box);
    }
    // Those gone since: `forEach` with a callback made once (a Map's `for…of` allocates its iterator each frame).
    this.sweeping = changed;
    this.seen.forEach(this.sweep);
    this.sweeping = null;
  }

  private sweeping: Sink<number> | null = null;
  private readonly sweep = (s: Seen, mesh: AbstractMesh): void => {
    if (s.at === this.frame) return;
    if (s.still) pushAll(this.sweeping!, s.box);
    this.seen.delete(mesh); // Map's forEach visits what's left as it was
  };

  moves(mesh: AbstractMesh): boolean {
    return !this.seen.get(mesh)?.still;
  }
}

/** Where a cascade was drawn: what Babylon worked out for it then. */
interface Drawn {
  view: Matrix;
  projection: Matrix;
  transform: Matrix;
  min: Vector3;
  max: Vector3;
}

/** @internal One cascaded generator's cascades, kept from frame to frame. */
export class CascadeCache {
  private cascades: CachedCascade[] = [];
  private drawn: Drawn[] = [];
  private map: RenderTargetTexture | null = null;
  private copy: CascadeCopy | null = null;
  private settings = "";
  /** What the pass being drawn lists, and whether it starts from a cleared map. */
  private which: Casters = "all";
  private cleared = true;
  /** The list of the next pass, when it was made already. */
  private given: AbstractMesh[] | null = null;
  private unready = 0;
  /** Draw every cascade whole (a warm-up compiles every caster's shader). */
  whole = false;
  /** Where the movers listed last stand, six numbers each. */
  private readonly movers: number[] = [];
  /**
   * Movers drawn into the map by something other than its casters list (the cluster casters, `clusterShadows.ts`): appends
   * the boxes of those reaching cascade `layer` to `out`. A cascade they reach gets its movers pass even with no classic
   * mover, and where they stood is taken away the next frame, as a classic mover's.
   */
  moreMovers: ((layer: number, out: number[]) => void) | null = null;
  /**
   * The render core's movers (ADR 0827, task P7b): the boxes (six numbers each) of the casters the core draws over the
   * map after Babylon's task, in a frame the core drew (`coreDrew`). Like `moreMovers`, where they stood is taken away
   * the next frame. Extra boxes cost a little texture copying; a missing one would leave a trail.
   */
  readonly coreMovers: number[] = [];

  /**
   * Ruling R50: the engine frame (`frameId`) the cascades were fitted in ahead of the map's draw (`fit`), and the one
   * the cascades' first draws were decided in (`decide`); and what was decided.
   */
  private fittedAt = -1;
  private fitting = false;
  private decidedAt = -1;
  private readonly firsts: ("all" | "still" | "nothing")[] = [];
  /**
   * Ruling R49: the engine frame in which the render core drew the still (or all) casters of the cascades first; and
   * the layers it left to Babylon's task in that frame (ruling R59, bit `n`: layer `n`), which the task draws whole.
   */
  private coreDrewAt = -1;
  private coreLeft = 0;
  /** The layer being drawn (`draw`), which the clear's observer asks after. */
  private drawing = 0;
  private readonly engine: AbstractEngine;

  /** Whether `engine` can keep cascades. */
  static supported(engine: AbstractEngine): boolean {
    return engine.isWebGPU && !!(engine as unknown as { _device?: unknown })._device;
  }

  constructor(private readonly generator: CascadedShadowGenerator) {
    const g = generator as unknown as Cascades;
    this.engine = generator.getLight().getScene().getEngine();
    const fit = g._computeCascadeFrustum, compute = g._computeMatrices, isReady = g.isReady;
    g._computeCascadeFrustum = (i) => {
      fit.call(g, i);
      g._cascadeMinExtents[i]!.scaleInPlace(1 + CASCADE_GUARD);
      g._cascadeMaxExtents[i]!.scaleInPlace(1 + CASCADE_GUARD);
    };
    g._computeMatrices = () => {
      // Fitted ahead in this frame (`fit`): the map's own call, when it draws, keeps what was fitted, so `place` runs once.
      if (!this.fitting && this.fittedAt === this.engine.frameId) return;
      compute.call(g);
      for (let i = 0; i < this.cascades.length; i++) this.place(g, i);
    };
    g.isReady = (...args) => {
      const ready = isReady.apply(g, args);
      if (!ready) this.unready++;
      return ready;
    };
  }

  /**
   * Each frame, before the map draws: where still casters changed, and what else the map is drawn with (`settings`).
   * Called again in a frame whose first draws were decided already (`decide`), with what changed since: each cascade it
   * makes stale is decided again, and the map's draw goes by the new decision.
   */
  update(changed: readonly number[], settings: string): void {
    const map = this.generator.getShadowMap();
    if (map && map !== this.map) this.hook(map);
    for (const c of this.cascades) {
      if (settings !== this.settings) c.forget();
      else c.changed(changed);
    }
    this.settings = settings;
    if (this.decidedAt === this.engine.frameId) {
      const n = Math.min(this.cascades.length, this.firsts.length);
      for (let layer = 0; layer < n; layer++) this.firsts[layer] = this.firstOf(this.cascades[layer]!);
    }
  }

  /**
   * Ruling R50: fits this frame's cascades now, ahead of the map's draw, as the generator fits them when the map binds
   * (the casters' bounds, the split if it changed, the matrices, and each cascade placed by the cache): the render core
   * draws with these matrices before Babylon's task does. The generator's own fit in the same frame then keeps them.
   * Call after `update`. Once a frame; a second call in the frame does nothing.
   */
  fit(): void {
    const frame = this.engine.frameId;
    if (this.fittedAt === frame) return;
    const g = this.generator as unknown as Cascades;
    if (!g.freezeShadowCastersBoundingInfo) g._computeShadowCastersBoundingInfo();
    if (g._breaksAreDirty) g._splitFrustum();
    this.fitting = true;
    try {
      g._computeMatrices();
    } finally {
      this.fitting = false;
    }
    this.fittedAt = frame;
  }

  /**
   * Ruling R49: decides now, for this frame, what each cascade's draw starts with: every caster on a cleared layer
   * ("all"), the still casters on a cleared layer ("still"), or nothing, the layer kept ("nothing"), as the map's draw
   * decides it. The draw then takes what was decided here, so the render core and Babylon's task go by one decision.
   * Call after `fit`. Once a frame: the same array, a cascade a value, until the next frame.
   */
  decide(): readonly ("all" | "still" | "nothing")[] {
    const frame = this.engine.frameId;
    if (this.decidedAt === frame) return this.firsts;
    const n = this.cascades.length;
    for (let layer = 0; layer < n; layer++) this.firsts[layer] = this.firstOf(this.cascades[layer]!);
    this.firsts.length = n;
    this.decidedAt = frame;
    return this.firsts;
  }

  /**
   * Ruling R49: the render core drew this frame's still (or all) casters into every cascade the decision clears, before
   * Babylon's task: the task's clears are skipped, and the core's movers (`coreMovers`) are taken away next frame. But
   * the cascades of `left` (ruling R59, bit `n`: layer `n`), which the core neither cleared nor drew: the task draws
   * those whole, clears included, as in a frame the core did not draw.
   */
  coreDrew(left = 0): void {
    this.coreDrewAt = this.engine.frameId;
    this.coreLeft = left;
  }

  /**
   * What the layers hold can't be trusted (the render core's movers were not drawn over them, its seam 1 having failed):
   * from the next frame's decision on, every cascade is drawn again from a cleared layer (its still casters, its copy
   * taken again, then its movers), as after a change of settings.
   */
  redraw(): void {
    for (const c of this.cascades) c.forget();
  }

  /** Whether the render core drew cascade `layer` first this frame (`coreDrew`). */
  private coreDrewInto(layer: number): boolean {
    return this.coreDrewAt === this.engine.frameId && ((this.coreLeft >>> layer) & 1) === 0;
  }

  /** In a warm-up, and while the map can't be copied yet, the cascade is drawn whole. */
  private firstOf(c: CachedCascade): "all" | "still" | "nothing" {
    if (this.whole || !this.copy?.ready()) {
      c.forget();
      return "all";
    }
    return c.first();
  }

  /** What the list being made is for (`cascadeCasterList`). */
  readonly wanted = (): Casters => this.which;
  /** Where the movers of the list being made are to be noted. */
  readonly standing = (): number[] | null => (this.which === "moving" ? this.movers : null);

  /** `list`, unless this has it already. */
  wrap(list: CustomRenderList): CustomRenderList {
    return (layer, meshes, length) => this.given ?? list(layer, meshes, length);
  }

  private place(g: Cascades, i: number): void {
    const min = g._cascadeMinExtents[i]!, max = g._cascadeMaxExtents[i]!;
    const view = g._viewMatrices[i]!, projection = g._projectionMatrices[i]!, transform = g._transformMatrices[i]!;
    const stays = this.cascades[i]!.place({ centre: g._frustumCenter[i]!, radius: max.x / (1 + CASCADE_GUARD), view: view.m, near: min.z, far: max.z });
    if (!stays) {
      this.drawn[i] = { view: view.clone(), projection: projection.clone(), transform: transform.clone(), min: min.clone(), max: max.clone() };
      return;
    }
    const was = this.drawn[i]!;
    view.copyFrom(was.view);
    projection.copyFrom(was.projection);
    transform.copyFrom(was.transform);
    transform.copyToArray(g._transformMatricesAsArray, i * 16);
    min.copyFrom(was.min);
    max.copyFrom(was.max);
  }

  /** A generator makes a new map when its size or filter changes: nothing is kept of the old one. */
  private hook(map: RenderTargetTexture): void {
    this.copy?.dispose();
    this.map = map;
    const size = map.getRenderWidth(), n = this.generator.numCascades;
    this.cascades = Array.from({ length: n }, (_, i) => new CachedCascade(size, i / n));
    this.drawn = [];
    const copy = (this.copy = new CascadeCopy(this.generator, map, size));
    map.onDisposeObservable.addOnce(() => {
      copy.dispose();
      if (this.copy === copy) this.copy = null;
    });
    // First: it can skip the generator's clear.
    map.onClearObservable.add((_engine: unknown, event: EventState) => {
      if (!this.cleared || this.coreDrewInto(this.drawing)) event.skipNextObservers = true;
    }, undefined, true);
    const target = map as unknown as Target;
    const draw = target._renderToTarget;
    target._renderToTarget = (face, postProcess, dump, layer = 0) => this.draw(layer, () => draw.call(map, face, postProcess, dump, layer));
  }

  private draw(layer: number, draw: () => void): void {
    const map = this.map!, c = this.cascades[layer]!, scene = map.getScene()!, engine = scene.getEngine();
    this.drawing = layer;
    // What was decided ahead in this frame (`decide`), else decided now.
    const first = this.decidedAt === engine.frameId ? (this.firsts[layer] ?? "all") : this.firstOf(c);
    const copy = this.copy;
    if (first === "all") {
      this.which = "all";
      draw();
      return;
    }
    if (first === "still") {
      this.which = "still";
      const unready = this.unready, skipped = skippedDraws(engine);
      draw();
      scene.incrementRenderId();
      scene.resetCachedMaterial();
      c.drew(this.unready === unready && skippedDraws(engine) === skipped);
    }
    this.which = "moving";
    this.movers.length = 0;
    const list = map.renderList ? (map.getCustomRenderList?.(layer, map.renderList, map.renderList.length) as AbstractMesh[] | null) : null;
    const listed = this.movers.length;
    this.moreMovers?.(layer, this.movers);
    // The core's movers, in a layer it drew: in one it left, Babylon's task draws them and its list notes where.
    if (this.coreDrewInto(layer)) pushAll(this.movers, this.coreMovers);
    const any = !!list?.length || this.movers.length > listed;
    const { save, restore } = c.movers(any ? this.movers : NONE);
    if (save) copy!.save(layer);
    else if (restore.length) copy!.restore(layer, restore);
    if (any) {
      this.given = list ?? NONE;
      this.cleared = false;
      try {
        draw();
      } finally {
        this.given = null;
        this.cleared = true;
      }
    }
    this.which = "all";
  }
}
