// The night-city bench's shadow, many-lights and GI stations (ADR 0782 §10, ADR 0783 §11, ADR 0784 §12): with
// `?bench=path&station=shadows`, `station=lights` or `station=gi` it measures the city's stations (seven views for the
// first two, ten for GI) with the feature on and off, in pairs:
//
//   shadows  on: virtual shadow maps (`Graphics.virtualShadows` true); off: cascades and shadow maps (false)
//   lights   on: the local lights sampled per pixel, their shadows traced (`Graphics.manyLights` true); off: clustered (false)
//   gi       on: indirect light traced at the tier's level (`Graphics.globalIllumination` true); off: lightmaps, probe
//            volumes and SSGI (false). `reflections=` sets traced reflections for both sides (`Graphics.tracedReflections`)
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
//   fog     still in the street with the most steam vents  (lights: froxel sampling; gi: station 17, froxel ambient)
//   signs   still down the sign wall's street with every light component off and the windows, storefronts, lamp heads
//           and car lights dark: the street lit by its emissive signs alone (gi: station 8)
//   wet     still over the wet street's puddles           (gi: station 14, reflections' worst share of smooth pixels)
//   garage  still across the boulevard from "GI Garage", switched on for the view: its door rises over the view and
//           its 40 cars drive north at 15 m/s (gi: station 15, the stash and light through the opening)
//
// The GI station's views are §12's stations 8-17: signs (8), plaza (9), walk (10), car (11), turn (12), neon (13, a third
// of the wall's signs animated by the city's clock), wet (14), garage (15), cut (16), fog (17).
//
// The lights station's turn, with the lights sampled, also records how the lighting catches up (ADR 0783 §11): after its
// samples it holds the turn's last pose, reading the lighting's energy (`Graphics.frameStats.lightEnergy`) for HOLD frames,
// then switches the player's reference mode on through the bench's route (`globalThis.__mycoBench`, which the player
// installs on a page opened with `?bench=`), waits for it to accumulate REFERENCE_FRAMES frames and reads its energy; the
// turn's report carries both as `convergence`. Without the route (another player) it records nothing, and compare.mjs
// skips the gate with its reason. The held frames aren't samples.
//
// Every view is by frame index (the city's clock and the camera advance a fixed step a frame), so every run sees the same
// frames at any frame rate. Pair k runs on then off when k is even, off then on when it is odd. Each run warms up first,
// then each view holds `settle` frames (at least MIN_SETTLE) before its samples. The report is one console line,
// `[nightcity-bench] {json}`, a `FeatureStationReport` (benchReport.ts); tools/nightcity-bench/compare.mjs reads it.
//
// Public `myco` API and the browser's own only; like BenchPath.ts it is a system that runs after every script's
// lateUpdate and needs no node in the scene.
import { Camera, Color, Graphics, Light, Material, PresentationSystemGroup, SceneManager, Time, Vector3, system, updateAfter, updateInGroup, type GameObject, type ISystem, Quaternion, type SystemState } from "myco";
import { FIXED_DT, applyGiFlags, applyMode, applySize, findNode, forwardOf, makeOverlay, setView } from "./benchCamera";
import { readBenchFlags, type BenchFlags } from "./benchFlags";
import { ModeSamples, REPORT_PREFIX, REPORT_VERSION, isSoftware, readAdapter, type AdapterReport, type ConvergenceReport, type FeaturePair, type FeatureRun, type FeatureStationReport, type FeatureView, type ModeReport, type ViewMotion } from "./benchReport";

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
/** The node the garage view switches on (tools/generate.mjs: the room, its door and the 40 cars). */
const GARAGE_NODE = "GI Garage";
/** The garage's door, the cars' name, how far the door rises over the view (m) and the cars' speed (m/s, north). */
const GARAGE_DOOR = "Garage Door", GARAGE_CAR = "GI Car", DOOR_RISE = 4.4, GARAGE_CAR_SPEED = 15;
/** The cars' loop along the boulevard (z, m): a car passing its end comes back at its start. */
const GARAGE_LOOP: readonly [number, number] = [-360, -80];
/**
 * The emissive materials that aren't signs (tools/generate.mjs): the signs view darkens them, so the street is lit by
 * its signs alone (ADR 0784 §12, station 8, the Matrix night mode of Lumen p. 164).
 */
export const NON_SIGN_EMISSIVE: readonly string[] = [
  "facade_office",
  "facade_tenement",
  "facade_neon",
  "facade_tower",
  "shop_warm",
  "shop_cool",
  "shop_pink",
  "shop_green",
  "lamp_glow",
  "headlight",
  "taillight",
  "vending_screen",
  "beacon_red",
  // The third-party models' lit parts (tools/hifi.mjs): lanterns, bulbs and the kit facades' lit windows.
  "lantern_sodium",
  "lantern_led",
  "bulb_sodium",
  "bulb_led",
  ...[0, 1, 2, 3, 4].map((k) => `window_lit_tenement_${k}`),
  ...[0, 1, 2, 3].map((k) => `window_lit_neon_${k}`),
].map((name) => `asset:materials/${name}.material.json`);
/** The node holding the moon's light, which the moon view turns. */
const MOON_NODE = "Moon";
/** The moon's sweep (ADR 0782 §10): degrees a second about the world's up axis. */
const MOON_DEGREES_PER_SECOND = 1;
/** The turn (ADR 0782 §10, 0783 §11): half a turn in half a second. */
const TURN_RADIANS = Math.PI, TURN_SECONDS = 0.5;
/** Seconds of a walk and a drive (the generator's poses are this far apart at their speeds), a cut's, and the moon's sweep. */
const MOVE_SECONDS = 10, CUT_SECONDS = 2, MOON_SECONDS = 4;

/** The turn's convergence (ADR 0783 §11): frames held at the last pose, read from LEAD frames before it. */
const HOLD = 24, LEAD = 6;
/** Reference mode's frames before its energy counts (it accumulates up to 64), and the most frames to wait for them. */
const REFERENCE_FRAMES = 64, REFERENCE_WAIT = 600;

type Feature = "shadows" | "lights" | "gi";
type Side = "on" | "off";
type Phase = "start" | "found" | "warmup" | "measure" | "done";

/** Each station's views, in order, and their motion (frames for a still view come from `still=`). */
const STATION_VIEWS: Record<Feature, readonly (readonly [string, ViewMotion])[]> = {
  shadows: [["plaza", "still"], ["walk", "move"], ["car", "move"], ["turn", "turn"], ["cut", "cut"], ["moon", "moon"], ["spots", "still"]],
  lights: [["plaza", "still"], ["walk", "move"], ["car", "move"], ["turn", "turn"], ["neon", "still"], ["avenue", "avenue"], ["fog", "still"]],
  gi: [["signs", "signs"], ["plaza", "still"], ["walk", "move"], ["car", "move"], ["turn", "turn"], ["neon", "still"], ["wet", "still"], ["garage", "garage"], ["cut", "cut"], ["fog", "still"]],
};
const LABELS: Record<Feature, { readonly on: string; readonly off: string }> = { shadows: { on: "vsm", off: "cascades" }, lights: { on: "sampled", off: "clustered" }, gi: { on: "gi", off: "off" } };

/** A view's frames: still views take `still=`, the others their motion's seconds at the fixed step. */
function viewFrames(motion: ViewMotion, still: number): number {
  const seconds = motion === "move" || motion === "garage" ? MOVE_SECONDS : motion === "turn" ? TURN_SECONDS : motion === "cut" ? CUT_SECONDS : motion === "moon" ? MOON_SECONDS : 0;
  return seconds > 0 ? Math.max(2, Math.round(seconds / FIXED_DT)) : still;
}

/** The sides a flag asks for: both for "ab" or none, else the one named. */
function sidesOf(feature: Feature, f: BenchFlags): "ab" | Side {
  if (feature === "gi") return f.gi === null || f.gi === "ab" ? "ab" : f.gi === "off" ? "off" : "on";
  const v = feature === "shadows" ? f.shadows : f.lights;
  if (v === null || v === "ab") return "ab";
  return v === LABELS[feature].on ? "on" : "off";
}

/** Set the feature's switch for a side. */
function applySide(feature: Feature, side: Side): void {
  if (feature === "shadows") Graphics.virtualShadows = side === "on";
  else if (feature === "lights") Graphics.manyLights = side === "on";
  else Graphics.globalIllumination = side === "on";
}

const flags: BenchFlags | null = typeof location === "undefined" ? null : readBenchFlags(location.search);
/** The one World the station runs in (the first one with a main camera), claimed on its first frame. */
let claimed = false;

/** The bench's route to reference mode, when the player installed one (src/player/main.ts; no other page has it). */
interface BenchRoute {
  lightsReference?(on: boolean): void;
}
const benchRoute = (): BenchRoute | null => (globalThis as { __mycoBench?: BenchRoute }).__mycoBench ?? null;

/**
 * The turn's convergence record: the energy at each frame after the turn's last pose, then reference mode's. `tick`
 * counts the station's frames; the frame stats read at tick t describe the frame placed at t − 1, and their energy the one
 * `lightCountersLate` frames before that. Its buffer is sized once.
 */
class TurnConvergence {
  private readonly energy = new Float64Array(HOLD);
  /** The tick that placed the turn's last pose; the tick reference mode reached its frames (-1: not yet). */
  private end = 0;
  private referenceAt = -1;
  private reference = 0;
  private referenceFrames = 0;
  private waited = 0;

  /** The turn's last pose is placed at `tick`. */
  begin(tick: number): void {
    this.energy.fill(Number.NaN);
    this.end = tick;
    this.referenceAt = -1;
    this.reference = 0;
    this.referenceFrames = 0;
    this.waited = 0;
  }

  /** Read this tick's stats (from LEAD frames before the end, so the energy pass is on by the turn's end). */
  observe(tick: number): void {
    const stats = Graphics.frameStats;
    const energy = stats.lightEnergy;
    const k = tick - 1 - stats.lightCountersLate - this.end;
    if (k >= 0 && k < HOLD && energy > 0) this.energy[k] = energy; // 0: no counters described that frame
  }

  /** One frame of the reference: true while it still waits. Turns the route on at the first, off at the last. */
  referenceFrame(tick: number, route: BenchRoute): boolean {
    if (this.waited++ === 0) route.lightsReference?.(true);
    const stats = Graphics.frameStats;
    const energy = stats.lightEnergy;
    if (this.referenceAt < 0 && stats.lightReferenceFrames >= REFERENCE_FRAMES) this.referenceAt = tick - 1;
    // The energy of a frame at or after the one that had the frames (the counters lag).
    if (this.referenceAt >= 0 && tick - 1 - stats.lightCountersLate >= this.referenceAt && energy > 0) {
      this.reference = energy;
      this.referenceFrames = stats.lightReferenceFrames;
    } else if (this.waited < REFERENCE_WAIT) return true;
    route.lightsReference?.(false);
    return false;
  }

  /** The record (null when reference mode gave nothing: no counters, or it never accumulated). */
  report(): ConvergenceReport | null {
    if (!(this.reference > 0)) return null;
    const energy: (number | null)[] = [];
    for (let k = 0; k < HOLD; k++) energy.push(Number.isNaN(this.energy[k]!) ? null : this.energy[k]!);
    return { energy, reference: this.reference, referenceFrames: this.referenceFrames };
  }
}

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
  private roots: readonly GameObject[] = [];
  private garage: GameObject | null = null;
  private door: GameObject | null = null;
  /** The garage's cars and where each starts (z), put back after the view. */
  private cars: GameObject[] = [];
  private carStarts: number[] = [];
  private doorStart = 0;
  /** The light components the signs view turned off, to turn back on. */
  private darkened: Light[] = [];
  /** The GI station's labels (on: the tier's GI level) and its traced reflections' level measured, or null. */
  private labels: { on: string; off: string } = LABELS.shadows;
  private reflections: string | null = null;
  /** The moon's rotation at the start, put back after each moon view. */
  private moonStart: Quaternion | null = null;
  private plan: { pair: number; side: Side }[] = [];
  private run = 0;
  private view = 0;
  private frame = 0;
  private measuredLast = false;
  /** The station's frames while measuring (TurnConvergence's clock), and the turn's convergence when it records one. */
  private tick = 0;
  private readonly turn = new TurnConvergence();
  /** Frames since the turn's samples ended (-1: not converging). */
  private held = -1;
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
    this.active = (station === "shadows" || station === "lights" || station === "gi") && !claimed;
    if (station === "shadows" || station === "lights" || station === "gi") this.feature = station;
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
    this.roots = roots;
    const stations = findNode(roots, STATIONS_NODE);
    this.avenue = findNode(roots, AVENUE_NODE);
    this.moon = findNode(roots, MOON_NODE);
    this.moonStart = this.moon?.transform?.rotation.clone() ?? null;
    this.garage = findNode(roots, GARAGE_NODE);
    if (this.garage) {
      this.door = findNode(this.garage.children, GARAGE_DOOR);
      this.doorStart = this.door?.transform?.position.y ?? 0;
      this.cars = this.garage.children.filter((c) => c.name === GARAGE_CAR && !!c.transform);
      this.carStarts = this.cars.map((c) => c.transform!.position.z);
    }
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
    if (this.feature === "gi" && (!this.garage || !this.door?.transform)) missing.push(GARAGE_NODE);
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
    this.labels = LABELS[this.feature];
    if (this.feature === "gi") {
      // ADR 0784 §12: the reflections for both sides, and "on" named after the tier's GI level (`gi=` can't choose one).
      const measured = applyGiFlags(f.gi === "ab" || f.gi === "off" ? null : f.gi, f.reflections);
      this.reflections = measured.reflections;
      const level = Graphics.tier.globalIllumination;
      this.labels = { on: level === "off" ? "gi" : level, off: "off" };
      if (level === "off") console.warn(`${PREFIX} tier ${Graphics.quality} has no global illumination: both sides draw alike (choose a tier with it: tier=High).`);
    }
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
    this.held = -1;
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
    this.tick++;
    if (this.measuredLast) this.samples!.add(Graphics.frameStats);
    const view = this.views[this.view]!;
    const settle = Math.max(f.settle, MIN_SETTLE);
    const converges = this.converges(view);
    if (converges && this.frame >= settle + view.frames - LEAD) this.turn.observe(this.tick);
    if (this.frame >= settle + view.frames) {
      if (converges && this.holdFrame(view)) return;
      return this.endView(f);
    }
    const settling = this.frame < settle;
    const i = settling ? 0 : this.frame - settle;
    if (converges && i === view.frames - 1) this.turn.begin(this.tick);
    this.place(view, i, settling);
    this.measuredLast = !settling;
    if (this.frame % 30 === 0) this.status(`run ${this.run + 1} / ${this.plan.length} (${this.label(this.plan[this.run]!.side)}): ${view.name} ${this.frame} / ${settle + view.frames}`, this.frame % 300 === 0);
    this.frame++;
  }

  /** Whether this view records the turn's convergence: the lights station's turn, sampled, with a route to reference mode. */
  private converges(view: View): boolean {
    return this.feature === "lights" && view.motion === "turn" && this.plan[this.run]!.side === "on" && benchRoute() !== null;
  }

  /** One frame held at the turn's last pose (not a sample): HOLD frames, then reference mode's. True while it holds. */
  private holdFrame(view: View): boolean {
    this.measuredLast = false;
    Time.timeScale = 0; // the city holds still too, so the reference sees the frame the held energy saw
    this.place(view, view.frames - 1, false);
    if (++this.held < HOLD + LEAD) return true; // the last held frames' energy arrives late
    return this.turn.referenceFrame(this.tick, benchRoute()!);
  }

  private endView(f: BenchFlags): void {
    const view = this.views[this.view]!;
    const convergence = this.held >= 0 ? this.turn.report() : null;
    this.held = -1;
    this.current[view.name] = convergence ? { ...this.samples!.report(), convergence } : this.samples!.report();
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
      labels: this.labels,
      pairs: this.pairs as FeaturePair[],
      ...(this.reflections !== null ? { reflections: this.reflections } : null),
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
    if (view.motion === "garage") this.garage?.setActive(true);
    if (view.motion === "signs") this.darken(true);
  }

  private leaveView(view: View): void {
    if (view.motion === "avenue") this.avenue?.setActive(false);
    if (view.motion === "moon" && this.moonStart) this.moon!.transform!.rotation = this.moonStart;
    if (view.motion === "garage") this.resetGarage();
    if (view.motion === "signs") this.darken(false);
  }

  /** Station 8: every light component and the non-sign emissive materials off (`on`), or back as they were. */
  private darken(on: boolean): void {
    if (on) {
      const visit = (nodes: readonly GameObject[]): void => {
        for (const n of nodes) {
          for (const light of n.getComponents(Light))
            if (light.enabled) {
              light.enabled = false;
              this.darkened.push(light);
            }
          visit(n.children);
        }
      };
      visit(this.roots);
      for (const path of NON_SIGN_EMISSIVE) Material.shared(path).setColor("emission", Color.black);
      return;
    }
    for (const light of this.darkened) light.enabled = true;
    this.darkened.length = 0;
    for (const path of NON_SIGN_EMISSIVE) Material.shared(path).clear("emission");
  }

  /** The garage off, its door shut and its cars back where they started. */
  private resetGarage(): void {
    this.garage?.setActive(false);
    const door = this.door?.transform;
    if (door) {
      const p = door.position;
      door.position = this.at.set(p.x, this.doorStart, p.z);
    }
    for (let k = 0; k < this.cars.length; k++) {
      const t = this.cars[k]!.transform!;
      const p = t.position;
      t.position = this.at.set(p.x, p.y, this.carStarts[k]!);
    }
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
      case "garage": {
        setView(camera, from.at, from.yaw, from.pitch);
        // The door rises over the sampled frames; the cars drive north the whole view, looping along the boulevard.
        const door = this.door?.transform;
        if (door) {
          const p = door.position;
          door.position = this.at.set(p.x, this.doorStart + (settling ? 0 : DOOR_RISE * t), p.z);
        }
        const [z0, z1] = GARAGE_LOOP, span = z1 - z0;
        const travelled = settling ? 0 : GARAGE_CAR_SPEED * i * FIXED_DT;
        for (let k = 0; k < this.cars.length; k++) {
          const c = this.cars[k]!.transform!;
          const p = c.position;
          c.position = this.at.set(p.x, p.y, z0 + ((((this.carStarts[k]! - z0 + travelled) % span) + span) % span));
        }
        return;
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
    return this.labels[side];
  }

  /** The switches and the scene as they were: the feature on, the avenue off, the moon back, real time. */
  private restore(): void {
    Time.timeScale = 1;
    benchRoute()?.lightsReference?.(false);
    applySide(this.feature, "on");
    this.avenue?.setActive(false);
    if (this.moonStart && this.moon?.transform) this.moon.transform.rotation = this.moonStart;
    if (this.darkened.length) this.darken(false);
    if (this.garage) this.resetGarage();
    if (this.feature === "gi") {
      Graphics.globalIllumination = true;
      Graphics.tracedReflections = true;
    }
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
