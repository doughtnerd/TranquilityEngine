/**
 * The render core's feeds of a scene (ADR 0827, ADR 0829; seam S4 of the proof's plan): where the adapter's features
 * put the feeds they run the core with, and where they find each other's.
 *
 * The renderer makes the core's host for its scene with this list (`CoreHost.create(coreFeedsOf(scene))`), and the
 * host runs the feeds in it every frame, in the order they were offered. A feature offers its feed when it is made,
 * whether a host exists or not: offering loads nothing and runs nothing, and with every switch of
 * `Graphics.renderCore` off no host is ever made. This file imports only types, so it is in the product with the
 * switches off at the cost of a few WeakMaps; what a feed needs of the core it imports when a host first asks it to
 * load (`CoreFeed.load`).
 *
 * **What a later feed reads.** The mesh feature's feed ({@link offerMeshFeed}) is offered first (the feature is made
 * with the renderer), so by the time any other feed runs in a frame the scene's rows, the view rows, the view inputs
 * and the pass rows are written. That feed's two objects are found here once its code has loaded:
 * {@link coreMeshRowsOf} (which batch row is which draw, which model mesh has which mesh row) and
 * {@link coreViewRowsOf} (which view and pass has which row).
 *
 * **The meshes' residency** (task C8b; `api-and-models.md` section 5.4, ruling R12). Where the editor picks
 * ({@link keepMeshesForPicking}: the renderer's editor context is in use) every mesh is `keptForPicking`: the core keeps
 * a CPU copy of its positions and indices, and its ray query answers the editor's picking on triangles
 * (`editorViewport.ts`). In a game no mesh is kept, and nothing is handed over for it. The mesh feed offers, right
 * after itself, the picking geometry feed (`core/assetsMeshes.ts`'s `PickingGeometryFeed`), which with `extraction`
 * on and no device in the core hands the kept meshes' positions over, and otherwise writes their rows' `HAS_CPU_COPY`
 * alone, before the cascades' feed commits their bytes on the core's device.
 *
 * Internal: never part of the public API.
 */
import type { PickingGeometryFeed } from "../core/assetsMeshes";
import type { CoreFeed } from "../core/feeds";
import type { MeshData } from "../../scene/models";
import type { CoreBatchFeed } from "./coreBatchFeed";
import type { CascadeSource, CoreCascades } from "./coreCascades";
import type { CoreCasterFeed } from "./coreCasterFeed";
import type { CoreMeshRows, RowSource } from "./coreMeshRows";
import type { CoreViewRows, ViewSource } from "./coreViewRows";
import type { MeshBatches } from "./meshBatches";

/** By scene, weakly: a list goes with its scene. */
const offered = new WeakMap<object, CoreFeed[]>();
const rows = new WeakMap<object, { meshes: CoreMeshRows; views: CoreViewRows }>();
/**
 * By scene: the number of the frame whose core frame the mesh feature ran itself ({@link coreFramePlanned}), and whether
 * it ran it for the frame being drawn (until the renderer asks, {@link coreFrameTaken}).
 */
const planned = new WeakMap<object, { frame: number; ran: boolean }>();
/** By scene: the thin batches the batch feed was offered with ({@link coreBatchesOf}). */
const thin = new WeakMap<object, MeshBatches>();
/**
 * By scene: counts the core's frames (the mesh feed's `prepare`, the first of every frame), and the count of the one
 * whose lists the batch feed applied to the batches' sources ({@link coreListsFilled}).
 */
const lists = new WeakMap<object, { frame: number; filled: number }>();
/** By scene: whether its meshes are kept for picking ({@link keepMeshesForPicking}), and a count of its changes. */
const residencies = new WeakMap<object, { kept: boolean; version: number }>();
/**
 * By scene: the engine of its cascades' feed while one is offered ({@link offerCascadeFeed}). Where that engine shares
 * its device, the core may hold the device, and the meshes' bytes are the cascades' to hand over.
 */
const cascadeEngines = new WeakMap<object, object>();

function residencyOf(scene: object): { kept: boolean; version: number } {
  let r = residencies.get(scene);
  if (!r) residencies.set(scene, (r = { kept: false, version: 0 }));
  return r;
}

/**
 * The renderer's, once its editor context is in use (the editor's picking, `editorViewport.ts`): every mesh of `scene`
 * is `keptForPicking` from then on, so the render core keeps a CPU copy of it and answers the editor's picking on its
 * triangles. Never called in a game, whose meshes the core keeps no copy of. Costs nothing while no core host runs.
 */
export function keepMeshesForPicking(scene: object): void {
  const r = residencyOf(scene);
  if (r.kept) return;
  r.kept = true;
  r.version++;
}

/** The feeds offered for `scene`, in the order they were offered: the list itself, which a host of the scene runs. */
export function coreFeedsOf(scene: object): readonly CoreFeed[] {
  let feeds = offered.get(scene);
  if (!feeds) offered.set(scene, (feeds = []));
  return feeds;
}

/** Offers `feed` to the host of `scene`, now or whenever there is one. Returns the call that takes it back. */
export function offerCoreFeed(scene: object, feed: CoreFeed): () => void {
  (coreFeedsOf(scene) as CoreFeed[]).push(feed);
  return () => {
    const list = offered.get(scene);
    const at = list ? list.indexOf(feed) : -1;
    if (at >= 0) list!.splice(at, 1);
  };
}

/**
 * The mesh feature's rows of `scene` in the core (`coreMeshRows.ts`), or null while their code has not loaded (no
 * host was ever made for the scene) or the feature is gone.
 */
export function coreMeshRowsOf(scene: object): CoreMeshRows | null {
  return rows.get(scene)?.meshes ?? null;
}

/** The frame's view and pass rows of `scene` in the core (`coreViewRows.ts`), or null as {@link coreMeshRowsOf}. */
export function coreViewRowsOf(scene: object): CoreViewRows | null {
  return rows.get(scene)?.views ?? null;
}

/**
 * The mesh feature's feed: the scene's rows and the frame's views and passes, from what `source` answers. Offers it
 * for `scene` and returns the call that takes it back (the feature is disposed). `loaded` is given the two objects
 * the feature reports its changes to once a host has had the feed load them, and nulls when the feed is taken back;
 * until then the feature has nothing to report to, and pays a null check.
 */
export function offerMeshFeed(scene: object, source: RowSource & ViewSource, loaded: (meshes: CoreMeshRows | null, views: CoreViewRows | null) => void): () => void {
  let meshes: CoreMeshRows | null = null;
  let views: CoreViewRows | null = null;
  let picking: PickingGeometryFeed<MeshData> | null = null;
  let loading: Promise<void> | null = null;
  let gone = false;
  const residency = residencyOf(scene);
  /** The residency's change count the picking feed last looked at. */
  let looked = 0;
  const load = (): Promise<void> =>
    (loading ??= Promise.all([import("./coreMeshRows"), import("./coreViewRows"), import("../core/assetsMeshes"), import("./sharedDevice")]).then(([m, v, a, d]) => {
      if (gone) return;
      meshes = new m.CoreMeshRows(source);
      views = new v.CoreViewRows(source, meshes);
      picking = new a.PickingGeometryFeed<MeshData>(
        meshes,
        () => (residency.kept ? "keptForPicking" : "gpuOnly"),
        () => {
          const engine = cascadeEngines.get(scene);
          return engine !== undefined && d.sharedDeviceOf(engine) !== null ? 1 : 0;
        },
      );
      rows.set(scene, { meshes, views });
      loaded(meshes, views);
    }));
  const take = offerCoreFeed(scene, {
    part: null,
    load,
    prepare(host, capacities, settings) {
      // A frame of the core starts: lists applied to the batches' sources before it are not this frame's.
      const counted = lists.get(scene);
      if (counted) counted.frame++;
      else lists.set(scene, { frame: 1, filled: 0 });
      if (meshes === null) return void load(); // offered to a host made before it: its rows start a frame later
      meshes.prepare(host, capacities);
      views!.prepare(host, capacities, settings);
    },
    write(host) {
      meshes?.write(host);
      views?.write(host);
    },
    apply() {},
    detach(host) {
      meshes?.detach(host);
      views?.detach();
    },
  });
  // Right after the mesh feed, whose rows it reads in the same `write`, and before the cascades' feed, whose commit
  // reads the flags it writes. Runs whichever switch is on; does nothing in a game (no mesh is kept, and the rows'
  // default is no copy).
  const takePicking = offerCoreFeed(scene, {
    part: null,
    load,
    prepare() {},
    write(host) {
      if (picking === null || !residency.kept) return;
      if (looked !== residency.version) {
        looked = residency.version;
        picking.residencyChanged();
        // The marks land in this `write`; the cascades' feed, which commits after it, hands its meshes over again.
        if (meshes) meshes.keptVersion = residency.version;
      }
      picking.write(host);
    },
    apply() {},
    detach() {
      picking?.detach();
      looked = 0;
    },
  });
  return () => {
    gone = true;
    take();
    takePicking();
    meshes?.detach(null);
    views?.detach();
    picking?.detach();
    meshes = views = picking = null;
    rows.delete(scene);
    loaded(null, null);
  };
}

/**
 * The mesh feature's batch feed (the proof's task P5, `coreBatchFeed.ts`): the instances of `batches`' thin batches
 * from the core's lists, while `Graphics.renderCore.extraction` is on. Offers it for `scene` and returns the call that
 * takes it back. As {@link offerMeshFeed}, its code is loaded when a host first asks, and `loaded` is given the feed
 * then (null when it is taken back): the feature runs the core's frame through it while it lists its views.
 */
export function offerBatchFeed(scene: object, batches: MeshBatches, loaded: (feed: CoreBatchFeed | null) => void): () => void {
  let feed: CoreBatchFeed | null = null;
  let loading: Promise<void> | null = null;
  let gone = false;
  const load = (): Promise<void> =>
    (loading ??= import("./coreBatchFeed").then((m) => {
      if (gone) return;
      feed = new m.CoreBatchFeed(scene, batches);
      loaded(feed);
    }));
  const take = offerCoreFeed(scene, {
    part: "extraction",
    load,
    prepare(host, capacities) {
      if (feed === null) return void load(); // offered to a host made before it: it feeds a frame later
      feed.prepare(host, capacities);
    },
    write() {},
    apply(host, summary) {
      feed?.apply(host, summary);
    },
    detach(host) {
      feed?.detach(host);
    },
  });
  thin.set(scene, batches);
  return () => {
    gone = true;
    take();
    feed?.detach(null);
    feed = null;
    if (thin.get(scene) === batches) thin.delete(scene);
    loaded(null);
  };
}

/**
 * Gap G7 (plan §12): a World with no `engine.LODGroup` has no visibility service, so the mesh feature never lists its
 * views and never offers {@link offerBatchFeed}: the core lists nothing in such a World, whatever the switches say.
 * The mesh feature offers this in its place while `Graphics.renderCore.extraction` is on there, so the host knows the
 * part has its feed, and this says once (the first frame a host runs it) why nothing is listed. It does nothing else:
 * it asks for no capacity and reads nothing. Returns the call that takes it back (the World has a LOD group again, the
 * switch went off, or the feature is gone).
 */
export function offerListlessFeed(scene: object): () => void {
  let said = false;
  return offerCoreFeed(scene, {
    part: "extraction",
    prepare() {
      if (said) return;
      said = true;
      console.warn("[myco] Graphics.renderCore.extraction is on, but this World has no LOD group (engine.LODGroup), so it has no visibility service and the render core lists nothing in it: its meshes are listed as with the switch off.");
    },
    write() {},
    apply() {},
    detach() {},
  });
}

/**
 * The thin batches whose pass sources the core's lists fill in `scene` (the ones {@link offerBatchFeed} was given), or
 * null when the scene has none. The caster feed asks them which source of the frame's caster list is which batch's
 * (`MeshBatches.keyOf`, `claims`).
 */
export function coreBatchesOf(scene: object): MeshBatches | null {
  return thin.get(scene) ?? null;
}

/**
 * The batch feed's, in its `apply` (true) and wherever its sources stop holding the core's lists (false): whether the
 * thin batches' pass sources of `scene` hold the lists of the core's frame now running.
 */
export function coreListsApplied(scene: object, applied: boolean): void {
  const counted = lists.get(scene);
  if (counted) counted.filled = applied ? counted.frame : 0;
}

/**
 * Whether the thin batches' pass sources of `scene` hold the lists of the core's last frame: false after a frame the
 * mesh feature listed itself (extraction off, or a frame the batch feed could not apply), whatever an earlier frame
 * left. The caster feed reads the core's caster rows by their place in those sources only then.
 */
export function coreListsFilled(scene: object): boolean {
  const counted = lists.get(scene);
  return counted !== undefined && counted.filled === counted.frame;
}

/**
 * The virtual shadow maps' caster feed (the proof's task P4c, `coreCasterFeed.ts`): while
 * `Graphics.renderCore.casterFeed` is on, the core's caster rows of the batches whose casters the core listed, for the
 * maps' caster table (`virtualShadowCasters.ts`). Offers it for `scene` and returns the call that takes it back. As
 * {@link offerBatchFeed}, its code is loaded when a host first asks, and `loaded` is given the feed then (null when it
 * is taken back): the caster table asks it, each frame, which of the frame's casters the core has rows for.
 */
export function offerCasterFeed(scene: object, loaded: (feed: CoreCasterFeed | null) => void): () => void {
  let feed: CoreCasterFeed | null = null;
  let loading: Promise<void> | null = null;
  let gone = false;
  const load = (): Promise<void> =>
    (loading ??= import("./coreCasterFeed").then((m) => {
      if (gone) return;
      feed = new m.CoreCasterFeed(scene);
      loaded(feed);
    }));
  const take = offerCoreFeed(scene, {
    part: "casterFeed",
    load,
    prepare(host, capacities, settings) {
      if (feed === null) return void load(); // offered to a host made before it: it feeds a frame later
      feed.prepare(host, capacities, settings);
    },
    write() {},
    apply(host, summary) {
      feed?.apply(host, summary);
    },
    detach(host) {
      feed?.detach(host);
    },
  });
  return () => {
    gone = true;
    take();
    feed?.detach(null);
    feed = null;
    loaded(null);
  };
}

/** The core's two cascade seams around a cascaded shadow task (task P7b, `coreCascades.ts`'s `before` and `after`). */
export interface CascadeSeams {
  /** Seam 0, before the task of `generator`: true when the core drew, and the task draws only what it left. */
  before(generator: object): boolean;
  /** Seam 1, after the task. */
  after(): void;
}
/** By scene: the cascade feed's seams, once its code has loaded. */
const seams = new WeakMap<object, CascadeSeams>();

/** The core's cascade seams of `scene` ({@link offerCascadeFeed}), or null while its code has not loaded. */
export function coreCascadeSeamsOf(scene: object): CascadeSeams | null {
  return seams.get(scene) ?? null;
}

/**
 * The render core's cascades (the proof's task P7b, `coreCascades.ts`): while `Graphics.renderCore.cascades` is on, the
 * core draws the thin batches' casters into the sun's cascaded map around Babylon's task. Offers it for `scene` and
 * returns the call that takes it back. As {@link offerBatchFeed}, its code is loaded when a host first asks; the frame
 * graph's seams find it through {@link coreCascadeSeamsOf} and do nothing until then.
 */
export function offerCascadeFeed(scene: object, source: CascadeSource): () => void {
  cascadeEngines.set(scene, source.engine);
  let feed: CoreCascades | null = null;
  let loading: Promise<void> | null = null;
  let gone = false;
  const load = (): Promise<void> =>
    (loading ??= import("./coreCascades").then((m) => {
      if (gone) return;
      feed = new m.CoreCascades(source);
      seams.set(scene, feed);
    }));
  /** A feed that threw is dropped: Babylon draws the cascades from then on, and the frame goes on. */
  const failed = (err: unknown): void => {
    console.error("[myco] the render core's cascades failed, and Babylon draws them from now on:", err);
    feed?.detach(null);
    if (feed && seams.get(scene) === feed) seams.delete(scene);
    feed = null;
    gone = true;
  };
  const take = offerCoreFeed(scene, {
    part: "cascades",
    load,
    prepare(host, capacities, settings) {
      if (gone) return;
      if (feed === null) return void load(); // offered to a host made before it: it draws a frame later
      try {
        feed.prepare(host, capacities, settings);
      } catch (err) {
        failed(err);
      }
    },
    write(host) {
      try {
        feed?.write(host);
      } catch (err) {
        failed(err);
      }
    },
    apply(host, summary) {
      try {
        feed?.apply(host, summary);
      } catch (err) {
        failed(err);
      }
    },
    detach(host) {
      feed?.detach(host);
    },
  });
  return () => {
    gone = true;
    take();
    feed?.detach(null);
    if (feed && seams.get(scene) === feed) seams.delete(scene);
    if (cascadeEngines.get(scene) === source.engine) cascadeEngines.delete(scene);
    feed = null;
  };
}

/**
 * The mesh feature ran the core's frame `frame` of `scene` itself, while it listed its views (the batch feed: the
 * core's lists are needed before the feature's own would be built). The renderer, which runs the core's frame after
 * the views are listed, asks {@link coreFrameTaken} and leaves that frame alone.
 */
export function coreFramePlanned(scene: object, frame: number): void {
  const record = planned.get(scene);
  if (record) {
    record.frame = frame;
    record.ran = true;
  } else planned.set(scene, { frame, ran: true });
}

/**
 * The renderer's, once in every frame it draws, after the views are listed and before it would run the core's frame:
 * whether the mesh feature ran the core's frame of `scene` for this drawn frame ({@link coreFramePlanned}), which the
 * renderer then leaves alone. Asking takes the answer back, so the next drawn frame's is its own. Keyed on the drawn
 * frame, not on the World's frame number: an edit while the World is paused draws frames with one number (`World.redraw`),
 * and each of them runs one core frame, whoever runs it.
 */
export function coreFrameTaken(scene: object): boolean {
  const record = planned.get(scene);
  if (record === undefined || !record.ran) return false;
  record.ran = false;
  return true;
}

/** The number of the last frame the mesh feature ran the core's frame of `scene` for itself, or -1. */
export function coreFramePlannedAt(scene: object): number {
  return planned.get(scene)?.frame ?? -1;
}
