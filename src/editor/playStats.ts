// Play mode's Stats (like Unity's Game view Stats): frame rate over the last second, the Engine's
// per-World phase timings, render counters, node counts and plugins' counters (ADR 0146: navigation
// agents), and the JS heap.
// The collector is the Engine's timing hook (`setEngineTiming`) only while the panel shows, so a
// hidden panel costs nothing.
import type { Engine } from "../engine";
import type { World } from "../engine/core/World";
import { type EngineTiming, engineWorld, nodeCount, renderDiagnostics, type RenderStats } from "../engine/editor";
import { FrameWindow, type FrameSummary } from "./frameWindow";
import type { GcWatch } from "./gcWatch";
import { playStatsCounters, playStatsTables, type PlayStatsRow } from "./contributions";

/** One World's phase times (ms), averaged over the frames since the last read. */
export interface PhaseTimes {
  readonly fixedMs: number;
  readonly updateMs: number;
  readonly renderMs: number;
}

/**
 * The slowest Engine step of the last few seconds (ADR 0821, gap 20, as Unreal's `stat hitches`): the panel refreshes
 * between frames, where a frame that ran long is rarely the last one, so an average and "the last frame" both hide it.
 */
export interface SlowStep {
  /** The step's time, and how long ago it ran (ms). */
  readonly stepMs: number;
  readonly agoMs: number;
  /** Each World's phases in that step. */
  readonly worlds: readonly ({ readonly name: string } & PhaseTimes)[];
  /** The game renderer's own account of that frame (`Graphics.frameStats`), or null when it didn't draw. */
  readonly renderer: RendererParts | null;
}

/** The parts of `Graphics.frameStats` a slow step keeps. */
export interface RendererParts {
  readonly cpuMs: number;
  readonly syncMs: number;
  readonly prepareMs: number;
  readonly passesMs: number;
  readonly submitMs: number;
  /** The longest parts of a long sync, by render feature or renderer step ("" for a quick one). */
  readonly syncParts: string;
  readonly shadersMade: number;
  readonly pipelinesMade: number;
  readonly drawCalls: number;
  readonly triangles: number;
}

/** A step this long (ms) counts as a long one (`StatsCollector.longSteps`): several frames' worth at any frame rate a game aims for. */
export const LONG_STEP_MS = 100;

/** How long a slow step stays the one shown, unless a slower one comes. */
export const SLOW_STEP_MS = 5000;

/** The Engine timing hook behind the Stats panel: frame times into a window, World phase times averaged per read. */
export class StatsCollector implements EngineTiming {
  readonly frames: FrameWindow;
  private stepSum = 0;
  private stepCount = 0;
  private readonly sums = new Map<string, { fixed: number; update: number; render: number; n: number }>();
  /** The Worlds' phases of the step in progress, and the slowest step kept with when it ran. */
  private stepWorlds: ({ name: string } & PhaseTimes)[] = [];
  private slow: { at: number; stepMs: number; worlds: readonly ({ name: string } & PhaseTimes)[]; renderer: RendererParts | null } | null = null;
  /** The time between frames the Engine's step doesn't account for (the frame's time less the step before it), at its longest in the window. */
  private lastStep = -1;
  private idle: { at: number; ms: number } | null = null;
  /** When each long step of the window ran. */
  private readonly long: number[] = [];

  /** `renderer`: the game renderer's account of the frame just drawn, read when a step is the slowest so far. */
  constructor(
    private readonly clock: () => number = () => performance.now(),
    windowMs = 1000,
    private readonly renderer: () => RendererParts | null = () => null,
    /** Counts the page's full garbage collections, ticked once a frame; absent: not counted. */
    private readonly gc: GcWatch | null = null,
  ) {
    this.frames = new FrameWindow(windowMs);
  }

  /** The collector's clock, ms. */
  now(): number {
    return this.clock();
  }

  frame(dtMs: number, stepMs: number): void {
    const now = this.clock();
    this.frames.push(dtMs, now);
    this.stepSum += stepMs;
    this.stepCount++;
    this.gc?.tick();
    if (stepMs >= LONG_STEP_MS) this.long.push(now);
    const worlds = this.stepWorlds;
    this.stepWorlds = [];
    if (!this.slow || stepMs >= this.slow.stepMs || now - this.slow.at > SLOW_STEP_MS) {
      const r = this.renderer();
      this.slow = { at: now, stepMs, worlds, renderer: r ? { ...r } : null };
    }
    // The frame's time is from the last step's start to this one's: what the last step didn't use was spent outside it.
    if (this.lastStep >= 0 && dtMs > 0) {
      const outside = Math.max(0, dtMs - this.lastStep);
      if (!this.idle || outside >= this.idle.ms || now - this.idle.at > SLOW_STEP_MS) this.idle = { at: now, ms: outside };
    }
    this.lastStep = stepMs;
  }

  /** The slowest step of the last `SLOW_STEP_MS`, or null before any. */
  slowest(): SlowStep | null {
    const s = this.slow;
    return s ? { stepMs: s.stepMs, agoMs: Math.max(0, this.clock() - s.at), worlds: s.worlds, renderer: s.renderer } : null;
  }

  /**
   * Steps of `LONG_STEP_MS` or more in the last `SLOW_STEP_MS`, and the page's full garbage collections noticed in
   * that time (null where the page can't tell): long steps that come as often as collections are the collector's.
   */
  longSteps(): { readonly steps: number; readonly fullGcs: number | null } {
    const from = this.clock() - SLOW_STEP_MS;
    while (this.long.length && this.long[0]! < from) this.long.shift();
    return { steps: this.long.length, fullGcs: this.gc ? this.gc.count(SLOW_STEP_MS) : null };
  }

  /** The longest time between two frames that no step accounts for, in the last `SLOW_STEP_MS` (ms); null before two frames. */
  longestOutside(): number | null {
    return this.idle ? this.idle.ms : null;
  }

  world(name: string, fixedMs: number, updateMs: number, renderMs: number): void {
    let s = this.sums.get(name);
    if (!s) this.sums.set(name, (s = { fixed: 0, update: 0, render: 0, n: 0 }));
    s.fixed += fixedMs;
    s.update += updateMs;
    s.render += renderMs;
    s.n++;
    this.stepWorlds.push({ name, fixedMs, updateMs, renderMs });
  }

  /** Each World's average phase times since the last call, and the Engine step's (null: no frame since). Starts the next period. */
  takePhases(): { step: number | null; worlds: Map<string, PhaseTimes> } {
    const worlds = new Map<string, PhaseTimes>();
    for (const [name, s] of this.sums) worlds.set(name, { fixedMs: s.fixed / s.n, updateMs: s.update / s.n, renderMs: s.render / s.n });
    const step = this.stepCount ? this.stepSum / this.stepCount : null;
    this.sums.clear();
    this.stepSum = 0;
    this.stepCount = 0;
    return { step, worlds };
  }
}

export interface WorldStats {
  readonly name: string;
  readonly paused: boolean;
  /** Phase times since the last snapshot; null when the World didn't step meanwhile. */
  readonly phases: PhaseTimes | null;
  /** Null when the World doesn't render (headless, a server). */
  readonly render: RenderStats | null;
  readonly nodes: number;
  /** Plugins' counts for the World (ADR 0146), in registration order; a counter with nothing to show (null) is left out. */
  readonly counters: readonly { readonly label: string; readonly value: number }[];
  /** Plugins' tables for the World (T34), in registration order; a table with nothing to show (null) is left out. */
  readonly tables: readonly { readonly title: string; readonly rows: readonly PlayStatsRow[] }[];
}

export interface StatsSnapshot {
  readonly frame: FrameSummary | null;
  /** The whole Engine step's average time, ms (every World); null when no frame ran. */
  readonly stepMs: number | null;
  /** JS heap used and limit, bytes; null where the browser doesn't say (WebKit, Firefox). */
  readonly heap: { used: number; limit: number } | null;
  readonly worlds: readonly WorldStats[];
  /** The slowest step of the last few seconds, and the longest time between frames outside any step (ms); null before any. */
  readonly slowest: SlowStep | null;
  readonly outsideMs: number | null;
  /** Long steps and full garbage collections in the last few seconds (`StatsCollector.longSteps`). */
  readonly long: { readonly steps: number; readonly fullGcs: number | null };
}

/** The JS heap from `performance.memory` (Chromium only). */
function jsHeap(): { used: number; limit: number } | null {
  const m = (globalThis.performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } } | undefined)?.memory;
  return m && typeof m.usedJSHeapSize === "number" ? { used: m.usedJSHeapSize, limit: m.jsHeapSizeLimit } : null;
}

/** The registered play stats counters' values for `world`. */
function counters(world: World): { label: string; value: number }[] {
  const out: { label: string; value: number }[] = [];
  for (const c of playStatsCounters.list()) {
    const value = c.count(world);
    if (value !== null) out.push({ label: c.label, value });
  }
  return out;
}

/** The registered play stats tables' rows for `world`. */
function tables(world: World): { title: string; rows: readonly PlayStatsRow[] }[] {
  const out: { title: string; rows: readonly PlayStatsRow[] }[] = [];
  for (const t of playStatsTables.list()) {
    const rows = t.rows(world);
    if (rows && rows.length) out.push({ title: t.title, rows });
  }
  return out;
}

/** Read everything the panel shows, now. */
export function takeSnapshot(engine: Engine, collector: StatsCollector): StatsSnapshot {
  const { step, worlds: phases } = collector.takePhases();
  const worlds: WorldStats[] = [];
  for (const h of engine.worlds()) {
    const world = engineWorld(engine, h.name);
    if (!world) continue;
    worlds.push({ name: h.name, paused: h.paused, phases: phases.get(h.name) ?? null, render: renderDiagnostics(world)?.stats ?? null, nodes: nodeCount(world), counters: counters(world), tables: tables(world) });
  }
  return { frame: collector.frames.summary(collector.now()), stepMs: step, heap: jsHeap(), worlds, slowest: collector.slowest(), outsideMs: collector.longestOutside(), long: collector.longSteps() };
}


/** The Clusters row of a World's render stats (ADR 0781 §7): null when no cluster mesh drew (the row is left out). */
export function clusterStatsRow(r: RenderStats): { readonly clusters: string; readonly detail: string } | null {
  if (r.clusters === 0 && r.clusterInstances === 0) return null;
  return { clusters: r.clusters.toLocaleString(), detail: `instances ${r.clusterInstances.toLocaleString()} · triangles ${r.clusterTriangles.toLocaleString()}` };
}

/**
 * The Distance field row of a World's render stats (ADR 0784 §11): null without a field (the row is left out). The
 * counters are read back from the GPU a few frames late, and only while the stats are shown.
 */
export function fieldStatsRow(r: RenderStats): { readonly instances: string; readonly detail: string } | null {
  if (r.fieldInstances === 0 && r.fieldBricksPending === 0 && r.fieldAtlasBytes === 0 && r.fieldBricksMerged === 0) return null;
  const without = r.fieldInstancesWithoutField ? ` · without a field ${r.fieldInstancesWithoutField.toLocaleString()}` : "";
  const atlas = (r.fieldAtlasBytes / (1024 * 1024)).toFixed(1);
  return { instances: r.fieldInstances.toLocaleString(), detail: `bricks merged ${r.fieldBricksMerged.toLocaleString()} · pending ${r.fieldBricksPending.toLocaleString()} · atlas ${atlas} MB${without}` };
}

/**
 * The Shadow pages row of a World's render stats (ADR 0782 §8, wave 3 T19): null without virtual shadow maps (the row is
 * left out). Pages requested last frame over every view; resident, drawn into the static pool, composed with movers;
 * requests given no page (they read coarser) and the level bias the pool pressure adds, only when there are any.
 */
export function shadowPagesRow(r: RenderStats): { readonly pages: string; readonly detail: string } | null {
  if (r.vsmPagesRequested === 0 && r.vsmPagesResident === 0) return null;
  const failed = r.vsmPageFailures ? ` · no page ${r.vsmPageFailures.toLocaleString()}` : "";
  const bias = r.vsmLodBias ? ` · pool pressure +${r.vsmLodBias.toFixed(2)} levels` : "";
  return { pages: r.vsmPagesRequested.toLocaleString(), detail: `resident ${r.vsmPagesResident.toLocaleString()} · drawn ${r.vsmPagesDrawn.toLocaleString()} · composed ${r.vsmPagesComposed.toLocaleString()}${failed}${bias}` };
}

/**
 * The Sampled lights row of a World's render stats (ADR 0783 §10, T25): null without the many-lights pass (the row is
 * left out). The light table's rows, with the grid's indices, the samples picked, the mean visible-list length and the
 * pixels whose history was rejected beside them; cells cut by the per-cell cap or a full pool, and reference mode's
 * frames, only when there are any. Read back from the GPU a few frames late.
 */
export function sampledLightsRow(r: RenderStats): { readonly lights: string; readonly detail: string } | null {
  if (r.sampledLights === 0 && r.lightSamples === 0 && r.lightGridIndices === 0) return null;
  const capped = r.lightCappedCells ? ` · capped cells ${r.lightCappedCells.toLocaleString()}` : "";
  const overflow = r.lightPoolOverflowCells ? ` · pool full ${r.lightPoolOverflowCells.toLocaleString()}` : "";
  const reference = r.lightReferenceFrames ? ` · reference ${r.lightReferenceFrames} frames` : "";
  return { lights: r.sampledLights.toLocaleString(), detail: `grid ${r.lightGridIndices.toLocaleString()} · samples ${r.lightSamples.toLocaleString()} · list ${r.lightListLength.toFixed(1)} · history resets ${r.lightHistoryResets.toLocaleString()}${capped}${overflow}${reference}` };
}

/**
 * The Light rays row (ADR 0783 §10, T25): null without the many-lights pass's rays. Rays traced, then how many each
 * source answered (screen blocked, screen clear, virtual map, distance field, unknown: lit, a possible leak), the
 * duplicates shared and the virtual-map pages the samples asked for, the last three only when there are any.
 */
export function lightRaysRow(r: RenderStats): { readonly rays: string; readonly detail: string } | null {
  const rays = r.lightRaysScreenBlocked + r.lightRaysScreenClear + r.lightRaysVirtualMap + r.lightRaysDistanceField + r.lightRaysUnknown;
  if (rays === 0 && r.lightRaysDuplicate === 0) return null;
  const n = (v: number): string => v.toLocaleString();
  const duplicate = r.lightRaysDuplicate ? ` · shared ${n(r.lightRaysDuplicate)}` : "";
  const pages = r.lightPagesRequested ? ` · pages ${n(r.lightPagesRequested)}` : "";
  return { rays: n(rays), detail: `screen blocked ${n(r.lightRaysScreenBlocked)} · clear ${n(r.lightRaysScreenClear)} · map ${n(r.lightRaysVirtualMap)} · field ${n(r.lightRaysDistanceField)} · unknown ${n(r.lightRaysUnknown)}${duplicate}${pages}` };
}
