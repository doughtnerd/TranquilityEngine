// The night-city bench's cluster station (ADR 0781 §9, "The benchmark"): with `?bench=path&station=clusters` it loads
// the station's own scene (scenes/station.scene.json) and switches the cluster station's district on (the node "Cluster Station", inactive in the scene), then measures
// three views of it, each by frame index so every run sees the same frames at any frame rate:
//
//   path   the camera along the scene's `ClusterPath` through the district's dense blocks (`frames` frames)
//   still  the camera held at `ClusterStill`'s pose (`still` frames)
//   turn   the camera at `ClusterTurn`'s pose turning once round (`turn` frames), the worst case for occlusion
//
// and does so with clusters on and with them off, in pairs: the district's cluster models ("Clusters On", imported as
// cluster meshes) draw every run, and a run sets the public switch `Graphics.clusters` (ADR 0788) for its side: on, they
// draw through the GPU-culled cluster pipeline; off, their classic levels. Same models, same frames: only the switch
// differs. ("Clusters Off", the district's twin built without the cluster import setting, stays inactive: it was the A/B
// before the switch was public.) Pair k runs on then off when k is even, off then on when it is odd, so drift in the
// machine doesn't favour one side. Each run warms up first, then each view holds `settle` frames before its samples (the
// cluster counters, `Graphics.frameStats.clusterTriangles` and the rest, come back from the GPU a few frames late). The
// report is one console line, `[nightcity-bench] {json}`, a `StationReport` (benchReport.ts);
// tools/nightcity-bench/compare.mjs reads it.
//
// Public `myco` API and the browser's own only; like BenchPath.ts it is a system that runs after every script's
// lateUpdate and needs no node in the scene.
import { Camera, Graphics, PresentationSystemGroup, SceneManager, Time, Vector3, system, updateAfter, updateInGroup, type GameObject, type ISystem, type SystemState } from "myco";
import { FIXED_DT, applyMode, applySize, findNode, forwardOf, makeOverlay, pathPoints, setView, splinePose } from "./benchCamera";
import { readBenchFlags, type BenchFlags } from "./benchFlags";
import { ModeSamples, REPORT_PREFIX, REPORT_VERSION, isSoftware, readAdapter, type AdapterReport, type ModeReport, type StationPair, type StationReport, type StationRun } from "./benchReport";

const PREFIX = "[nightcity-bench]";
/** How far ahead along the path the camera looks, as a fraction of the path. */
const LOOK_AHEAD = 0.01;
/** A held first frame draws the UI at most (a few quads); the station's ground alone draws more. */
const HELD_FRAME_TRIANGLES = 64;
/** Frames to wait for the scene to draw before warming up anyway (software rendering compiles pipelines for minutes). */
const MAX_WAIT = 6000;
/** The fewest frames a view holds before its samples: the cluster counters arrive up to a few frames late. */
const MIN_SETTLE = 8;

const flags: BenchFlags | null = typeof location === "undefined" ? null : readBenchFlags(location.search);
/** The one World the station runs in (the first one with a main camera), claimed on its first frame. */
let claimed = false;

type Side = "on" | "off";
type View = "path" | "still" | "turn";
const VIEWS: readonly View[] = ["path", "still", "turn"];
type Phase = "start" | "loading" | "found" | "warmup" | "measure" | "done";
/** The station's own scene (the city's stays as it is, so the main bench is unchanged by it). */
const STATION_SCENE = "scenes/station.scene.json";

/** A fixed view: where the camera is and which way it looks (radians). */
interface FixedView {
  readonly at: Vector3;
  readonly yaw: number;
  readonly pitch: number;
}

@system("nightcity.ClusterStation")
@updateInGroup(PresentationSystemGroup)
@updateAfter("engine.LateUpdateScripts")
export class ClusterStationSystem implements ISystem {
  private active = false;
  private phase: Phase = "start";
  private camera: Camera | null = null;
  private points: Vector3[] = [];
  private still: FixedView | null = null;
  private turn: FixedView | null = null;
  private station: GameObject | null = null;
  private city: GameObject | null = null;
  /** The district's cluster models (both sides draw them) and their classic twin (kept inactive). */
  private twins: Record<Side, GameObject | null> = { on: null, off: null };
  /** Every run of the plan, in order: which pair and which side. */
  private plan: { pair: number; side: Side }[] = [];
  private run = 0;
  private view = 0;
  /** Frames into the current phase or view. */
  private frame = 0;
  private measuredLast = false;
  private samples: ModeSamples | null = null;
  private current: Partial<Record<View, ModeReport>> = {};
  private readonly pairs: { order: Side[]; on: StationRun | null; off: StationRun | null }[] = [];
  private readonly at = new Vector3();
  private readonly look = new Vector3();
  private readonly ahead = new Vector3();
  private adapter: AdapterReport | null = null;
  private upscaling = "nativeAA";
  private overlay: HTMLElement | null = null;
  private loaded = false;
  private waited = 0;

  onCreate(): void {
    this.active = flags !== null && flags.station === "clusters" && !claimed;
  }

  onUpdate(state: SystemState): void {
    if (!this.active || !flags) return;
    switch (this.phase) {
      case "start":
        return this.load();
      case "loading":
        return;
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
    if (this.active && this.phase !== "done") {
      Time.timeScale = 1;
      Graphics.clusters = true;
    }
  }

  // --- Phases ---------------------------------------------------------------------------------------------------------

  /** The first World with a main camera takes the bench and swaps the city's scene for the station's. */
  private load(): void {
    if (claimed) {
      this.active = false;
      return;
    }
    if (!Camera.main) return;
    claimed = true;
    this.phase = "loading";
    SceneManager.load(STATION_SCENE).then(
      () => (this.phase = "found"),
      (err: unknown) => {
        console.warn(`${PREFIX} couldn't load ${STATION_SCENE}: nothing to measure.`, err);
        this.phase = "done";
      },
    );
  }

  private start(state: SystemState, f: BenchFlags): void {
    const camera = Camera.main;
    if (!camera) return;
    this.camera = camera;
    const roots = state.world.sceneNodes;
    this.station = findNode(roots, "Cluster Station");
    this.city = findNode(roots, "City");
    this.twins = { on: findNode(roots, "Clusters On"), off: findNode(roots, "Clusters Off") };
    const points = pathPoints(roots, "ClusterPath");
    const still = viewOf(findNode(roots, "ClusterStill")?.children[0]);
    const turn = viewOf(findNode(roots, "ClusterTurn")?.children[0]);
    if (!this.station || !points || !still || !turn || !this.twins.on || !this.twins.off) {
      console.warn(`${PREFIX} this scene has no cluster station (the night-city sample's station scene has: "Cluster Station", "ClusterPath", "ClusterStill", "ClusterTurn"). Nothing to measure.`);
      this.phase = "done";
      return;
    }
    this.points = points;
    this.still = still;
    this.turn = turn;
    if (f.tier !== null && f.tier !== Graphics.quality) Graphics.quality = f.tier;
    if (f.size) applySize(f.size);
    const mode = f.modes[0]!;
    if (applyMode(mode)) this.upscaling = mode === "native" ? "nativeAA" : mode;
    else console.warn(`${PREFIX} ${mode} isn't an upscaling mode: measuring nativeAA.`);
    for (let p = 0; p < f.pairs; p++) {
      const order: Side[] = f.clusters === "ab" ? (p % 2 === 0 ? ["on", "off"] : ["off", "on"]) : [f.clusters];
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
    // Only the district: the city's own cost would sit under both sides of the A/B.
    this.city?.setActive(false);
    this.station.setActive(true);
    this.beginRun(f);
  }

  private beginRun(f: BenchFlags): void {
    const { side } = this.plan[this.run]!;
    this.twins.on!.setActive(true);
    this.twins.off!.setActive(false);
    Graphics.clusters = side === "on";
    this.phase = "warmup";
    this.frame = 0;
    this.view = 0;
    this.measuredLast = false;
    this.current = {};
    this.samples = null;
    this.place("path", 0);
    this.status(`run ${this.run + 1} / ${this.plan.length} (clusters ${side}): warming up`, true);
  }

  private warmupFrame(f: BenchFlags): void {
    this.fixStep();
    this.place("path", 0);
    // The first run waits for the scene's first drawn frame (loading and pipeline compiles); later runs only for their own
    // switch-on (the twin's renderers appear), which the warm-up frames cover.
    if (this.run === 0 && this.frame === 0 && !this.sceneDrawn()) {
      if (++this.waited % 300 === 0) this.status(`waiting for the scene to draw (${this.waited} frames)`, true);
      if (this.waited < MAX_WAIT) return;
      console.warn(`${PREFIX} the scene hasn't drawn after ${MAX_WAIT} frames: warming up anyway.`);
    }
    if (++this.frame < f.warmup) return;
    this.phase = "measure";
    this.frame = 0;
    this.view = 0;
    this.samples = new ModeSamples(this.framesOf(VIEWS[0]!, f));
    this.measureFrame(f);
  }

  private sceneDrawn(): boolean {
    return this.loaded && Graphics.frameStats.triangles > HELD_FRAME_TRIANGLES;
  }

  private framesOf(view: View, f: BenchFlags): number {
    return view === "path" ? f.frames : view === "still" ? f.still : f.turn;
  }

  /** One frame of the measured part: read the last frame's stats if it was a sample, then place this one. */
  private measureFrame(f: BenchFlags): void {
    this.fixStep();
    if (this.measuredLast) this.samples!.add(Graphics.frameStats);
    const view = VIEWS[this.view]!;
    const settle = Math.max(f.settle, MIN_SETTLE);
    const n = this.framesOf(view, f);
    if (this.frame >= settle + n) return this.endView(f);
    const i = Math.max(0, this.frame - settle);
    this.place(view, i / Math.max(1, view === "path" ? n - 1 : n));
    this.measuredLast = this.frame >= settle;
    if (this.frame % 30 === 0) this.status(`run ${this.run + 1} / ${this.plan.length} (clusters ${this.plan[this.run]!.side}): ${view} ${this.frame} / ${settle + n}`, this.frame % 300 === 0);
    this.frame++;
  }

  private endView(f: BenchFlags): void {
    const view = VIEWS[this.view]!;
    this.current[view] = this.samples!.report();
    this.samples = null;
    this.frame = 0;
    this.measuredLast = false;
    if (++this.view < VIEWS.length) {
      this.samples = new ModeSamples(this.framesOf(VIEWS[this.view]!, f));
      return;
    }
    const { pair, side } = this.plan[this.run]!;
    this.pairs[pair]![side] = { path: this.current.path!, still: this.current.still!, turn: this.current.turn! };
    if (++this.run < this.plan.length) return this.beginRun(f);
    this.phase = "done";
    Time.timeScale = 1;
    Graphics.clusters = true;
    void this.finish(f);
  }

  private async finish(f: BenchFlags): Promise<void> {
    const adapter = this.adapter ?? (await readAdapter());
    const stats = Graphics.frameStats;
    const report: StationReport = {
      version: REPORT_VERSION,
      bench: "clusters",
      path: "ClusterPath",
      scene: this.camera?.node.scene?.name ?? null,
      frames: f.frames,
      stillFrames: f.still,
      turnFrames: f.turn,
      warmup: f.warmup,
      tier: Graphics.quality,
      upscaling: this.upscaling,
      dynamic: f.dynamic,
      size: f.size,
      backend: stats.backend,
      adapter,
      software: isSoftware(adapter, stats.backend),
      clusters: f.clusters,
      pairs: this.pairs as StationPair[],
    };
    const json = JSON.stringify(report);
    console.log(`${REPORT_PREFIX} ${json}`);
    if (this.overlay) {
      this.overlay.textContent = `nightcity-bench · cluster station done · ${report.backend}${report.software ? " (software)" : ""} · ${this.pairs.length} pair(s)\n\n${REPORT_PREFIX} ${json}`;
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

  // --- The camera -----------------------------------------------------------------------------------------------------

  /** Put the camera in `view` at `t` (0..1 of the path, or of the turn). */
  private place(view: View, t: number): void {
    const camera = this.camera;
    if (!camera) return;
    if (view === "path") {
      splinePose(this.points, t, LOOK_AHEAD, this.at, this.look, this.ahead);
      const dx = this.look.x - this.at.x, dy = this.look.y - this.at.y, dz = this.look.z - this.at.z;
      setView(camera, this.at, Math.atan2(dx, dz), -Math.atan2(dy, Math.hypot(dx, dz) || 1e-9));
    } else if (view === "still") {
      const v = this.still!;
      setView(camera, v.at, v.yaw, v.pitch);
    } else {
      const v = this.turn!;
      setView(camera, v.at, v.yaw + t * Math.PI * 2, v.pitch);
    }
  }

  /** Content advances by FIXED_DT next frame (the scale applies to the real step the next frame gets). */
  private fixStep(): void {
    const real = Time.unscaledDeltaTime;
    Time.timeScale = real > 1e-4 ? Math.min(100, FIXED_DT / real) : 1;
  }

  private status(text: string, log = false): void {
    if (this.overlay) this.overlay.textContent = `nightcity-bench · cluster station · ${text}`;
    if (log) console.log(`${PREFIX} ${text}`);
  }
}

/** A pose node's place and view, or null for no node. */
function viewOf(node: GameObject | undefined): FixedView | null {
  if (!node?.transform) return null;
  const forward = forwardOf(node);
  return { at: node.transform.worldPosition.clone(), yaw: Math.atan2(forward.x, forward.z), pitch: -Math.atan2(forward.y, Math.hypot(forward.x, forward.z) || 1e-9) };
}
