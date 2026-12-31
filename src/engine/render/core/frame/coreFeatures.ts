/**
 * @internal The core frame's render features (ADR 0834; `core-frame.md` §2; task F2): every plugin's registered render
 * feature (`renderFeatures.ts`, ADR 0130, 0135, 0140), built from the core's render host (`CoreRenderHost.ts`) through
 * the plugin-facing interface (`render/feature/host.ts`) and run each frame, so a World on the core frame runs with every
 * plugin loaded and each feature meets what it cannot draw yet where it draws (the host warns).
 *
 * As Babylon's feature set runs them (`babylon/featureSet.ts`, read and not imported): in registration order, grouped by
 * sync phase with the specs' `after` constraints (`byPhase`); an eager feature's factory is loaded before the surface
 * starts, a lazy one's on its World's first need (`specNeeded`); a destroyed component goes to the feature that owns it
 * (`ownerOf`); features are disposed in reverse registration order. Only the hooks the core frame has a use for run:
 * `sync`, `release`, `beforeFrame`, `loaded`, `settled`, `state` and `diagnostics`. The hooks of stages (a) and (b) that
 * read Babylon's views and culling (`fit`, `fitView`, `prepareViews`, `casters`) and the core's arena (`afterPlan`,
 * whose summary the core frame's present writes, D23) are not called yet; warm items wait for the warm-up API (C4b).
 *
 * **A feature the "cannot draw yet" table names** (by its spec's name: `tilemaps`, `lines`, `decals`, ...) is said once,
 * at the first sync whose World needs it (a lazy one: once built; an eager one: once its World holds a component of its
 * types), whether or not it has made anything to draw yet; the host's services say it too when it makes something.
 *
 * **A factory not written against the render interface** (one not marked with `defineRenderFeature`, which wants
 * Babylon's own host) cannot be built here: its feature is left out and warned once by its name. Every first-party
 * plugin's is marked (stage (a)).
 *
 * **A feature that throws** (in its factory, its load or a hook) is said once on the console and left out of the frames
 * after; the World runs on without it. Nothing falls back to Babylon.
 *
 * Per frame it allocates nothing: the phases are arrays made once, walked by index.
 *
 * Imports nothing of Babylon and nothing under `render/babylon/` (`src/engine/tests/coreFramePath.test.ts`).
 */
import type { Component } from "../../../core/Component";
import type { World } from "../../../core/World";
import { isRenderFeatureFactory, type FeatureSyncContext, type RenderFeature, type RenderFeatureFactory } from "../../feature/host";
import type { RenderFeatureDiagnostics } from "../../RenderSurface";
import { _registeredRenderFeatures, byPhase, ownerOf, specNeeded, SYNC_PHASES, type RenderFeatureRegistration, type RenderFeatureSpec } from "../../renderFeatures";
import type { CoreHost } from "../CoreHost";
import type { CannotDraw } from "./cannotDraw";
import type { CoreRenderHost } from "./CoreRenderHost";
import { waitsFor } from "./worldReady";

/** One registered feature: its registration, and its feature once built. */
interface Slot {
  readonly registration: RenderFeatureRegistration;
  feature: RenderFeature | null;
  /** A lazy one's load has started (and may have finished). */
  asked: boolean;
  /** It threw, or could not be built: left out from now on. */
  out: boolean;
  /** Its name is a row of the "cannot draw yet" table, not said yet: said at the first sync whose World needs it. */
  unsaid: boolean;
}

/** What the set is made from. */
export interface CoreFeatureParts {
  /** The render host every feature is built from (each through its own view, `forFeature`). */
  readonly host: CoreRenderHost;
  /** The surface's "cannot draw yet" warnings: a feature this backend cannot build is said here by its name. */
  readonly cannotDraw: CannotDraw;
  /** The core they are drawn by, which is told what they still load (`worldReady.ts`). */
  readonly core?: CoreHost;
}

/** Every render feature of one core-frame surface: see the file's header. */
export class CoreFeatureSet {
  /**
   * Loads the factories of the features registered now (an eager one's, with nothing of its World yet; a lazy one's
   * waits for its need) and builds the eager ones. A factory that fails to load is said once and left out.
   */
  static async load(parts: CoreFeatureParts, registrations: readonly RenderFeatureRegistration[] = _registeredRenderFeatures()): Promise<CoreFeatureSet> {
    const set = new CoreFeatureSet(parts, registrations);
    if (parts.core) waitsFor(parts.core, () => set.disposed || (!set.loading() && set.loaded()));
    await Promise.all(set.slots.map((slot) => (slot.registration.spec.lazy ? null : set.loadSlot(slot))));
    return set;
  }

  private readonly slots: Slot[];
  private readonly specs: RenderFeatureSpec[];
  /** Each sync phase's slots in run order (`byPhase`), `SYNC_PHASES`' order. */
  private readonly phases: Slot[][];
  /** What every feature's `sync` is given: the main view, no planned view yet, whether the lazy features have loaded. */
  private readonly ctx: FeatureSyncContext = { view: null, viewInfo: null, ready: false };
  /** Lazy loads in flight. */
  private loads = 0;
  private disposed = false;

  private constructor(
    private readonly parts: CoreFeatureParts,
    registrations: readonly RenderFeatureRegistration[],
  ) {
    this.slots = registrations.map((registration) => ({ registration, feature: null, asked: false, out: false, unsaid: parts.cannotDraw.listed(registration.spec.name) }));
    this.specs = this.slots.map((s) => s.registration.spec);
    const order = byPhase(this.specs);
    this.phases = SYNC_PHASES.map((phase) => order.filter((i) => this.specs[i]!.phase === phase).map((i) => this.slots[i]!));
  }

  /** Each phase's features, in order: a lazy one its World needs starts loading (it syncs from the frame after it has). */
  sync(world: World): void {
    if (this.disposed) return;
    const ctx = this.ctx;
    ctx.view = this.parts.host.viewCamera();
    ctx.ready = this.loads === 0;
    const phases = this.phases;
    for (let p = 0; p < phases.length; p++) {
      const slots = phases[p]!;
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i]!;
        if (slot.out) continue;
        if (!slot.feature) {
          if (!slot.asked && slot.registration.spec.lazy && specNeeded(slot.registration.spec, world)) void this.loadSlot(slot);
          continue;
        }
        if (slot.unsaid && (slot.registration.spec.lazy || specNeeded(slot.registration.spec, world))) {
          // A feature the table names: what it draws is not drawn yet, whether or not it has made anything to draw.
          slot.unsaid = false;
          this.parts.cannotDraw.warnOnce(slot.registration.spec.name);
        }
        try {
          slot.feature.sync(world, ctx);
        } catch (err) {
          this.drop(slot, "sync", err);
        }
      }
    }
  }

  /** Once a frame, before the core's frame runs (the sky's bake, like a probe's capture). */
  beforeFrame(): void {
    const slots = this.slots;
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i]!;
      if (!slot.feature?.beforeFrame || slot.out) continue;
      try {
        slot.feature.beforeFrame();
      } catch (err) {
        this.drop(slot, "beforeFrame", err);
      }
    }
  }

  /** A destroyed component goes to the feature that owns it (the first whose spec owns it, ADR 0130). */
  release(c: Component): void {
    const i = ownerOf(this.specs, c);
    if (i < 0) return;
    const slot = this.slots[i]!;
    if (!slot.feature?.release || slot.out) return;
    try {
      slot.feature.release(c);
    } catch (err) {
      this.drop(slot, "release", err);
    }
  }

  /** Whether a lazy feature its World needs is still loading. */
  loading(): boolean {
    return this.loads > 0;
  }

  /** Whether every built feature's content has loaded (one not built yet has nothing to load). */
  loaded(): boolean {
    return this.slots.every((s) => s.out || (s.feature?.loaded?.() ?? true));
  }

  /** Whether every feature has loaded and settled (ADR 0189). */
  settled(): boolean {
    return this.loads === 0 && this.slots.every((s) => s.out || (s.feature?.settled?.() ?? true));
  }

  /** The names of the features built so far, in registration order (diagnostics). */
  built(): string[] {
    return this.slots.filter((s) => s.feature && !s.out).map((s) => s.registration.spec.name);
  }

  /** Each built feature's own part of the diagnostics, by its name (ADR 0154). */
  diagnose(out: RenderFeatureDiagnostics): void {
    for (const slot of this.slots) {
      if (!slot.feature?.diagnostics || slot.out) continue;
      try {
        const own = slot.feature.diagnostics();
        if (own !== undefined) out[slot.registration.spec.name] = own;
      } catch (err) {
        this.drop(slot, "diagnostics", err);
      }
    }
  }

  /** Disposes every feature, in reverse registration order (ADR 0130). */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = this.slots.length - 1; i >= 0; i--) {
      const slot = this.slots[i]!;
      const feature = slot.feature;
      slot.feature = null;
      if (!feature) continue;
      try {
        feature.dispose();
      } catch (err) {
        this.said(slot, "dispose", err);
      }
    }
  }

  /** Loads `slot`'s factory and builds its feature; a failure is said once and leaves it out. */
  private async loadSlot(slot: Slot): Promise<void> {
    slot.asked = true;
    const lazy = slot.registration.spec.lazy;
    if (lazy) this.loads++;
    try {
      const factory = await slot.registration.load();
      if (this.disposed) return;
      this.build(slot, factory);
    } catch (err) {
      slot.out = true;
      this.said(slot, "load", err);
    } finally {
      if (lazy) this.loads--;
    }
  }

  private build(slot: Slot, factory: unknown): void {
    const { registration } = slot;
    if (!isRenderFeatureFactory(factory)) {
      // Written against Babylon's own host: nothing of it can run on the core frame.
      slot.out = true;
      this.parts.cannotDraw.warnOnce(registration.spec.name);
      return;
    }
    try {
      slot.feature = (factory as RenderFeatureFactory)(this.parts.host.forFeature(registration));
    } catch (err) {
      slot.out = true;
      this.said(slot, "factory", err);
    }
  }

  /** `slot`'s feature threw in `step`: said once, disposed, and left out of the frames after. */
  private drop(slot: Slot, step: string, err: unknown): void {
    slot.out = true;
    this.said(slot, step, err);
    const feature = slot.feature;
    slot.feature = null;
    try {
      feature?.dispose();
    } catch {
      // Said already: the feature is out either way.
    }
  }

  private said(slot: Slot, step: string, err: unknown): void {
    console.error(`[myco] the render feature "${slot.registration.spec.name}" threw in its ${step} on the core frame: the World runs on without it.`, err);
  }
}
