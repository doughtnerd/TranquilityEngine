// The night-city bench's seam station (ADR 0827 proof stage, check 2: the seam): with `?bench=path&station=seam` it measures,
// inside one page, what changes when the render core draws the main light's shadow cascades (`Graphics.renderCore.cascades`,
// ADR 0829) in place of Babylon's shadow task for the casters the core supports (ruling R48). Today the switch has no effect,
// so the run is an A/A measurement; it needs no change when the effect lands (the station reads the public frame stats and
// the public switch, nothing else).
//
//   off   `Graphics.renderCore.cascades` false (slot 0; the report's `slots.off`)
//   on    `Graphics.renderCore.cascades` true  (slot 1; `slots.on`)
//
// `arms=aa` runs both sides as off (the A/A run: the harness's noise floor), `arms=cc` both as on. `shadows=vsm|cascades` is a
// fixed setting for both sides, as in the core station; the check's two places are Night City Low (whose shadows are cascades)
// and High with `shadows=cascades` (High's default draws virtual shadow maps and no cascades; ruling R32).
//
// WHERE: the boulevard and the wet street, a stretch of the bench path (seamPlan.ts's SEAM_WINDOW). It is the same path,
// replayed by frame index with content advancing by FIXED_DT as CoreStation does (so the frames are the same frames whatever
// the real frame time), once through per pass, camera moving.
//
// HOW: the run is `cold` unrecorded passes and `pairs` measured ones of `passFrames` frames, laid out by coreSchedule.ts: the
// side swaps every `block` frames, which pass starts on which side alternates, so over an even number of passes every path frame
// is drawn by both sides. The first `settle` frames after each swap are discarded. A paired unit is two adjacent blocks, one a
// side (seamPlan.ts): the report's differences (on - off) are taken per unit, in Node, where they are tested. The warm-up
// swaps the sides as the measured part does, and lasts until `warmup` frames have run and no shader or pipeline was made for
// QUIET_FRAMES frames in a row (or MAX_WARM frames passed: the report says it did not settle). A measured frame in which a shader
// or a pipeline was made is not recorded: it is counted (`excluded`). The core answers "not ready" for the seam until its
// pipelines exist and then Babylon draws everything; no public stat says so, so those frames are told only by the compile
// counters (see `missing`).
//
// PICTURE: after the schedule, with time stopped and the camera at the placement's middle, the station holds the camera for
// CAPTURE_HOLD frames per capture and reads the canvas (`toDataURL`, in an animation frame right after the engine drew, as the
// bench's capture mode does) with the side `off`, `on` and `off` again: the second `off` is Babylon against itself, the
// baseline the picture rule (architecture §10.2) is read against. Each is a console line `[nightcity-capture] <label> <dataURL>`
// that tools/render-core-proof/run.mjs saves and compares; the report line follows them.
//
// From the public `Graphics.frameStats` it records, per sampled frame and side: cpuMs, drawListsMs, syncMs, prepareMs, passesMs,
// submitMs, frameMs, gpuMs, drawCalls, triangles, pipelinesMade, shadersMade, the GPU time of the shadow passes and of all passes
// (summed from `passMs` by name, seamPlan.ts) and every numeric stat whose name starts with `core`, `seam` or `caster` (none
// today: they are picked up when a stat like that is published). The report is one console line, `[nightcity-bench] {json}`,
// a `SeamStationReport` of raw columns. `[nightcity-bench] seam: frame 0 / N` marks the first measured frame and
// `[nightcity-bench] seam: measured` the last (the runner's thread-busy window).
//
// `Graphics.renderCore.cascades` is also read once when a World's renderer is created (it decides who makes the GPU device), so
// this module turns it on as it loads, for every run of the station (A/A included: the same device on both sides), and the
// station sets it per side from then on.
//
// Public `myco` API and the browser's own only; like BenchPath.ts it is a system that runs after every script's lateUpdate
// and needs no node in the scene.
import { Camera, Graphics, PresentationSystemGroup, SceneManager, Time, Vector3, system, updateAfter, updateInGroup, type ISystem, type SystemState } from "myco";
import { FIXED_DT, aimCamera, applyMode, applySize, forwardOf, makeOverlay, pathPoints, splinePose } from "./benchCamera";
import { armOf, totalFrames, type PassPlan, type Slot } from "./coreSchedule";
import { readBenchFlags, type BenchFlags, type CoreArms } from "./benchFlags";
import { REPORT_PREFIX, isSoftware, readAdapter, type AdapterReport } from "./benchReport";
import { CAPTURE_T, QUIET_FRAMES, SIDES, isShadowPass, passFrames, passTotals, pathFraction, planSeamFrame, quietRun, usableFrame } from "./seamPlan";

const PREFIX = "[nightcity-bench]";
/** The line a capture is sent in: `[nightcity-capture] <label> <PNG data URL>`. */
export const CAPTURE_PREFIX = "[nightcity-capture]";
/** The report's format, bumped when a field changes meaning. */
export const SEAM_REPORT_VERSION = 1;
const LOOK_AHEAD = 0.01;
const ORBIT_RADIUS = 30;
const HELD_FRAME_TRIANGLES = 64;
/** Frames to wait for the scene to draw before warming up anyway. */
const MAX_WAIT = 6000;
/** Warm-up frames at most, waiting for the quiet run. */
const MAX_WARM = 3000;
/** Frames the camera and the side are held before a capture is read, and the animation frames tried for a non-blank one. */
const CAPTURE_HOLD = 24;
const CAPTURE_TRIES = 40;
/** The captures' labels in order, and the side each is drawn with. */
const CAPTURES = [
  { label: "off", slot: 0 },
  { label: "on", slot: 1 },
  { label: "off2", slot: 0 },
] as const;

/** The stats recorded for every sampled frame, by their `Graphics.frameStats` names. */
const METRICS = ["cpuMs", "drawListsMs", "syncMs", "prepareMs", "passesMs", "submitMs", "frameMs", "gpuMs", "drawCalls", "triangles"] as const;
/** The columns the station computes beside them. */
const DERIVED = ["shadowPassMs", "passTotalMs"] as const;
/** A stat the core publishes: any numeric `frameStats` key starting like this is recorded as a column of its own. */
const CORE_STAT = /^(core|seam|caster)/i;

type Phase = "start" | "warmup" | "measure" | "capture" | "done";

/** One side's sampled frames, in columns sized once (a column for a core stat is made when the stat is first seen). */
class SideColumns {
  private n = 0;
  private readonly cols = new Map<string, Float64Array>();
  private readonly pair: Uint16Array;
  private readonly unit: Uint16Array;
  private readonly passes = new Map<string, Float64Array>();
  excluded = 0;

  constructor(private readonly capacity: number) {
    for (const m of [...METRICS, ...DERIVED]) this.cols.set(m, new Float64Array(capacity));
    this.pair = new Uint16Array(capacity);
    this.unit = new Uint16Array(capacity);
  }

  get count(): number {
    return this.n;
  }

  private column(name: string): Float64Array {
    let col = this.cols.get(name);
    if (!col) this.cols.set(name, (col = new Float64Array(this.capacity).fill(Number.NaN)));
    return col;
  }

  add(stats: (typeof Graphics)["frameStats"], pair: number, unit: number): void {
    const i = this.n;
    if (i >= this.capacity) return;
    for (const m of METRICS) this.cols.get(m)![i] = stats[m];
    const totals = passTotals(stats.passMs);
    this.cols.get("shadowPassMs")![i] = totals.shadow;
    this.cols.get("passTotalMs")![i] = totals.total;
    for (const key of Object.keys(stats)) {
      if (!CORE_STAT.test(key)) continue;
      const v = (stats as unknown as Record<string, unknown>)[key];
      if (typeof v === "number") this.column(key)[i] = v;
    }
    this.pair[i] = pair;
    this.unit[i] = unit;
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

  report(): SeamSideReport {
    const n = this.n;
    const plain = (a: Float64Array): (number | null)[] => Array.from(a.subarray(0, n), (v) => (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null));
    return {
      frames: n,
      excluded: this.excluded,
      pair: Array.from(this.pair.subarray(0, n)),
      unit: Array.from(this.unit.subarray(0, n)),
      columns: Object.fromEntries([...this.cols].map(([name, col]) => [name, plain(col)])),
      passMs: Object.fromEntries([...this.passes].map(([name, col]) => [name, plain(col)])),
    };
  }
}

/** One side's raw columns in the report (the core station's `CoreArmReport` plus `unit`, `excluded` and the extra columns). */
export interface SeamSideReport {
  /** The sampled frames. */
  readonly frames: number;
  /** Measured frames not recorded because a shader or a pipeline was made in them. */
  readonly excluded: number;
  /** The measured pass (0-based) and the paired unit of the run each sampled frame was drawn in. */
  readonly pair: readonly number[];
  readonly unit: readonly number[];
  /** Per stat (`METRICS`, `shadowPassMs`, `passTotalMs`, and any core stat): a value per sampled frame, null where it was NaN. */
  readonly columns: Readonly<Record<string, readonly (number | null)[]>>;
  /** GPU time per pass by name, a value per sampled frame. */
  readonly passMs: Readonly<Record<string, readonly (number | null)[]>>;
}

/** One capture the page sent (the image itself travels in its own console line). */
export interface SeamCaptureReport {
  readonly label: string;
  /** The side drawn: `off` or `on` (`off2` is `off` again). */
  readonly side: "off" | "on";
  readonly ok: boolean;
  /** The animation frames it took to read a non-blank canvas. */
  readonly tries: number;
  /** The data URL's length. */
  readonly chars: number;
}

/** The station's whole report. */
export interface SeamStationReport {
  readonly version: number;
  readonly bench: "seam";
  readonly implemented: true;
  readonly path: "BenchPath" | "orbit";
  readonly scene: string | null;
  readonly tier: string;
  readonly upscaling: string;
  readonly dynamic: boolean;
  readonly size: readonly [number, number] | null;
  readonly backend: string;
  readonly adapter: AdapterReport;
  readonly software: boolean;
  /** `ab`: off then on; `aa`: off on both sides (the A/A run); `cc`: on on both. */
  readonly arms: CoreArms;
  /** `shadows=`, fixed for both sides, or null when the run followed the tier. */
  readonly shadows: "vsm" | "cascades" | null;
  /** `Graphics.renderCore.cascades` was set as the station's module loaded (before any World's renderer was made). */
  readonly cascadesAtCreation: boolean;
  /** Whether the warm-up saw QUIET_FRAMES quiet frames before it ended, and how many frames it ran. */
  readonly settled: boolean;
  readonly warmupFrames: number;
  readonly warmup: number;
  readonly settle: number;
  readonly block: number;
  readonly cold: number;
  readonly pairs: number;
  /** A measured pass's frames (the placement's window rounded to whole paired units), and the path's frames it is the share of. */
  readonly framesPerPair: number;
  readonly pathFrames: number;
  readonly crossOriginIsolated: boolean;
  /** Names of the passes in `passMs` that were summed as shadow passes (any with `shadow` or `cascade` in the name). */
  readonly shadowPasses: readonly string[];
  /** Every key `Graphics.frameStats` has, so a reader sees which stats this build publishes. */
  readonly statKeys: readonly string[];
  /** Core stat columns found (names), empty today. */
  readonly coreStats: readonly string[];
  /** What this station could not read through the public API, by name, and why. */
  readonly missing: Readonly<Record<string, string>>;
  readonly captures: readonly SeamCaptureReport[];
  readonly slots: { readonly off: SeamSideReport; readonly on: SeamSideReport };
}

const flags: BenchFlags | null = typeof location === "undefined" ? null : readBenchFlags(location.search);
/** `Graphics.renderCore.cascades` is read when a World's renderer is created: turn it on now, as this module loads. */
let cascadesAtCreation = false;
if (flags?.station === "seam") {
  Graphics.renderCore.cascades = true;
  cascadesAtCreation = true;
}
/** The one World the station runs in (the first one with a main camera), claimed on its first frame. */
let claimed = false;

/** What the public frame stats and switches do not give this station, by what the check asks for. */
const MISSING: Readonly<Record<string, string>> = {
  coreSeamMs: "the core's own cost of a seam (`PlanSummary.pass_us`, ADR 0827) is not a public frame stat: it needs one, such as `frameStats.coreSeamMs` per seam",
  corePassMs: "the core's cascade pass time on the CPU (`pass_us`) is not a public frame stat",
  notReadyFrames: "whether the core answered \"not ready\" (`STATUS_NOT_READY`) is not public; compile counters stand in (`excluded`)",
  casterKinds: "which caster kinds each side drew (thin-batch, skinned, cluster, crossfading, transparent) is not public: the frame stats count draw calls and triangles for every pass together",
  shadowCpuMs: "renderer CPU attributed to the shadow pass is not a frame stat (`cpuMs` is the whole frame; the profiled run attributes it by call tree)",
};

@system("nightcity.SeamStation")
@updateInGroup(PresentationSystemGroup)
@updateAfter("engine.LateUpdateScripts")
export class SeamStationSystem implements ISystem {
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
  private readonly slots: [SideColumns | null, SideColumns | null] = [null, null];
  private plan: PassPlan | null = null;
  private frame = 0;
  private pending: Slot | -1 = -1;
  private pendingPair = 0;
  private pendingUnit = 0;
  private adapter: AdapterReport | null = null;
  private overlay: HTMLElement | null = null;
  private loaded = false;
  private waited = 0;
  private quiet = 0;
  private settled = false;
  private warmupFrames = 0;
  // Captures
  private captureIndex = 0;
  private captureHeld = 0;
  private captureTries = 0;
  private captureWaiting = false;
  private captureData: string | null = null;
  private readonly captures: SeamCaptureReport[] = [];
  private readonly shadowNames = new Set<string>();

  onCreate(): void {
    this.active = flags !== null && flags.station === "seam" && !claimed;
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
    if (f.tier !== null && f.tier !== Graphics.quality) Graphics.quality = f.tier;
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
    this.plan = { cold: f.cold, pairs: f.pairs, frames: passFrames(f.frames, f.block), block: f.block, settle: f.settle };
    const capacity = Math.ceil((f.pairs * this.plan.frames) / 2) + f.block;
    this.slots[0] = new SideColumns(capacity);
    this.slots[1] = new SideColumns(capacity);
    this.phase = "warmup";
    this.frame = 0;
    this.place(pathFraction(0, this.plan.frames));
    this.status("seam: warming up", true);
  }

  private warmupFrame(f: BenchFlags): void {
    this.fixStep();
    // The sides swap during the warm-up as they will in the measured part, so both have compiled what they need.
    this.applySide(armOf(this.frame, 1, f.block));
    this.place(pathFraction(0, this.plan!.frames));
    if (this.frame === 0 && !this.sceneDrawn()) {
      if (++this.waited % 300 === 0) this.status(`seam: waiting for the scene to draw (${this.waited} frames)`, true);
      if (this.waited < MAX_WAIT) return;
      console.warn(`${PREFIX} the scene hasn't drawn after ${MAX_WAIT} frames: warming up anyway.`);
    }
    const stats = Graphics.frameStats;
    this.quiet = quietRun(this.quiet, stats.shadersMade + stats.pipelinesMade);
    this.frame++;
    this.settled = this.quiet >= QUIET_FRAMES;
    if (this.frame < f.warmup || (!this.settled && this.frame < MAX_WARM)) return;
    this.warmupFrames = this.frame;
    if (!this.settled) console.warn(`${PREFIX} the warm-up did not settle (shaders or pipelines still being made after ${MAX_WARM} frames): measuring anyway.`);
    this.phase = "measure";
    this.frame = 0;
    this.pending = -1;
    this.measureFrame(f);
  }

  private sceneDrawn(): boolean {
    return this.loaded && Graphics.frameStats.triangles > HELD_FRAME_TRIANGLES;
  }

  /** Set the switch for a slot: true for `on` (not under `arms=aa`), false for `off`. */
  private applySide(slot: Slot): void {
    const on = flags!.arms === "cc" || (flags!.arms === "ab" && slot === 1);
    Graphics.renderCore.cascades = on;
  }

  private measureFrame(f: BenchFlags): void {
    this.fixStep();
    const plan = this.plan!;
    if (this.pending !== -1) this.record(this.pending, this.pendingPair, this.pendingUnit);
    const total = totalFrames(plan);
    if (this.frame >= total) return this.endMeasure();
    const frame = planSeamFrame(this.frame, plan);
    this.applySide(frame.slot);
    this.place(frame.t);
    this.pending = frame.sampled ? frame.slot : -1;
    this.pendingPair = frame.pair;
    this.pendingUnit = frame.unit;
    const done = this.frame - plan.cold * plan.frames;
    if (done < 0) {
      if (this.frame % 30 === 0) this.status(`seam: cold pass, ${this.frame} of ${plan.cold * plan.frames} frames`, this.frame % 300 === 0);
    } else if (done % 30 === 0) this.status(`seam: frame ${done} / ${plan.pairs * plan.frames}`, done % 300 === 0);
    this.frame++;
  }

  /** The frame drawn after the previous update, if it made no shader or pipeline; else it is counted and left out. */
  private record(slot: Slot, pair: number, unit: number): void {
    const stats = Graphics.frameStats;
    const side = this.slots[slot]!;
    if (!usableFrame(stats) || !Number.isFinite(stats.cpuMs)) {
      side.excluded++;
      return;
    }
    side.add(stats, pair, unit);
    const passes = stats.passMs;
    if (passes) for (const name in passes) if (isShadowPass(name)) this.shadowNames.add(name);
  }

  private endMeasure(): void {
    this.phase = "capture";
    this.frame = 0;
    // The runner's thread-busy window ends here, before the captures' frames.
    console.log(`${PREFIX} seam: measured`);
    Time.timeScale = 0; // time stopped at the capture frame, as the bench's capture mode does
    this.captureIndex = 0;
    this.captureHeld = 0;
    this.captureTries = 0;
    this.captureWaiting = false;
    this.captureData = null;
    this.status("seam: captures", true);
  }

  /** One frame of the capture phase: hold the side and the camera, then read the canvas, once per capture. */
  private captureFrame(f: BenchFlags): void {
    const c = CAPTURES[this.captureIndex];
    if (!c) return this.finishRun(f);
    this.applySide(c.slot);
    this.place(CAPTURE_T);
    if (this.captureWaiting) return; // the animation-frame callback has not run yet
    if (this.captureData !== null) {
      const data = this.captureData;
      this.captureData = null;
      const ok = data.length >= this.minCaptureChars();
      if (ok || this.captureTries >= CAPTURE_TRIES) {
        if (ok) console.log(`${CAPTURE_PREFIX} ${c.label} ${data}`);
        this.captures.push({ label: c.label, side: c.slot === 0 ? "off" : "on", ok, tries: this.captureTries, chars: data.length });
        this.captureIndex++;
        this.captureHeld = 0;
        this.captureTries = 0;
        return;
      }
    }
    if (++this.captureHeld < CAPTURE_HOLD) return;
    this.captureTries++;
    this.captureWaiting = true;
    requestAnimationFrame(() => {
      this.captureWaiting = false;
      try {
        this.captureData = document.querySelector("canvas")?.toDataURL("image/png") ?? "";
      } catch (err) {
        console.warn(`${PREFIX} the capture failed:`, err);
        this.captureData = "";
      }
    });
  }

  /** A blank canvas encodes to a few KB; a frame of the city to hundreds. */
  private minCaptureChars(): number {
    const canvas = document.querySelector("canvas");
    return Math.max(20_000, Math.floor(((canvas?.width ?? 0) * (canvas?.height ?? 0)) * 0.02));
  }

  private finishRun(f: BenchFlags): void {
    this.phase = "done";
    this.restore();
    void this.finish(f);
  }

  private async finish(f: BenchFlags): Promise<void> {
    const adapter = this.adapter ?? (await readAdapter());
    const stats = Graphics.frameStats;
    const plan = this.plan!;
    const off = this.slots[0]!.report();
    const on = this.slots[1]!.report();
    const coreStats = [...new Set([...Object.keys(off.columns), ...Object.keys(on.columns)])].filter((k) => CORE_STAT.test(k)).sort();
    const missing: Record<string, string> = { ...MISSING };
    for (const k of coreStats) if (/seam/i.test(k)) delete missing.coreSeamMs;
    const report: SeamStationReport = {
      version: SEAM_REPORT_VERSION,
      bench: "seam",
      implemented: true,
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
      cascadesAtCreation,
      settled: this.settled,
      warmupFrames: this.warmupFrames,
      warmup: f.warmup,
      settle: f.settle,
      block: f.block,
      cold: f.cold,
      pairs: f.pairs,
      framesPerPair: plan.frames,
      pathFrames: f.frames,
      crossOriginIsolated: globalThis.crossOriginIsolated === true,
      shadowPasses: [...this.shadowNames].sort(),
      statKeys: Object.keys(stats).sort(),
      coreStats,
      missing,
      captures: this.captures,
      slots: { off, on },
    };
    const json = JSON.stringify(report);
    console.log(`${REPORT_PREFIX} ${json}`);
    if (this.overlay) this.overlay.textContent = `nightcity-bench · seam station done · ${report.backend}${report.software ? " (software)" : ""} · ${SIDES[0]} ${off.frames} frames, ${SIDES[1]} ${on.frames} frames`;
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

  /** The switch as it was (off) and real time. */
  private restore(): void {
    Time.timeScale = 1;
    Graphics.renderCore.cascades = false;
  }

  private fixStep(): void {
    const real = Time.unscaledDeltaTime;
    Time.timeScale = real > 1e-4 ? Math.min(100, FIXED_DT / real) : 1;
  }

  private status(text: string, log = false): void {
    if (this.overlay) this.overlay.textContent = `nightcity-bench · ${text}`;
    if (log) console.log(`${PREFIX} ${text}`);
  }
}
