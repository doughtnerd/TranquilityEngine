// The night-city bench's shadow and many-lights stations (ADR 0782 §10, ADR 0783 §11): with `?bench=path&station=shadows`
// or `station=lights` it measures the city's stations, seven views each, with the feature on and off, in pairs:
//
//   shadows  on: virtual shadow maps (`Graphics.virtualShadows` true); off: cascades and shadow maps (false)
//   lights   on: the local lights sampled per pixel, their shadows traced (`Graphics.manyLights` true); off: clustered (false)
//
// Same tier, same frames: only the public switch differs (as the cluster station flips `Graphics.clusters`). Both features
// are WebGPU's: on WebGL2 both sides draw alike, and compare.mjs skips the A/B gates with its reason.
//
// The views are the children of the scene's "BenchStations" node (tools/generate.mjs writes them), each with one pose
// ("From") or two ("From", "To"); the motion is this file's, by the view's name:
//
//   plaza   still, on the plaza                            (both: the cache, convergence and steady cost)
//   walk    1.5 m/s along the boulevard's sidewalk, 10 s   (both: movers, the crowd's skinned casters)
//   car     15 m/s up the boulevard, 10 s                  (both: page churn, disocclusion)
//   turn    180° in 0.5 s                                  (both: marking and allocation; lost history)
//   cut     held on the boulevard while it settles, then cut to the rooftops (shadows: `pagesPerFrame`, frames to converge)
//   moon    still on the plaza, the moon sweeping 1°/s     (shadows: band refreshes)
//   spots   still, the 16 shadowed floodlights in view     (shadows: slots, local projection)
//   neon    still on the sign wall, a third of its signs animated (lights: response to changing lights)
//   avenue  still down the 1,000-light avenue, "Light Avenue" switched on for the view (lights: flatness against plaza)
//   fog     still in the street with the most steam vents  (lights: froxel sampling)
//
// Every view is by frame index (the city's clock and the camera advance a fixed step a frame), so every run sees the same
// frames at any frame rate. Pair k runs on then off when k is even, off then on when it is odd. Each run warms up first,
// then each view holds `settle` frames (at least MIN_SETTLE) before its samples. The report is one console line,
// `[nightcity-bench] {json}`, a `FeatureStationReport` (benchReport.ts); tools/nightcity-bench/compare.mjs reads it.
//
// Public `myco` API and the browser's own only; like BenchPath.ts it is a system that runs after every script's
// lateUpdate and needs no node in the scene.
import { Camera, Graphics, PresentationSystemGroup, SceneManager, Time, Vector3, system, updateAfter, updateInGroup, type GameObject, type ISystem, Quaternion, type SystemState } from "myco";
import { FIXED_DT, applyMode, applySize, findNode, forwardOf, makeOverlay, setView } from "./benchCamera";
import { readBenchFlags, type BenchFlags } from "./benchFlags";
import { ModeSamples, REPORT_PREFIX, REPORT_VERSION, isSoftware, readAdapter, type AdapterReport, type FeaturePair, type FeatureRun, type FeatureStationReport, type FeatureView, type ModeReport, type ViewMotion } from "./benchReport";

const PREFIX = "[nightcity-bench]";
/** A held first frame draws the UI at most (a few quads); a frame of the city draws far more. */
const HELD_FRAME_TRIANGLES = 64;
/** Frames to wait for the scene to draw before warming up anyway (software rendering compiles pipelines for minutes). */
const MAX_WAIT = 6000;
/** The fewest frames a view holds before its samples (a view's switch-on, the avenue's lights, settle in them). */
const MIN_SETTLE = 8;
/** The scene node whose children are the stations' views. */
const STATIONS_NODE = "BenchStations";
/** The node the avenue view switches on. */
const AVENUE_NODE = "Light Avenue";
/** The node holding the moon's light, which the moon view turns. */
const MOON_NODE = "Moon";
/** The moon's sweep (ADR 0782 §10): degrees a second about the world's up axis. */
const MOON_DEGREES_PER_SECOND = 1;
/** The turn (ADR 0782 §10, 0783 §11): half a turn in half a second. */
const TURN_RADIANS = Math.PI, TURN_SECONDS = 0.5;
/** Seconds of a walk and a drive (the generator's poses are this far apart at their speeds), a cut's, and the moon's sweep. */
const MOVE_SECONDS = 10, CUT_SECONDS = 2, MOON_SECONDS = 4;

type Feature = "shadows" | "lights";
type Side = "on" | "off";
type Phase = "start" | "found" | "warmup" | "measure" | "done";

/** Each station's views, in order, and their motion (frames for a still view come from `still=`). */
const STATION_VIEWS: Record<Feature, readonly (readonly [string, ViewMotion])[]> = {
  shadows: [["plaza", "still"], ["walk", "move"], ["car", "move"], ["turn", "turn"], ["cut", "cut"], ["moon", "moon"], ["spots", "still"]],
  lights: [["plaza", "still"], ["walk", "move"], ["car", "move"], ["turn", "turn"], ["neon", "still"], ["avenue", "avenue"], ["fog", "still"]],
};
const LABELS: Record<Feature, { readonly on: string; readonly off: string }> = { shadows: { on: "vsm", off: "cascades" }, lights: { on: "sampled", off: "clustered" } };

/** A view's frames: still views take `still=`, the others their motion's seconds at the fixed step. */
function viewFrames(motion: ViewMotion, still: number): number {
  const seconds = motion === "move" ? MOVE_SECONDS : motion === "turn" ? TURN_SECONDS : motion === "cut" ? CUT_SECONDS : motion === "moon" ? MOON_SECONDS : 0;
  return seconds > 0 ? Math.max(2, Math.round(seconds / FIXED_DT)) : still;
}

/** The sides a flag asks for: both for "ab" or none, else the one named. */
function sidesOf(feature: Feature, f: BenchFlags): "ab" | Side {
  const v = feature === "shadows" ? f.shadows : f.lights;
  if (v === null || v === "ab") return "ab";
  return v === LABELS[feature].on ? "on" : "off";
}

/** Set the feature's switch for a side. */
function applySide(feature: Feature, side: Side): void {
  if (feature === "shadows") Graphics.virtualShadows = side === "on";
  else Graphics.manyLights = side === "on";
}

const flags: BenchFlags | null = typeof location === "undefined" ? null : readBenchFlags(location.search);
/** The one World the station runs in (the first one with a main camera), claimed on its first frame. */
let claimed = false;

/** A fixed pose: where the camera is and which way it looks (radians). */
interface Pose {
  readonly at: Vector3;
  readonly yaw: number;
  readonly pitch: number;
}

/** A view as the station runs it. */
interface View extends FeatureView {
  readonly from: Pose;
  readonly to: Pose | null;
}

@system("nightcity.FeatureStation")
@updateInGroup(PresentationSystemGroup)
@updateAfter("engine.LateUpdateScripts")
export class FeatureStationSystem implements ISystem {
  private active = false;
  private feature: Feature = "shadows";
  private phase: Phase = "start";
  private camera: Camera | null = null;
  private views: View[] = [];
  private avenue: GameObject | null = null;
  private moon: GameObject | null = null;
  /** The moon's rotation at the start, put back after each moon view. */
  private moonStart: Quaternion | null = null;
  private plan: { pair: number; side: Side }[] = [];
  private run = 0;
  private view = 0;
  private frame = 0;
  private measuredLast = false;
  private samples: ModeSamples | null = null;
  private current: Record<string, ModeReport> = {};
  private readonly pairs: { order: Side[]; on: FeatureRun | null; off: FeatureRun | null }[] = [];
  private readonly at = new Vector3();
  /** The moon's turn so far (scratch). */
  private readonly sweep = new Quaternion();
  private adapter: AdapterReport | null = null;
  private upscaling = "nativeAA";
  private overlay: HTMLElement | null = null;
  private loaded = false;
  private waited = 0;

  onCreate(): void {
    const station = flags?.station;
    this.active = (station === "shadows" || station === "lights") && !claimed;
    if (station === "shadows" || station === "lights") this.feature = station;
  }

  onUpdate(state: SystemState): void {
    if (!this.active || !flags) return;
    switch (this.phase) {
      case "start":
        return this.claim();
      case "found":
        return this.start(state, flags);
      case "warmup":
        return this.warmupFrame(flags);
      case "measure":
        return this.measureFrame(flags);
      case "done":
        return;
    }
  }

  onDestroy(): void {
    if (this.active && this.phase !== "done") this.restore();
  }

  // --- Phases ---------------------------------------------------------------------------------------------------------

  /** The first World with a main camera takes the station; the city's own scene holds it. */
  private claim(): void {
    if (claimed) {
      this.active = false;
      return;
    }
    if (!Camera.main) return;
    claimed = true;
    this.phase = "found";
  }

  private start(state: SystemState, f: BenchFlags): void {
    const camera = Camera.main;
    if (!camera) return;
    this.camera = camera;
    const roots = state.world.sceneNodes;
    const stations = findNode(roots, STATIONS_NODE);
    this.avenue = findNode(roots, AVENUE_NODE);
    this.moon = findNode(roots, MOON_NODE);
    this.moonStart = this.moon?.transform?.rotation.clone() ?? null;
    const missing: string[] = [];
    for (const [name, motion] of STATION_VIEWS[this.feature]) {
      const node = stations?.children.find((c) => c.name === name);
      const from = poseOf(node?.children[0]), to = poseOf(node?.children[1]);
      if (!from || ((motion === "move" || motion === "cut") && !to)) {
        missing.push(name);
        continue;
      }
      this.views.push({ name, motion, frames: viewFrames(motion, f.still), from, to });
    }
    if (this.feature === "lights" && !this.avenue) missing.push(AVENUE_NODE);
    if (this.feature === "shadows" && !this.moon?.transform) missing.push(MOON_NODE);
    if (missing.length) {
      console.warn(`${PREFIX} this scene lacks the ${this.feature} station's ${missing.join(", ")} (the night-city sample's main scene has them, under "${STATIONS_NODE}"). Nothing to measure.`);
      this.phase = "done";
      return;
    }
    if (f.tier !== null && f.tier !== Graphics.quality) Graphics.quality = f.tier;
    if (f.size) applySize(f.size);
    const mode = f.modes[0]!;
    if (applyMode(mode)) this.upscaling = mode === "native" ? "nativeAA" : mode;
    else console.warn(`${PREFIX} ${mode} isn't an upscaling mode: measuring nativeAA.`);
    const sides = sidesOf(this.feature, f);
    for (let p = 0; p < f.pairs; p++) {
      const order: Side[] = sides === "ab" ? (p % 2 === 0 ? ["on", "off"] : ["off", "on"]) : [sides];
      this.pairs.push({ order, on: null, off: null });
      for (const side of order) this.plan.push({ pair: p, side });
    }
    void readAdapter().then((a) => (this.adapter = a));
    SceneManager.whenReady().then(
      () => (this.loaded = true),
      (err: unknown) => {
        console.warn(`${PREFIX} the scene's load failed; benchmarking what drew:`, err);
        this.loaded = true;
      },
    );
    this.overlay = makeOverlay();
    this.beginRun();
  }

  private beginRun(): void {
    const { side } = this.plan[this.run]!;
    applySide(this.feature, side);
    this.phase = "warmup";
    this.frame = 0;
    this.view = 0;
    this.measuredLast = false;
    this.current = {};
    this.samples = null;
    this.enterView(this.views[0]!);
    this.place(this.views[0]!, 0, true);
    this.status(`run ${this.run + 1} / ${this.plan.length} (${this.label(side)}): warming up`, true);
  }

  private warmupFrame(f: BenchFlags): void {
    this.fixStep();
    this.place(this.views[0]!, 0, true);
    if (this.run === 0 && this.frame === 0 && !this.sceneDrawn()) {
      if (++this.waited % 300 === 0) this.status(`waiting for the scene to draw (${this.waited} frames)`, true);
      if (this.waited < MAX_WAIT) return;
      console.warn(`${PREFIX} the scene hasn't drawn after ${MAX_WAIT} frames: warming up anyway.`);
    }
    if (++this.frame < f.warmup) return;
    this.phase = "measure";
    this.frame = 0;
    this.view = 0;
    this.samples = new ModeSamples(this.views[0]!.frames);
    this.measureFrame(f);
  }

  private sceneDrawn(): boolean {
    return this.loaded && Graphics.frameStats.triangles > HELD_FRAME_TRIANGLES;
  }

  /** One frame of the measured part: read the last frame's stats if it was a sample, then place this one. */
  private measureFrame(f: BenchFlags): void {
    this.fixStep();
    if (this.measuredLast) this.samples!.add(Graphics.frameStats);
    const view = this.views[this.view]!;
    const settle = Math.max(f.settle, MIN_SETTLE);
    if (this.frame >= settle + view.frames) return this.endView(f);
    const settling = this.frame < settle;
    const i = settling ? 0 : this.frame - settle;
    this.place(view, i, settling);
    this.measuredLast = !settling;
    if (this.frame % 30 === 0) this.status(`run ${this.run + 1} / ${this.plan.length} (${this.label(this.plan[this.run]!.side)}): ${view.name} ${this.frame} / ${settle + view.frames}`, this.frame % 300 === 0);
    this.frame++;
  }

  private endView(f: BenchFlags): void {
    const view = this.views[this.view]!;
    this.current[view.name] = this.samples!.report();
    this.samples = null;
    this.frame = 0;
    this.measuredLast = false;
    this.leaveView(view);
    if (++this.view < this.views.length) {
      const next = this.views[this.view]!;
      this.enterView(next);
      this.samples = new ModeSamples(next.frames);
      return this.measureFrame(f);
    }
    const { pair, side } = this.plan[this.run]!;
    this.pairs[pair]![side] = this.current;
    if (++this.run < this.plan.length) return this.beginRun();
    this.phase = "done";
    this.restore();
    void this.finish(f);
  }

  private async finish(f: BenchFlags): Promise<void> {
    const adapter = this.adapter ?? (await readAdapter());
    const stats = Graphics.frameStats;
    const report: FeatureStationReport = {
      version: REPORT_VERSION,
      bench: this.feature,
      path: "BenchStations",
      scene: this.camera?.node.scene?.name ?? null,
      views: this.views.map(({ name, motion, frames }) => ({ name, motion, frames })),
      warmup: f.warmup,
      settle: Math.max(f.settle, MIN_SETTLE),
      tier: Graphics.quality,
      upscaling: this.upscaling,
      dynamic: f.dynamic,
      size: f.size,
      backend: stats.backend,
      adapter,
      software: isSoftware(adapter, stats.backend),
      sides: sidesOf(this.feature, f),
      labels: LABELS[this.feature],
      pairs: this.pairs as FeaturePair[],
    };
    const json = JSON.stringify(report);
    console.log(`${REPORT_PREFIX} ${json}`);
    if (this.overlay) {
      this.overlay.textContent = `nightcity-bench · ${this.feature} station done · ${report.backend}${report.software ? " (software)" : ""} · ${this.pairs.length} pair(s)\n\n${REPORT_PREFIX} ${json}`;
      this.overlay.style.userSelect = "text";
    }
    if (f.post) {
      try {
        await fetch("/nightcity-bench/report", { method: "POST", headers: { "Content-Type": "application/json" }, body: json });
      } catch (err) {
        console.warn(`${PREFIX} couldn't send the report to the server:`, err);
      }
    }
  }

  // --- Views ----------------------------------------------------------------------------------------------------------

  private enterView(view: View): void {
    if (view.motion === "avenue") this.avenue?.setActive(true);
  }

  private leaveView(view: View): void {
    if (view.motion === "avenue") this.avenue?.setActive(false);
    if (view.motion === "moon" && this.moonStart) this.moon!.transform!.rotation = this.moonStart;
  }

  /** Put the camera (and the moon) where `view` is at its sampled frame `i`; `settling`: the frames before its samples. */
  private place(view: View, i: number, settling: boolean): void {
    const camera = this.camera;
    if (!camera) return;
    const { from, to } = view;
    const t = view.frames > 1 ? i / (view.frames - 1) : 0;
    switch (view.motion) {
      case "move": {
        const a = from.at, b = to!.at;
        this.at.set(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);
        return setView(camera, this.at, from.yaw, from.pitch);
      }
      case "turn":
        return setView(camera, from.at, from.yaw + (settling ? 0 : (TURN_RADIANS * i) / Math.max(1, view.frames - 1)), from.pitch);
      case "cut": {
        const p = settling ? from : to!;
        return setView(camera, p.at, p.yaw, p.pitch);
      }
      case "moon": {
        setView(camera, from.at, from.yaw, from.pitch);
        const moon = this.moon?.transform;
        if (moon && this.moonStart) {
          const degrees = settling ? 0 : MOON_DEGREES_PER_SECOND * i * FIXED_DT;
          moon.rotation = this.moonStart; // copied in
          moon.rotate(this.sweep.setFromEuler(0, (degrees * Math.PI) / 180, 0)); // about the world's up (the moon is a root)
        }
        return;
      }
      default:
        return setView(camera, from.at, from.yaw, from.pitch);
    }
  }

  // --- Helpers --------------------------------------------------------------------------------------------------------

  private label(side: Side): string {
    return LABELS[this.feature][side];
  }

  /** The switches and the scene as they were: the feature on, the avenue off, the moon back, real time. */
  private restore(): void {
    Time.timeScale = 1;
    applySide(this.feature, "on");
    this.avenue?.setActive(false);
    if (this.moonStart && this.moon?.transform) this.moon.transform.rotation = this.moonStart;
  }

  /** Content advances by FIXED_DT next frame (the scale applies to the real step the next frame gets). */
  private fixStep(): void {
    const real = Time.unscaledDeltaTime;
    Time.timeScale = real > 1e-4 ? Math.min(100, FIXED_DT / real) : 1;
  }

  private status(text: string, log = false): void {
    if (this.overlay) this.overlay.textContent = `nightcity-bench · ${this.feature} station · ${text}`;
    if (log) console.log(`${PREFIX} ${text}`);
  }
}

/** A pose node's place and view, or null for no node. */
function poseOf(node: GameObject | undefined): Pose | null {
  if (!node?.transform) return null;
  const forward = forwardOf(node);
  return { at: node.transform.worldPosition.clone(), yaw: Math.atan2(forward.x, forward.z), pitch: -Math.atan2(forward.y, Math.hypot(forward.x, forward.z) || 1e-9) };
}
