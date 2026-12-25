// The night-city bench's render-core station (ADR 0827 proof stage, ADR 0829): with `?bench=path&station=core` it draws
// the city's camera path with two arms inside one page, interleaved:
//
//   ts    the TypeScript path: `Graphics.renderCore.extraction` and `.casterFeed` both false
//   core  the core's path: both true (`.cascades` stays false: it is the seam check's, and decides who makes the device)
//
// Same page, same frames, same machine state: only the two public switches differ, flipped every `block` frames (the
// separate page loads of a run differ by 0.4 to 0.6 ms at the median on the reference machine, and the pass rule is 1.0 ms).
// The path is the scene's `BenchPath` (the main bench's), `frames` frames of it per pass and `pairs` passes; pass k starts
// on the ts arm when k is even and on the core arm when it is odd, so over an even number of passes every path frame is
// drawn by both arms. That balance holds only if the passes are alike, and the first one is not: it is cold (its first
// visits compile pipelines and stream assets: p99 74 to 86 ms against about 30 ms later), which in an A/A run showed as a p99
// difference of 2 to 14 ms and a p50 bias up to 0.3 ms. So `cold` whole passes (default 1) run first, exactly as a measured
// pass does (coreSchedule.ts) and record nothing. The first `settle` frames after every swap (and after a pass's jump back to the path's start) are
// discarded: the frame stats `gpuMs` and `passMs` are read a few frames late, so a frame's own numbers settle after them.
//
// `arms=aa` runs both sides as ts, through exactly the same code (the switches are set each swap, to false both times):
// the harness's A/A run, whose difference is the noise floor. `arms=cc` runs both sides as core (the profiled run's).
// `shadows=vsm|cascades` is a fixed setting for both arms (`Graphics.virtualShadows`), not a side.
//
// STAGE (B) (B14's rows, tools/render-core-proof/rows.mjs): `lists=a,b` names the switches the core arm turns on and the ts
// arm off (default extraction,casterFeed: the two above), and `hold=c` switches on on both arms (`cascades` on a tier that draws
// them; set as this module loads, because `cascades` is read when the World's renderer is made). The names are checked against
// the build's `Graphics.renderCore`: a name it lacks refuses the load (the report's `refused`), so a renamed switch fails the
// first row instead of measuring two identical arms. The report says which were applied (`lists`, `hold`, `holdAtCreation`)
// and whether the tier drew virtual shadow maps (`virtualShadows`), and records `coreSeamMs` and the drawn `scale` a frame.
//
// From the public `Graphics.frameStats` it records, for every sampled frame and per arm: cpuMs, drawListsMs (ADR 0830),
// syncMs, prepareMs, passesMs, submitMs, frameMs, gpuMs, drawCalls, and passMs by pass name. The report is one console
// line, `[nightcity-bench] {json}`, a `CoreStationReport` of raw columns: the statistics (percentiles, the paired
// difference) are tools/render-core-proof/'s, in Node, where they are tested. The line `[nightcity-bench] core: frame 0 / N`
// marks the first measured frame, after the cold passes (tools/nightcity-bench/profile.mjs starts its CPU profile there).
//
// PICTURE (`pictures=1`, check 1's rule "renders the same picture"): after the measured passes the line
// `[nightcity-bench] core: measured` ends the runner's thread-busy window, time stops, and each of CAPTURE_VIEWS is captured
// with the ts arm, the core's and the ts arm again (benchCapture.ts, the seam station's captures); the runner compares them
// with the seam's picture measure (tools/render-core-proof/picture.mjs). The report lists the captures and the draw calls and
// triangles each side drew in its captured frame.
//
// Public `myco` API and the browser's own only; like BenchPath.ts it is a system that runs after every script's
// lateUpdate and needs no node in the scene.
import { Camera, Graphics, PresentationSystemGroup, SceneManager, Time, Vector3, system, updateAfter, updateInGroup, type ISystem, type SystemState } from "myco";
import { FIXED_DT, aimCamera, applyMode, applySize, forwardOf, makeOverlay, pathPoints, splinePose } from "./benchCamera";
import { armOf, planFrame, totalFrames, type Slot } from "./coreSchedule";
import { readBenchFlags, type BenchFlags, type CoreArms } from "./benchFlags";
import { REPORT_PREFIX, isSoftware, readAdapter, type AdapterReport } from "./benchReport";
import { CaptureSequence, type CaptureReport, type CaptureShot } from "./benchCapture";

const PREFIX = "[nightcity-bench]";
/**
 * The report's format, bumped when a field changes meaning. 3: `captureViews` and `captures` (`pictures=1`). 4: `lists`,
 * `hold`, `holdAtCreation`, `virtualShadows`, `refused`, and the `coreSeamMs` and `scale` columns (stage (b)).
 */
export const CORE_REPORT_VERSION = 4;
/**
 * Check 1's picture views, as fractions of the path: the bench's capture list's frames 150, 450, 900 and 1300 of 1,800
 * (tools/nightcity-bench/capture.mjs: the boulevard, the wet street, the plaza, the towers).
 */
export const CAPTURE_VIEWS = [150 / 1799, 450 / 1799, 900 / 1799, 1300 / 1799] as const;
/** The shots of view `i`: the TypeScript arm, the core's, the TypeScript arm again (its baseline: the renderer against itself). */
function viewShots(i: number): CaptureShot[] {
  return [
    { label: `v${i}-ts`, slot: 0, side: "ts" },
    { label: `v${i}-core`, slot: 1, side: "core" },
    { label: `v${i}-ts2`, slot: 0, side: "ts" },
  ];
}
/** How far ahead along the path the camera looks, as a fraction of the path (BenchPath.ts's). */
const LOOK_AHEAD = 0.01;
/** The fallback orbit's radius (m), for a scene without a `BenchPath` (BenchPath.ts's). */
const ORBIT_RADIUS = 30;
/** A held first frame draws the UI at most (a few quads); a frame of the city draws far more. */
const HELD_FRAME_TRIANGLES = 64;
/** Frames to wait for the scene to draw before warming up anyway (software rendering compiles pipelines for minutes). */
const MAX_WAIT = 6000;

/** The per-frame stats recorded for every sampled frame, by their `Graphics.frameStats` names. */
const METRICS = ["cpuMs", "drawListsMs", "syncMs", "prepareMs", "passesMs", "submitMs", "frameMs", "gpuMs", "drawCalls", "coreSeamMs", "scale"] as const;
type Metric = (typeof METRICS)[number];

type Phase = "start" | "warmup" | "measure" | "capture" | "done";

/** One arm's sampled frames, in columns sized once (a column per pass name is made the first time the pass is seen). */
class ArmColumns {
  private n = 0;
  private readonly cols: Record<Metric, Float64Array>;
  private readonly pair: Uint16Array;
  private readonly passes = new Map<string, Float64Array>();

  constructor(private readonly capacity: number) {
    this.cols = Object.fromEntries(METRICS.map((m) => [m, new Float64Array(capacity)])) as Record<Metric, Float64Array>;
    this.pair = new Uint16Array(capacity);
  }

  get count(): number {
    return this.n;
  }

  /** Add the frame `stats` describes, drawn in pass `pair` of the path. */
  add(stats: (typeof Graphics)["frameStats"], pair: number): void {
    const i = this.n;
    if (i >= this.capacity) return;
    for (const m of METRICS) this.cols[m][i] = stats[m];
    this.pair[i] = pair;
    const passes = stats.passMs;
    if (passes) {
      for (const name in passes) {
        const ms = passes[name]!;
        if (!Number.isFinite(ms)) continue;
        let col = this.passes.get(name);
        if (!col) this.passes.set(name, (col = new Float64Array(this.capacity).fill(Number.NaN)));
        col[i] = ms;
      }
    }
    this.n = i + 1;
  }

  /** The columns as plain arrays (null where a value was NaN: no GPU time, or a pass that wasn't timed that frame). */
  report(): CoreArmReport {
    const n = this.n;
    const plain = (a: Float64Array): (number | null)[] => Array.from(a.subarray(0, n), (v) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null));
    return {
      frames: n,
      pair: Array.from(this.pair.subarray(0, n)),
      columns: Object.fromEntries(METRICS.map((m) => [m, plain(this.cols[m])])) as Record<Metric, (number | null)[]>,
      passMs: Object.fromEntries([...this.passes].map(([name, col]) => [name, plain(col)])),
    };
  }
}

/** One arm's raw columns in the report. */
export interface CoreArmReport {
  /** The sampled frames. */
  readonly frames: number;
  /** The pass of the path (0-based) each sampled frame was drawn in. */
  readonly pair: readonly number[];
  readonly columns: Readonly<Record<Metric, readonly (number | null)[]>>;
  /** GPU time per pass by name, a value per sampled frame (null where the pass wasn't timed). */
  readonly passMs: Readonly<Record<string, readonly (number | null)[]>>;
}

/** The station's whole report. */
export interface CoreStationReport {
  readonly version: number;
  readonly bench: "core";
  readonly path: "BenchPath" | "orbit";
  readonly scene: string | null;
  readonly tier: string;
  readonly upscaling: string;
  readonly dynamic: boolean;
  readonly size: readonly [number, number] | null;
  readonly backend: string;
  readonly adapter: AdapterReport;
  readonly software: boolean;
  /** `ab`: ts and core; `aa`: ts on both sides; `cc`: core on both. */
  readonly arms: CoreArms;
  /** `shadows=`, fixed for both arms, or null when the run followed the tier. */
  readonly shadows: "vsm" | "cascades" | null;
  readonly warmup: number;
  readonly settle: number;
  /** Frames an arm holds before the sides swap. */
  readonly block: number;
  /** Whole passes of the path run first and recorded by nobody (`pairs` and the columns' `pair` indexes count only the measured ones). */
  readonly cold: number;
  /** Measured passes of the path, and the path's frames in each. */
  readonly pairs: number;
  readonly framesPerPair: number;
  /** `crossOriginIsolated` of the page (performance.now()'s grain depends on it). */
  readonly crossOriginIsolated: boolean;
  /** Slot `ts` and slot `core` (both ran the same path under `arms=aa`). */
  readonly slots: { readonly ts: CoreArmReport; readonly core: CoreArmReport };
  /** The path fractions of check 1's picture views (empty without `pictures=1`); view `i`'s captures are `v<i>-ts`, `v<i>-core`, `v<i>-ts2`. */
  readonly captureViews: readonly number[];
  readonly captures: readonly CaptureReport[];
  /** The switches the core arm turned on and the ts arm off (`lists=`), and those on on both arms (`hold=`). */
  readonly lists: readonly string[];
  readonly hold: readonly string[];
  /** Whether the held switches were on before the World's renderer was made (`cascades` is read then). */
  readonly holdAtCreation: boolean;
  /** `Graphics.virtualShadows` as the run drew (false: the sun's shadows were cascades). */
  readonly virtualShadows: boolean;
  /** Why the station measured nothing (a switch name the build's `Graphics.renderCore` lacks), or null. */
  readonly refused: string | null;
}

const flags: BenchFlags | null = typeof location === "undefined" ? null : readBenchFlags(location.search);
/** The one World the station runs in (the first one with a main camera), claimed on its first frame. */
let claimed = false;

/** `Graphics.renderCore` by switch name (the names come from the page's flags, so they are strings here). */
function switches(): Record<string, boolean> {
  return Graphics.renderCore as unknown as Record<string, boolean>;
}
/** The names of `names` the build's `Graphics.renderCore` has no switch for. */
function unknownSwitches(names: readonly string[]): string[] {
  const own = switches();
  return names.filter((n) => typeof own[n] !== "boolean");
}
/** The held switches are on before the World is made: `cascades` decides who makes the GPU device then. */
let holdAtCreation = false;
if (flags?.station === "core" && flags.coreHold.length && !unknownSwitches(flags.coreHold).length) {
  for (const n of flags.coreHold) switches()[n] = true;
  holdAtCreation = true;
}

@system("nightcity.CoreStation")
@updateInGroup(PresentationSystemGroup)
@updateAfter("engine.LateUpdateScripts")
export class CoreStationSystem implements ISystem {
  private active = false;
  private phase: Phase = "start";
  private camera: Camera | null = null;
  private points: Vector3[] | null = null;
  private orbitCentre = new Vector3();
  private orbitHeight = 0;
  private orbitStartAngle = 0;
  private readonly at = new Vector3();
  private readonly look = new Vector3();
  private readonly ahead = new Vector3();
  private upscaling = "nativeAA";
  private readonly slots: [ArmColumns | null, ArmColumns | null] = [null, null];
  /** Frames into the phase (the measured part: the global frame index over every pass, the cold ones first). */
  private frame = 0;
  /** The slot and pass of the frame drawn after the previous update when it is to be sampled, else -1. */
  private pending: Slot | -1 = -1;
  private pendingPair = 0;
  private adapter: AdapterReport | null = null;
  private overlay: HTMLElement | null = null;
  private loaded = false;
  private waited = 0;
  private captures: CaptureSequence | null = null;
  /** Why the station refused to measure (an unknown switch name), or null. */
  private refused: string | null = null;
  /** The view each capture shot belongs to, by label. */
  private readonly shotView = new Map<string, number>();

  onCreate(): void {
    this.active = flags !== null && flags.station === "core" && !claimed;
  }

  onUpdate(state: SystemState): void {
    if (!this.active || !flags) return;
    switch (this.phase) {
      case "start":
        return this.start(state, flags);
      case "warmup":
        return this.warmupFrame(flags);
      case "measure":
        return this.measureFrame(flags);
      case "capture":
        return this.captureFrame(flags);
      case "done":
        return;
    }
  }

  onDestroy(): void {
    if (this.active && this.phase !== "done") this.restore();
  }

  // --- Phases ---------------------------------------------------------------------------------------------------------

  private start(state: SystemState, f: BenchFlags): void {
    if (claimed) {
      this.active = false;
      return;
    }
    const camera = Camera.main;
    if (!camera) return;
    claimed = true;
    this.camera = camera;
    const unknown = unknownSwitches([...f.lists, ...f.coreHold]);
    if (unknown.length) {
      // Two arms that differ by a switch the build lacks would be the same arm twice: measure nothing and say why.
      this.refused = `Graphics.renderCore has no switch ${unknown.join(", ")} in this build (it has ${Object.keys(switches()).join(", ")}): change the harness's list (tools/render-core-proof/rows.mjs STAGE_B_LISTS) or --lists/--hold`;
      console.warn(`${PREFIX} core: refused: ${this.refused}`);
      this.slots[0] = new ArmColumns(0);
      this.slots[1] = new ArmColumns(0);
      this.phase = "done";
      void this.finish(f);
      return;
    }
    if (f.tier !== null && f.tier !== Graphics.quality) Graphics.quality = f.tier;
    // A fixed setting for both arms, same tier (the switch isn't saved).
    if (f.shadows === "vsm" || f.shadows === "cascades") Graphics.virtualShadows = f.shadows === "vsm";
    if (f.size) applySize(f.size);
    this.points = pathPoints(state.world.sceneNodes);
    if (!this.points) {
      const t = camera.node.transform!;
      const p = t.worldPosition;
      const forward = forwardOf(camera.node);
      const len = Math.hypot(forward.x, forward.z) || 1;
      this.orbitCentre.set(p.x + (forward.x / len) * ORBIT_RADIUS, p.y, p.z + (forward.z / len) * ORBIT_RADIUS);
      this.orbitHeight = p.y;
      this.orbitStartAngle = Math.atan2(p.x - this.orbitCentre.x, p.z - this.orbitCentre.z);
    }
    const mode = f.modes[0]!;
    if (applyMode(mode)) this.upscaling = mode === "native" ? "nativeAA" : mode;
    else console.warn(`${PREFIX} ${mode} isn't an upscaling mode: measuring nativeAA.`);
    void readAdapter().then((a) => (this.adapter = a));
    SceneManager.whenReady().then(
      () => (this.loaded = true),
      (err: unknown) => {
        console.warn(`${PREFIX} the scene's load failed; benchmarking what drew:`, err);
        this.loaded = true;
      },
    );
    this.overlay = makeOverlay();
    const capacity = Math.ceil((f.pairs * f.frames) / 2) + f.block; // each arm draws half the frames, give or take a block
    this.slots[0] = new ArmColumns(capacity);
    this.slots[1] = new ArmColumns(capacity);
    this.phase = "warmup";
    this.frame = 0;
    this.place(0);
    this.status("core: warming up", true);
  }

  private warmupFrame(f: BenchFlags): void {
    this.fixStep();
    // The arms swap during the warm-up as they will in the measured part, so both have loaded what they need.
    this.applyArm(armOf(this.frame, 1, f.block));
    this.place(0);
    if (this.frame === 0 && !this.sceneDrawn()) {
      if (++this.waited % 300 === 0) this.status(`core: waiting for the scene to draw (${this.waited} frames)`, true);
      if (this.waited < MAX_WAIT) return;
      console.warn(`${PREFIX} the scene hasn't drawn after ${MAX_WAIT} frames: warming up anyway.`);
    }
    if (++this.frame < f.warmup) return;
    this.phase = "measure";
    this.frame = 0;
    this.pending = -1;
    this.measureFrame(f);
  }

  private sceneDrawn(): boolean {
    return this.loaded && Graphics.frameStats.triangles > HELD_FRAME_TRIANGLES;
  }

  /** Set the switches for a slot: the `lists=` ones true for the core's arm (not under `arms=aa`), false otherwise; the `hold=` ones true. */
  private applyArm(slot: Slot): void {
    const core = flags!.arms === "cc" || (flags!.arms === "ab" && slot === 1);
    const own = switches();
    for (const n of flags!.lists) own[n] = core;
    for (const n of flags!.coreHold) own[n] = true;
  }

  /** One frame of the measured part: read the last frame's stats if it was a sample, then place and arm this one. */
  private measureFrame(f: BenchFlags): void {
    this.fixStep();
    if (this.pending !== -1) this.slots[this.pending]!.add(Graphics.frameStats, this.pendingPair);
    const total = totalFrames(f);
    if (this.frame >= total) return f.pictures ? this.startCaptures() : this.finishRun(f);
    const plan = planFrame(this.frame, f);
    this.applyArm(plan.slot);
    this.place(f.frames > 1 ? plan.i / (f.frames - 1) : 0);
    // Discard the frames after a swap (and after the jump back to the path's start): their late stats are the other arm's.
    // A cold pass records nothing.
    this.pending = plan.sampled ? plan.slot : -1;
    this.pendingPair = plan.pair;
    // The runner's profile, trace and thread-busy windows start at `core: frame 0 / N`: the first measured frame, after the cold passes.
    const done = this.frame - f.cold * f.frames;
    if (done < 0) {
      if (this.frame % 30 === 0) this.status(`core: cold pass, ${this.frame} of ${f.cold * f.frames} frames`, this.frame % 300 === 0);
    } else if (done % 30 === 0) this.status(`core: frame ${done} / ${f.pairs * f.frames}`, done % 300 === 0);
    this.frame++;
  }

  /**
   * After the measured passes (`pictures=1`): time stopped, each of CAPTURE_VIEWS captured with the ts arm, the core's and the
   * ts arm again (benchCapture.ts), the camera held on the view. The runner's thread-busy window ends at `core: measured`.
   */
  private startCaptures(): void {
    console.log(`${PREFIX} core: measured`);
    this.phase = "capture";
    Time.timeScale = 0;
    const shots = CAPTURE_VIEWS.flatMap((_, i) => viewShots(i));
    for (const [i] of CAPTURE_VIEWS.entries()) for (const s of viewShots(i)) this.shotView.set(s.label, i);
    this.captures = new CaptureSequence(shots);
    this.status("core: captures", true);
  }

  private captureFrame(f: BenchFlags): void {
    const shot = this.captures!.frame();
    if (!shot) return this.finishRun(f);
    this.applyArm(shot.slot);
    this.place(CAPTURE_VIEWS[this.shotView.get(shot.label)!]!);
  }

  private finishRun(f: BenchFlags): void {
    this.phase = "done";
    this.restore();
    void this.finish(f);
  }

  private async finish(f: BenchFlags): Promise<void> {
    const adapter = this.adapter ?? (await readAdapter());
    const stats = Graphics.frameStats;
    const report: CoreStationReport = {
      version: CORE_REPORT_VERSION,
      bench: "core",
      path: this.points ? "BenchPath" : "orbit",
      scene: this.camera?.node.scene?.name ?? null,
      tier: Graphics.quality,
      upscaling: this.upscaling,
      dynamic: f.dynamic,
      size: f.size,
      backend: stats.backend,
      adapter,
      software: isSoftware(adapter, stats.backend),
      arms: f.arms,
      shadows: f.shadows === "vsm" || f.shadows === "cascades" ? f.shadows : null,
      warmup: f.warmup,
      settle: f.settle,
      block: f.block,
      cold: f.cold,
      pairs: f.pairs,
      framesPerPair: f.frames,
      crossOriginIsolated: globalThis.crossOriginIsolated === true,
      slots: { ts: this.slots[0]!.report(), core: this.slots[1]!.report() },
      captureViews: this.captures ? [...CAPTURE_VIEWS] : [],
      captures: this.captures?.taken ?? [],
      lists: [...f.lists],
      hold: [...f.coreHold],
      holdAtCreation,
      virtualShadows: Graphics.virtualShadows,
      refused: this.refused,
    };
    const json = JSON.stringify(report);
    console.log(`${REPORT_PREFIX} ${json}`);
    if (this.overlay) this.overlay.textContent = `nightcity-bench · core station done · ${report.backend}${report.software ? " (software)" : ""} · ts ${report.slots.ts.frames} frames, core ${report.slots.core.frames} frames`;
    if (f.post) {
      try {
        await fetch("/nightcity-bench/report", { method: "POST", headers: { "Content-Type": "application/json" }, body: json });
      } catch (err) {
        console.warn(`${PREFIX} couldn't send the report to the server:`, err);
      }
    }
  }

  // --- The camera ------------------------------------------------------------------------------------------------------

  /** Put the camera at fraction `t` (0..1) of the path (BenchPath.ts's placing). */
  private place(t: number): void {
    const camera = this.camera;
    if (!camera) return;
    if (this.points) {
      splinePose(this.points, t, LOOK_AHEAD, this.at, this.look, this.ahead);
    } else {
      const a = this.orbitStartAngle + t * Math.PI * 2;
      const c = this.orbitCentre;
      this.at.set(c.x + Math.sin(a) * ORBIT_RADIUS, this.orbitHeight, c.z + Math.cos(a) * ORBIT_RADIUS);
      this.look.set(c.x, c.y, c.z);
    }
    aimCamera(camera, this.at, this.look);
  }

  // --- Helpers ---------------------------------------------------------------------------------------------------------

  /** The switches as they were (all off, the default) and real time. */
  private restore(): void {
    Time.timeScale = 1;
    const own = switches();
    for (const n of [...flags!.lists, ...flags!.coreHold]) if (typeof own[n] === "boolean") own[n] = false;
  }

  /** Content advances by FIXED_DT next frame (the scale applies to the real step the next frame gets). */
  private fixStep(): void {
    const real = Time.unscaledDeltaTime;
    Time.timeScale = real > 1e-4 ? Math.min(100, FIXED_DT / real) : 1;
  }

  private status(text: string, log = false): void {
    if (this.overlay) this.overlay.textContent = `nightcity-bench · ${text}`;
    if (log) console.log(`${PREFIX} ${text}`);
  }
}
