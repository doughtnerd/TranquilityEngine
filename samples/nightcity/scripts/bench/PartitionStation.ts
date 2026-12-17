// The night-city bench's partition station (ADR 0786 §1.10): with `?bench=path&station=partition`, on the bench world
// (`node samples/nightcity/tools/generate.mjs --world 6`, partitioned by `npm run partition`; run.mjs --station partition
// does both), it measures the world's streaming at four stations, the children of the scene's "BenchStations":
//
//   drive     the camera at 30 m/s up the boulevard and back (`laps=`, default 2; a lap is one way): frame time p50, p95,
//             p99 and max, streaming ms a frame, cells pending, frames over the streaming budget, spikes (frames over
//             2 × the median that the service counted over budget) and the pool's misses, per lap
//   teleport  `WorldPartition.prepare` at the far corner from the drive's start, without hold and then with it: the time
//             and frames until it resolves, and the counts then
//   rooftop   still at 150 m over the middle of the world (`still=` frames): draws, triangles, HLOD proxies drawn
//   corner    still at the far corner (§3.6's precision captures are capture.mjs's, not this station's)
//
// Every view is by frame index (the camera and the world's clock advance a fixed step a frame), so every run sees the
// same frames at any frame rate; streaming runs on the wall clock, as in a game. Still views wait for their cells
// (nothing loading or pending, at most MAX_SETTLE frames) and then `settle` frames before their samples. The report is
// one console line, `[nightcity-bench] {json}`, a `PartitionStationReport` (partitionReport.ts), which
// tools/nightcity-bench/compare.mjs gates (`comparePartitionStation`).
//
// Public `myco` API and the browser's own only; like FeatureStation.ts it is a system that runs after every script's
// lateUpdate and needs no node in the scene.
import { Camera, Graphics, PresentationSystemGroup, SceneManager, Time, Vector3, WorldPartition, system, updateAfter, updateInGroup, type GameObject, type ISystem, type SystemState } from "myco";
import { FIXED_DT, applyMode, applySize, findNode, forwardOf, makeOverlay, setView } from "./benchCamera";
import { readBenchFlags, type BenchFlags } from "./benchFlags";
import { ModeSamples, REPORT_PREFIX, REPORT_VERSION, isSoftware, readAdapter, type AdapterReport } from "./benchReport";
import { StreamSamples, type PartitionCounts, type PartitionStationReport, type PartitionViewReport, type TeleportReport } from "./partitionReport";

const PREFIX = "[nightcity-bench]";
/** The scene node whose children are the station's views (samples/nightcity/tools/world.mjs writes them). */
const STATIONS_NODE = "BenchStations";
/** §1.10: the drive's speed, m/s. */
const SPEED = 30;
/** A held first frame draws the UI at most; a frame of the city draws far more. */
const HELD_FRAME_TRIANGLES = 64;
/** Frames to wait for the scene to draw, and for a still view's cells to come in, before going on anyway. */
const MAX_WAIT = 6000, MAX_SETTLE = 1800;
/** The fewest frames a still view holds before its samples. */
const MIN_SETTLE = 8;

type Phase = "start" | "found" | "ready" | "warmup" | "drive" | "teleport" | "still" | "done";

/** A fixed pose: where the camera is and which way it looks (radians). */
interface Pose {
  readonly at: Vector3;
  readonly yaw: number;
  readonly pitch: number;
}

const flags: BenchFlags | null = typeof location === "undefined" ? null : readBenchFlags(location.search);
let claimed = false;

@system("nightcity.PartitionStation")
@updateInGroup(PresentationSystemGroup)
@updateAfter("engine.LateUpdateScripts")
export class PartitionStationSystem implements ISystem {
  private active = false;
  private phase: Phase = "start";
  private camera: Camera | null = null;
  private driveFrom: Pose | null = null;
  private driveTo: Pose | null = null;
  private corner: Pose | null = null;
  private rooftop: Pose | null = null;
  private lapFrames = 0;
  private lap = 0;
  private frame = 0;
  private measuredLast = false;
  private samples: ModeSamples | null = null;
  private stream: StreamSamples | null = null;
  private overBudgetBefore = 0;
  /** Frames over budget already attributed in this view (so each rise of the counter marks one frame). */
  private overSeen = 0;
  private poolMissesBefore = 0;
  private readonly laps: PartitionViewReport[] = [];
  /** The teleport in progress: "free" (without hold), "back" (returning to the drive's start), "hold", or null. */
  private teleportStep: "free" | "back" | "hold" | null = null;
  private teleportStart = 0;
  private teleportFrames = 0;
  private teleportDone = false;
  private teleports: { free: TeleportReport | null; hold: TeleportReport | null } = { free: null, hold: null };
  /** The still views left to run, and the frames the current one has waited for its cells. */
  private stills: ("rooftop" | "corner")[] = ["rooftop", "corner"];
  private waiting = 0;
  private stillViews: { rooftop: PartitionViewReport | null; corner: PartitionViewReport | null } = { rooftop: null, corner: null };
  private readonly at = new Vector3();
  private adapter: AdapterReport | null = null;
  private upscaling = "nativeAA";
  private overlay: HTMLElement | null = null;
  private loaded = false;
  private prepared = false;
  private waited = 0;

  onCreate(): void {
    this.active = flags?.station === "partition" && !claimed;
  }

  onUpdate(state: SystemState): void {
    if (!this.active || !flags) return;
    switch (this.phase) {
      case "start":
        return this.claim();
      case "found":
        return this.start(state, flags);
      case "ready":
        return this.readyFrame();
      case "warmup":
        return this.warmupFrame(flags);
      case "drive":
        return this.driveFrame(flags);
      case "teleport":
        return this.teleportFrame(flags);
      case "still":
        return this.stillFrame(flags);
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
    this.driveFrom = pose("drive", 0);
    this.driveTo = pose("drive", 1);
    this.corner = pose("corner", 0);
    this.rooftop = pose("rooftop", 0);
    const missing = [!this.driveFrom || !this.driveTo ? "drive" : "", !this.corner ? "corner" : "", !this.rooftop ? "rooftop" : ""].filter(Boolean);
    if (missing.length) {
      console.warn(`${PREFIX} this scene lacks the partition station's ${missing.join(", ")} (the bench world has them, under "${STATIONS_NODE}": generate.mjs --world 6). Nothing to measure.`);
      this.phase = "done";
      return;
    }
    if (!WorldPartition.enabled) console.warn(`${PREFIX} the World doesn't stream this scene (no partition build in the project: npm run partition): measuring it whole, and the report says so.`);
    if (f.tier !== null && f.tier !== Graphics.quality) Graphics.quality = f.tier;
    if (f.size) applySize(f.size);
    const mode = f.modes[0]!;
    if (applyMode(mode)) this.upscaling = mode === "native" ? "nativeAA" : mode;
    else console.warn(`${PREFIX} ${mode} isn't an upscaling mode: measuring nativeAA.`);
    this.lapFrames = Math.max(2, Math.round(Vector3.distance(this.driveFrom!.at, this.driveTo!.at) / SPEED / FIXED_DT));
    void readAdapter().then((a) => (this.adapter = a));
    SceneManager.whenReady().then(
      () => (this.loaded = true),
      (err: unknown) => {
        console.warn(`${PREFIX} the scene's load failed; benchmarking what drew:`, err);
        this.loaded = true;
      },
    );
    this.overlay = makeOverlay();
    this.placePose(this.driveFrom!);
    WorldPartition.prepare(this.driveFrom!.at).then(
      () => (this.prepared = true),
      () => (this.prepared = true),
    );
    this.phase = "ready";
    this.status("waiting for the drive's start", true);
  }

  /** Hold the drive's start until the scene draws and its cells are in. */
  private readyFrame(): void {
    this.fixStep();
    this.placePose(this.driveFrom!);
    const drawn = this.loaded && this.prepared && Graphics.frameStats.triangles > HELD_FRAME_TRIANGLES;
    if (!drawn && ++this.waited < MAX_WAIT) {
      if (this.waited % 300 === 0) this.status(`waiting for the scene to draw (${this.waited} frames)`, true);
      return;
    }
    if (!drawn) console.warn(`${PREFIX} the scene hasn't drawn after ${MAX_WAIT} frames: warming up anyway.`);
    this.phase = "warmup";
    this.frame = 0;
  }

  private warmupFrame(f: BenchFlags): void {
    this.fixStep();
    this.placePose(this.driveFrom!);
    if (++this.frame < f.warmup) return;
    this.beginLap();
  }

  private beginLap(): void {
    this.phase = "drive";
    this.frame = 0;
    this.measuredLast = false;
    this.samples = new ModeSamples(this.lapFrames);
    this.stream = new StreamSamples(this.lapFrames);
    this.overBudgetBefore = WorldPartition.stats.framesOverBudget;
    this.poolMissesBefore = WorldPartition.stats.poolMisses;
    this.status(`drive lap ${this.lap + 1} / ${flags!.laps}`, true);
  }

  private driveFrame(f: BenchFlags): void {
    this.fixStep();
    if (this.measuredLast) this.sample();
    if (this.frame >= this.lapFrames) {
      this.laps.push(this.viewReport());
      if (++this.lap < f.laps) return this.beginLap();
      return this.beginTeleport("free");
    }
    // Odd laps drive back, facing the other way: one continuous drive, no jump between laps.
    const back = this.lap % 2 === 1;
    const t = this.frame / (this.lapFrames - 1);
    const a = this.driveFrom!.at, b = this.driveTo!.at, s = back ? 1 - t : t;
    this.at.set(a.x + (b.x - a.x) * s, a.y + (b.y - a.y) * s, a.z + (b.z - a.z) * s);
    setView(this.camera!, this.at, this.driveFrom!.yaw + (back ? Math.PI : 0), this.driveFrom!.pitch);
    this.measuredLast = true;
    if (this.frame % 60 === 0) this.status(`drive lap ${this.lap + 1} / ${f.laps}: ${this.frame} / ${this.lapFrames}`, this.frame % 1800 === 0);
    this.frame++;
  }

  /** Teleport to the far corner (`free`: without hold; `hold`: with it), or back to the drive's start between the two. */
  private beginTeleport(step: "free" | "back" | "hold"): void {
    this.phase = "teleport";
    this.teleportStep = step;
    this.teleportDone = false;
    this.teleportFrames = 0;
    const pose = step === "back" ? this.driveFrom! : this.corner!;
    this.placePose(pose);
    this.teleportStart = performance.now();
    WorldPartition.prepare(pose.at, { hold: step === "hold" }).then(
      () => (this.teleportDone = true),
      (err: unknown) => {
        console.warn(`${PREFIX} WorldPartition.prepare failed:`, err);
        this.teleportDone = true;
      },
    );
    this.status(step === "back" ? "back to the drive's start" : `teleport to the far corner ${step === "hold" ? "with" : "without"} hold`, true);
  }

  private teleportFrame(f: BenchFlags): void {
    this.fixStep();
    const step = this.teleportStep!;
    this.placePose(step === "back" ? this.driveFrom! : this.corner!);
    if (!this.teleportDone) {
      this.teleportFrames++;
      return;
    }
    if (step === "back") {
      if (!this.settled()) return;
      return this.beginTeleport("hold");
    }
    this.teleports[step] = { ms: Math.round((performance.now() - this.teleportStart) * 10) / 10, frames: this.teleportFrames, counts: counts() };
    if (step === "free") return this.beginTeleport("back");
    this.beginStill(f);
  }

  private beginStill(f: BenchFlags): void {
    this.phase = "still";
    this.frame = 0;
    this.waiting = 0;
    this.measuredLast = false;
    this.samples = new ModeSamples(f.still);
    this.stream = new StreamSamples(f.still);
    this.overBudgetBefore = WorldPartition.stats.framesOverBudget;
    this.poolMissesBefore = WorldPartition.stats.poolMisses;
    this.status(`${this.stills[0]}: settling`, true);
  }

  private stillFrame(f: BenchFlags): void {
    this.fixStep();
    const name = this.stills[0]!;
    this.placePose(name === "rooftop" ? this.rooftop! : this.corner!);
    if (this.measuredLast) this.sample();
    const settle = Math.max(f.settle, MIN_SETTLE);
    if (this.frame === 0 && !this.settled() && ++this.waiting < MAX_SETTLE) return;
    if (this.frame >= settle + f.still) {
      this.stillViews[name] = this.viewReport();
      this.stills.shift();
      if (this.stills.length) return this.beginStill(f);
      this.phase = "done";
      Time.timeScale = 1;
      void this.finish(f);
      return;
    }
    if (this.frame === settle) {
      // The samples start here: the counters' rises are the sampled frames'.
      this.overBudgetBefore = WorldPartition.stats.framesOverBudget;
      this.poolMissesBefore = WorldPartition.stats.poolMisses;
    }
    this.measuredLast = this.frame >= settle;
    this.frame++;
  }

  /** Add the last frame's stats to the view's samples. */
  private sample(): void {
    const s = WorldPartition.stats;
    const over = s.framesOverBudget > this.overBudgetBefore + this.overSeen;
    this.samples!.add(Graphics.frameStats);
    this.stream!.add(Graphics.frameStats.frameMs, s.frameMs, s.cellsPending, over);
    if (over) this.overSeen++;
  }

  private viewReport(): PartitionViewReport {
    const report: PartitionViewReport = { frames: this.samples!.report(), ...this.stream!.report(), poolMisses: WorldPartition.stats.poolMisses - this.poolMissesBefore, counts: counts() };
    this.samples = null;
    this.stream = null;
    this.overSeen = 0;
    return report;
  }

  /** Nothing loading and nothing pending. */
  private settled(): boolean {
    const s = WorldPartition.stats;
    return s.loading === 0 && s.cellsPending === 0;
  }

  private async finish(f: BenchFlags): Promise<void> {
    const adapter = this.adapter ?? (await readAdapter());
    const stats = Graphics.frameStats;
    const report: PartitionStationReport = {
      version: REPORT_VERSION,
      bench: "partition",
      path: "BenchStations",
      scene: this.camera?.node.scene?.name ?? null,
      streams: WorldPartition.enabled,
      world: Math.round(Vector3.distance(this.driveFrom!.at, this.driveTo!.at)),
      speed: SPEED,
      laps: this.laps,
      teleport: this.teleports,
      rooftop: this.stillViews.rooftop,
      corner: this.stillViews.corner,
      warmup: f.warmup,
      settle: Math.max(f.settle, MIN_SETTLE),
      tier: Graphics.quality,
      upscaling: this.upscaling,
      dynamic: f.dynamic,
      size: f.size,
      backend: stats.backend,
      adapter,
      software: isSoftware(adapter, stats.backend),
    };
    const json = JSON.stringify(report);
    console.log(`${REPORT_PREFIX} ${json}`);
    if (this.overlay) {
      this.overlay.textContent = `nightcity-bench · partition station done · ${report.backend}${report.software ? " (software)" : ""}\n\n${REPORT_PREFIX} ${json}`;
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
    if (this.overlay) this.overlay.textContent = `nightcity-bench · partition station · ${text}`;
    if (log) console.log(`${PREFIX} ${text}`);
  }
}

/** The world's content now. */
function counts(): PartitionCounts {
  const s = WorldPartition.stats, f = Graphics.frameStats;
  return { active: s.active, loaded: s.loaded, loading: s.loading, hlodDrawn: s.hlodDrawn, assetsInUse: s.assetsInUse, drawCalls: f.drawCalls, triangles: f.triangles };
}

/** A pose node's place and view, or null for no node. */
function poseOf(node: GameObject | undefined): Pose | null {
  if (!node?.transform) return null;
  const forward = forwardOf(node);
  return { at: node.transform.worldPosition.clone(), yaw: Math.atan2(forward.x, forward.z), pitch: -Math.atan2(forward.y, Math.hypot(forward.x, forward.z) || 1e-9) };
}
