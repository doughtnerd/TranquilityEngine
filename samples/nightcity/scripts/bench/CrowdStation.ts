// The night-city bench's crowd station (ADR 0786 §4.10): with `?bench=path&station=crowds`, on the sample's city, it
// measures the walkers as a Crowd (the "Crowd Agents" node, crowdReport.ts) at the children of the scene's
// "BenchStations":
//
//   crowd1000, crowd2500, crowd5000   0780's pose 3 ("crowd"), still, at 1,000, 2,500 and 5,000 agents (`still=` frames)
//   allocations                       then 60 s at 5,000 agents: frames the crowd's pool was full and the hero pool's
//                                     refusals (§4.10's zero-allocation gate)
//   overhead                          the plaza from above, tiers 2–4 in view, at 1,000 agents
//   walk                              the street walk (1.5 m/s for 10 s), at 1,000 agents: promotions and demotions
//   ab                                the 250 walker entities, then the 250-agent crowd, at pose 3: the A/B gate
//
// A view's agents are the crowd's density over the tier's crowd density (`Graphics.tier.crowdDensity`), so every tier
// measures the same counts. Each view waits for its agents (the population the lanes ask for, at most MAX_SETTLE
// frames) and then `settle` frames before its samples; the first waits `warmup` frames more. Every view is by frame
// index (the world's clock advances a fixed step a frame), so every run sees the same frames at any frame rate. The
// report is one console line, `[nightcity-bench] {json}`, a `CrowdStationReport` (crowdReport.ts), which
// tools/nightcity-bench/compare.mjs gates (`compareCrowdStation`). The city is left with its walkers.
//
// Public `myco` API and the browser's own only; like PartitionStation.ts it is a system that runs after every script's
// lateUpdate and needs no node in the scene.
import { Camera, Graphics, PresentationSystemGroup, SceneManager, Time, Vector3, system, updateAfter, updateInGroup, type GameObject, type ISystem, type SystemState } from "myco";
import { FIXED_DT, applyMode, applySize, findNode, forwardOf, makeOverlay, setView } from "./benchCamera";
import { readBenchFlags, type BenchFlags } from "./benchFlags";
import { ModeSamples, REPORT_PREFIX, REPORT_VERSION, isSoftware, readAdapter, type AdapterReport } from "./benchReport";
import { CrowdSamples, findCrowdSwitch, setCrowdMode, type CrowdAllocations, type CrowdMode, type CrowdStationReport, type CrowdSwitch, type CrowdViewReport } from "./crowdReport";

const PREFIX = "[nightcity-bench]";
/** The scene node whose children are the station's views (samples/nightcity/tools/generate.mjs writes them). */
const STATIONS_NODE = "BenchStations";
/** The street walk's speed (m/s) and length (s): generate.mjs puts the walk's poses this far apart. */
const WALK_SPEED = 1.5, WALK_SECONDS = 10;
/** §4.10's allocation run, seconds of the fixed step. */
const ALLOCATION_SECONDS = 60;
/** A held first frame draws the UI at most; a frame of the city draws far more. */
const HELD_FRAME_TRIANGLES = 64;
/** Frames to wait for the scene to draw, and for a view's agents to spawn, before going on anyway. */
const MAX_WAIT = 6000, MAX_SETTLE = 1800;
/** The fewest frames a view holds before its samples. */
const MIN_SETTLE = 8;

type Phase = "start" | "found" | "ready" | "settle" | "measure" | "done";
type Motion = "still" | "walk" | "run";

/** A fixed pose: where the camera is and which way it looks (radians). */
interface Pose {
  readonly at: Vector3;
  readonly yaw: number;
  readonly pitch: number;
}

/** One view: its name in the report, what the city shows, the agents asked for, the station pose and the camera's motion. */
interface View {
  readonly name: string;
  readonly mode: CrowdMode;
  readonly agents: number;
  readonly pose: "crowd" | "overhead" | "walk";
  readonly motion: Motion;
}

/** The views, in order: the counts, the allocation run while 5,000 are warm, the overview, the walk, then the A/B. */
const VIEWS: readonly View[] = [
  { name: "crowd1000", mode: "crowd", agents: 1000, pose: "crowd", motion: "still" },
  { name: "crowd2500", mode: "crowd", agents: 2500, pose: "crowd", motion: "still" },
  { name: "crowd5000", mode: "crowd", agents: 5000, pose: "crowd", motion: "still" },
  { name: "allocations", mode: "crowd", agents: 5000, pose: "crowd", motion: "run" },
  { name: "overhead", mode: "crowd", agents: 1000, pose: "overhead", motion: "still" },
  { name: "walk", mode: "crowd", agents: 1000, pose: "walk", motion: "walk" },
  { name: "walkers", mode: "walkers", agents: 250, pose: "crowd", motion: "still" },
  { name: "crowd250", mode: "crowd", agents: 250, pose: "crowd", motion: "still" },
];

const flags: BenchFlags | null = typeof location === "undefined" ? null : readBenchFlags(location.search);
let claimed = false;

@system("nightcity.CrowdStation")
@updateInGroup(PresentationSystemGroup)
@updateAfter("engine.LateUpdateScripts")
export class CrowdStationSystem implements ISystem {
  private active = false;
  private phase: Phase = "start";
  private camera: Camera | null = null;
  private poses: Record<View["pose"], Pose | null> = { crowd: null, overhead: null, walk: null };
  private walkTo: Pose | null = null;
  private crowds: CrowdSwitch = { walkers: null, crowd: null };
  private tierDensity = 1;
  private viewIndex = 0;
  private frame = 0;
  private frames = 0;
  private waiting = 0;
  private measuredLast = false;
  private crowdRan = false;
  private samples: ModeSamples | null = null;
  private crowdSamples: CrowdSamples | null = null;
  private poolMisses = 0;
  private readonly views: Record<string, CrowdViewReport> = {};
  private allocations: CrowdAllocations | null = null;
  private readonly at = new Vector3();
  private adapter: AdapterReport | null = null;
  private upscaling = "nativeAA";
  private overlay: HTMLElement | null = null;
  private loaded = false;
  private waited = 0;

  onCreate(): void {
    this.active = flags?.station === "crowds" && !claimed;
  }

  onUpdate(state: SystemState): void {
    if (!this.active || !flags) return;
    switch (this.phase) {
      case "start":
        return this.claim();
      case "found":
        return this.start(state, flags);
      case "ready":
        return this.readyFrame(flags);
      case "settle":
        return this.settleFrame(flags);
      case "measure":
        return this.measureFrame(flags);
      case "done":
        return;
    }
  }

  onDestroy(): void {
    if (this.active) Time.timeScale = 1;
  }

  // --- Phases ---------------------------------------------------------------------------------------------------------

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
    const stations = findNode(state.world.sceneNodes, STATIONS_NODE);
    const pose = (name: string, k: number) => poseOf(stations?.children.find((c) => c.name === name)?.children[k]);
    this.poses = { crowd: pose("crowd", 0), overhead: pose("overhead", 0), walk: pose("walk", 0) };
    this.walkTo = pose("walk", 1);
    this.crowds = findCrowdSwitch(state.world.sceneNodes);
    const missing = [!this.poses.crowd ? "crowd" : "", !this.poses.overhead ? "overhead" : "", !this.poses.walk || !this.walkTo ? "walk" : "", !this.crowds.crowd ? "Crowd Agents" : "", !this.crowds.walkers ? "Crowd" : ""].filter(Boolean);
    if (missing.length) {
      console.warn(`${PREFIX} this scene lacks the crowd station's ${missing.join(", ")} (the night city has them: samples/nightcity/tools/generate.mjs). Nothing to measure.`);
      this.phase = "done";
      return;
    }
    if (f.tier !== null && f.tier !== Graphics.quality) Graphics.quality = f.tier;
    this.tierDensity = Graphics.tier.crowdDensity;
    if (f.size) applySize(f.size);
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
    this.placePose(this.poses.crowd!);
    this.phase = "ready";
    this.status("waiting for the city to draw", true);
  }

  /** Hold pose 3 until the scene draws. */
  private readyFrame(f: BenchFlags): void {
    this.fixStep();
    this.placePose(this.poses.crowd!);
    const drawn = this.loaded && Graphics.frameStats.triangles > HELD_FRAME_TRIANGLES;
    if (!drawn && ++this.waited < MAX_WAIT) {
      if (this.waited % 300 === 0) this.status(`waiting for the scene to draw (${this.waited} frames)`, true);
      return;
    }
    if (!drawn) console.warn(`${PREFIX} the scene hasn't drawn after ${MAX_WAIT} frames: going on anyway.`);
    this.beginView(f);
  }

  /** Show the view's crowd at its count, at its first pose, and wait for its agents. */
  private beginView(f: BenchFlags): void {
    const view = VIEWS[this.viewIndex]!;
    setCrowdMode(this.crowds, view.mode, view.agents, this.tierDensity);
    this.placePose(this.poses[view.pose]!);
    this.phase = "settle";
    this.frame = 0;
    this.waiting = 0;
    this.measuredLast = false;
    this.frames = view.motion === "run" ? Math.round(ALLOCATION_SECONDS / FIXED_DT) : view.motion === "walk" ? Math.round(WALK_SECONDS / FIXED_DT) : f.still;
    this.status(`${view.name}: ${view.mode === "walkers" ? "250 walkers" : `${view.agents} agents`}, settling`, true);
  }

  /** Wait for the crowd's agents (or none, for the walkers), then hold `settle` frames (and `warmup` more first). */
  private settleFrame(f: BenchFlags): void {
    this.fixStep();
    const view = VIEWS[this.viewIndex]!;
    this.placePose(this.poses[view.pose]!);
    if (this.frame === 0 && view.mode === "crowd" && !this.populated()) {
      if (++this.waiting < MAX_SETTLE) return;
      console.warn(`${PREFIX} ${view.name}: the crowd ${this.crowds.crowd!.running ? `has ${this.crowds.crowd!.stats?.agents ?? 0} of ${view.agents} agents` : "hasn't started (its set or lanes didn't load)"} after ${MAX_SETTLE} frames: measuring anyway.`);
    }
    const settle = Math.max(f.settle, MIN_SETTLE) + (this.viewIndex === 0 ? f.warmup : 0);
    if (++this.frame < settle) return;
    this.phase = "measure";
    this.frame = 0;
    this.samples = new ModeSamples(this.frames);
    this.crowdSamples = new CrowdSamples(this.frames);
    const stats = view.mode === "crowd" ? this.crowds.crowd!.stats : null;
    this.crowdSamples.begin(stats);
    this.poolMisses = 0;
  }

  private measureFrame(f: BenchFlags): void {
    this.fixStep();
    const view = VIEWS[this.viewIndex]!;
    if (this.measuredLast) this.sample(view);
    if (this.frame >= this.frames) return this.endView(f, view);
    if (view.motion === "walk") {
      const a = this.poses.walk!.at, b = this.walkTo!.at, t = this.frames > 1 ? this.frame / (this.frames - 1) : 0;
      this.at.set(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.z + (b.z - a.z) * t);
      setView(this.camera!, this.at, this.poses.walk!.yaw, this.poses.walk!.pitch);
    } else this.placePose(this.poses[view.pose]!);
    this.measuredLast = true;
    if (this.frame % 60 === 0) this.status(`${view.name}: ${this.frame} / ${this.frames}`, this.frame % 1800 === 0);
    this.frame++;
  }

  /** Add the last frame's stats to the view's samples. */
  private sample(view: View): void {
    const stats = view.mode === "crowd" ? this.crowds.crowd!.stats : null;
    if (stats) this.crowdRan = true;
    this.crowdSamples!.add(stats);
    if (view.motion === "run") {
      if (stats && stats.target >= this.crowds.crowd!.capacity) this.poolMisses++;
      return;
    }
    this.samples!.add(Graphics.frameStats);
  }

  private endView(f: BenchFlags, view: View): void {
    const counts = this.crowdSamples!.report();
    if (view.motion === "run") this.allocations = { seconds: ALLOCATION_SECONDS, poolMisses: this.poolMisses, heroRefusals: counts?.refusals ?? 0, agents: counts?.agents ?? 0 };
    else this.views[view.name] = { ...this.samples!.report(), mode: view.mode, asked: view.agents, crowd: counts };
    this.samples = null;
    this.crowdSamples = null;
    if (++this.viewIndex < VIEWS.length) return this.beginView(f);
    // The city as it always was: its walkers.
    setCrowdMode(this.crowds, "walkers", 0, this.tierDensity);
    this.phase = "done";
    Time.timeScale = 1;
    void this.finish(f);
  }

  /** The crowd is running and holds the population its lanes ask for. */
  private populated(): boolean {
    const s = this.crowds.crowd!.stats;
    return !!s && s.target > 0 && s.agents >= s.target;
  }

  private async finish(f: BenchFlags): Promise<void> {
    const adapter = this.adapter ?? (await readAdapter());
    const stats = Graphics.frameStats;
    const { walkers = null, crowd250 = null, ...views } = this.views;
    const report: CrowdStationReport = {
      version: REPORT_VERSION,
      bench: "crowds",
      path: "BenchStations",
      scene: this.camera?.node.scene?.name ?? null,
      crowdRan: this.crowdRan,
      world: null,
      speed: WALK_SPEED,
      views,
      ab: { crowd: crowd250, walkers },
      allocations: this.allocations,
      warmup: f.warmup,
      settle: Math.max(f.settle, MIN_SETTLE),
      tier: Graphics.quality,
      tierDensity: this.tierDensity,
      upscaling: this.upscaling,
      dynamic: f.dynamic,
      size: f.size,
      backend: stats.backend,
      adapter,
      software: isSoftware(adapter, stats.backend),
    };
    if (!report.crowdRan) console.warn(`${PREFIX} the crowd never ran (its set or lanes didn't load): only the walkers' numbers mean anything.`);
    const json = JSON.stringify(report);
    console.log(`${REPORT_PREFIX} ${json}`);
    if (this.overlay) {
      this.overlay.textContent = `nightcity-bench · crowd station done · ${report.backend}${report.software ? " (software)" : ""}\n\n${REPORT_PREFIX} ${json}`;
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

  // --- Helpers --------------------------------------------------------------------------------------------------------

  private placePose(p: Pose): void {
    if (this.camera) setView(this.camera, p.at, p.yaw, p.pitch);
  }

  /** Content advances by FIXED_DT next frame (the scale applies to the real step the next frame gets). */
  private fixStep(): void {
    const real = Time.unscaledDeltaTime;
    Time.timeScale = real > 1e-4 ? Math.min(100, FIXED_DT / real) : 1;
  }

  private status(text: string, log = false): void {
    if (this.overlay) this.overlay.textContent = `nightcity-bench · crowd station · ${text}`;
    if (log) console.log(`${PREFIX} ${text}`);
  }
}

/** A pose node's place and view, or null for no node. */
function poseOf(node: GameObject | undefined): Pose | null {
  if (!node?.transform) return null;
  const forward = forwardOf(node);
  return { at: node.transform.worldPosition.clone(), yaw: Math.atan2(forward.x, forward.z), pitch: -Math.atan2(forward.y, Math.hypot(forward.x, forward.z) || 1e-9) };
}
