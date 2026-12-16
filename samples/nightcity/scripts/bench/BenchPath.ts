// The night-city benchmark's driver (ADR 0780 §3.2, §3.3): with `?bench=path` or `?bench=poses` in the page's URL it
// drives the main camera along a fixed path by frame index, not time, so every run sees the same frames at any frame
// rate; collects `Graphics.frameStats` for each mode after a warm-up; and logs the report as one console line,
// `[nightcity-bench] {json}` (benchReport.ts). Without `bench=` it does nothing.
//
// The path: the scene's node named `BenchPath`, whose children (in order) are the Catmull-Rom path's control points;
// the camera looks a little ahead along the path. A scene without one (the tech demo, which tools/nightcity-bench/run.mjs
// --sample techdemo benches with these scripts) gets a fixed orbit: a circle of ORBIT_RADIUS around the point that far in
// front of the main camera's starting place, at its starting height, looking at the centre.
//
// It is a system, not a component: it needs no node in the scene (so the scenes stay as authored, and a sample that
// doesn't know about the bench can be benched), and it runs after every script's lateUpdate, so it has the last word on
// the camera. Animated content advances by a fixed step while benchmarking: the time scale is set each frame so that a
// frame's deltaTime is 1/60 s whatever the real frame time was (the step a frame is given is the real one times the scale
// set the frame before, so with a steady frame rate it is exact).
//
// Everything here is the public `myco` API and the browser's own; nothing reads engine internals.
import { Camera, Graphics, PresentationSystemGroup, SceneManager, Time, Vector3, system, updateAfter, updateInGroup, type GameObject, type ISystem, type SystemState } from "myco";
import { POSE_COUNT, readBenchFlags, type BenchFlags } from "./benchFlags";
import { ModeSamples, REPORT_PREFIX, REPORT_VERSION, isSoftware, readAdapter, type AdapterReport, type BenchReport, type ModeReport } from "./benchReport";

/** The scene node whose children are the path's control points. */
const PATH_NODE = "BenchPath";
/** The fallback orbit's radius (m): bench=path goes once around it; bench=poses stops at 8 points of it. */
const ORBIT_RADIUS = 30;
/** How far ahead along the path the camera looks, as a fraction of the path. */
const LOOK_AHEAD = 0.01;
/** The fixed step animated content advances by while benchmarking (s). */
const FIXED_DT = 1 / 60;
/** A held first frame draws the UI at most (a few quads); a frame of the scene draws far more triangles. */
const HELD_FRAME_TRIANGLES = 64;
/** Frames to wait for the scene to draw before warming up anyway (software rendering compiles pipelines for minutes). */
const MAX_WAIT = 6000;

const flags: BenchFlags | null = typeof location === "undefined" ? null : readBenchFlags(location.search);
/** The one World the bench runs in (the first one with a main camera), claimed on its first frame. */
let claimed = false;

type Phase = "start" | "warmup" | "measure" | "done";

/** A point on the path: written in place. */
interface Pose {
  readonly at: Vector3;
  readonly look: Vector3;
}

@system("nightcity.Bench")
@updateInGroup(PresentationSystemGroup)
@updateAfter("engine.LateUpdateScripts")
export class BenchPathSystem implements ISystem {
  private active = false;
  private phase: Phase = "start";
  private camera: Camera | null = null;
  /** The path's control points (BenchPath's children), or null for the orbit. */
  private points: Vector3[] | null = null;
  private orbitCentre = new Vector3();
  private orbitHeight = 0;
  private orbitStartAngle = 0;
  private readonly pose: Pose = { at: new Vector3(), look: new Vector3() };
  private readonly ahead = new Vector3();
  private modes: string[] = [];
  private skipped: string[] = [];
  private mode = 0;
  /** Frames into the current phase. */
  private frame = 0;
  /** Whether the frame drawn after the previous update was a measured one (its stats are read this update). */
  private measuredLast = false;
  private samples: ModeSamples | null = null;
  private readonly results: Record<string, ModeReport> = {};
  private adapter: AdapterReport | null = null;
  private overlay: HTMLElement | null = null;
  /** Whether the scene's load reached readiness (SceneManager.whenReady), and frames waited for the scene to draw. */
  private loaded = false;
  private waited = 0;

  onCreate(): void {
    this.active = flags !== null && !claimed;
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
      case "done":
        return;
    }
  }

  onDestroy(): void {
    if (this.active && this.phase !== "done") Time.timeScale = 1;
  }

  // --- Phases ---------------------------------------------------------------------------------------------------------

  private start(state: SystemState, f: BenchFlags): void {
    if (claimed) {
      this.active = false; // another World has the bench
      return;
    }
    // The first World with a main camera (a server World has none) takes the bench; until then, try again next frame.
    const camera = Camera.main;
    if (!camera) return;
    claimed = true;
    this.camera = camera;
    if (f.tier !== null && f.tier !== Graphics.quality) Graphics.quality = f.tier;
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
    for (const m of f.modes) (applyMode(m) ? this.modes : this.skipped).push(m);
    if (this.skipped.length) console.warn(`[nightcity-bench] skipping modes that aren't upscaling modes (${UPSCALE_MODES.join(", ")}, or native): ${this.skipped.join(", ")}.`);
    if (!this.modes.length) {
      console.warn("[nightcity-bench] no mode to measure: measuring native.");
      this.modes.push("native");
    }
    void readAdapter().then((a) => (this.adapter = a));
    SceneManager.whenReady().then(
      () => (this.loaded = true),
      (err: unknown) => {
        console.warn("[nightcity-bench] the scene's load failed; benchmarking what drew:", err);
        this.loaded = true;
      },
    );
    this.overlay = makeOverlay();
    this.beginMode(f);
  }

  private beginMode(f: BenchFlags): void {
    applyMode(this.modes[this.mode]!);
    this.phase = "warmup";
    this.frame = 0;
    this.measuredLast = false;
    this.samples = new ModeSamples(f.bench === "path" ? f.frames : POSE_COUNT * f.samples);
    this.place(0);
    this.status(`${this.modes[this.mode]}: warming up`, true);
  }

  private warmupFrame(f: BenchFlags): void {
    this.fixStep();
    this.place(0);
    // The warm-up counts from the first frame that drew the scene: a World's first frames are held (the clear colour,
    // and the UI) while its content loads and its pipelines compile, which takes minutes with software rendering.
    if (this.frame === 0 && !this.sceneDrawn()) {
      if (++this.waited % 300 === 0) this.status(`${this.modes[this.mode]}: waiting for the scene to draw (${this.waited} frames)`, true);
      if (this.waited < MAX_WAIT) return;
      console.warn(`[nightcity-bench] the scene hasn't drawn after ${MAX_WAIT} frames: warming up anyway.`);
    }
    if (++this.frame < f.warmup) return;
    this.phase = "measure";
    this.frame = 0;
    this.measureFrame(f);
  }

  /** Whether the scene's load is ready (SceneManager.whenReady) and the last frame drew more than a held frame's UI. */
  private sceneDrawn(): boolean {
    return this.loaded && Graphics.frameStats.triangles > HELD_FRAME_TRIANGLES;
  }

  /** One frame of the measured part: read the last frame's stats if it was measured, then place this one. */
  private measureFrame(f: BenchFlags): void {
    this.fixStep();
    if (this.measuredLast) this.samples!.add(Graphics.frameStats);
    const total = f.bench === "path" ? f.frames : POSE_COUNT * (f.settle + f.samples);
    if (this.frame >= total) return this.endMode(f);
    if (f.bench === "path") {
      this.place(this.frame / (f.frames - 1));
      this.measuredLast = true;
    } else {
      const per = f.settle + f.samples;
      const pose = Math.floor(this.frame / per);
      this.place(pose / POSE_COUNT);
      this.measuredLast = this.frame % per >= f.settle;
    }
    if (this.frame % 30 === 0) this.status(`${this.modes[this.mode]}: frame ${this.frame} / ${total}`, this.frame % 300 === 0);
    this.frame++;
  }

  private endMode(f: BenchFlags): void {
    this.results[this.modes[this.mode]!] = this.samples!.report();
    this.samples = null;
    if (++this.mode < this.modes.length) return this.beginMode(f);
    this.phase = "done";
    Time.timeScale = 1;
    void this.finish(f);
  }

  private async finish(f: BenchFlags): Promise<void> {
    const adapter = this.adapter ?? (await readAdapter());
    const stats = Graphics.frameStats;
    const report: BenchReport = {
      version: REPORT_VERSION,
      bench: f.bench,
      path: this.points ? "BenchPath" : "orbit",
      scene: this.camera?.node.scene?.name ?? null,
      frames: f.bench === "path" ? f.frames : POSE_COUNT * f.samples,
      warmup: f.warmup,
      tier: Graphics.quality,
      dynamic: f.dynamic,
      size: f.size,
      backend: stats.backend,
      adapter,
      software: isSoftware(adapter, stats.backend),
      modes: this.results,
      skippedModes: this.skipped,
    };
    const json = JSON.stringify(report);
    console.log(`${REPORT_PREFIX} ${json}`);
    showReport(this.overlay, report);
    if (f.post) {
      try {
        await fetch("/nightcity-bench/report", { method: "POST", headers: { "Content-Type": "application/json" }, body: json });
      } catch (err) {
        console.warn("[nightcity-bench] couldn't send the report to the server:", err);
      }
    }
  }

  // --- The camera -----------------------------------------------------------------------------------------------------

  /** Put the camera at fraction `t` (0..1) of the path. */
  private place(t: number): void {
    const camera = this.camera;
    if (!camera) return;
    const pose = this.pose;
    if (this.points) {
      catmullRom(this.points, t, pose.at);
      catmullRom(this.points, Math.min(1, t + LOOK_AHEAD), this.ahead);
      if (t + LOOK_AHEAD > 1) {
        // At the end, keep looking the way the path went.
        catmullRom(this.points, 1 - LOOK_AHEAD, pose.look);
        this.ahead.set(2 * pose.at.x - pose.look.x, 2 * pose.at.y - pose.look.y, 2 * pose.at.z - pose.look.z);
      }
      pose.look.set(this.ahead.x, this.ahead.y, this.ahead.z);
    } else {
      // The orbit: once around over the path's frames (bench=poses: the 8 poses are 8 points of it).
      const a = this.orbitStartAngle + t * Math.PI * 2;
      const c = this.orbitCentre;
      pose.at.set(c.x + Math.sin(a) * ORBIT_RADIUS, this.orbitHeight, c.z + Math.cos(a) * ORBIT_RADIUS);
      pose.look.set(c.x, c.y, c.z);
    }
    const node = camera.node.transform!;
    node.worldPosition = pose.at;
    const dx = pose.look.x - pose.at.x, dy = pose.look.y - pose.at.y, dz = pose.look.z - pose.at.z;
    const flat = Math.hypot(dx, dz);
    // Forward is +Z: yaw about Y, then pitch about X (ZXY, Unity's order); positive X pitches the view down.
    const yaw = Math.atan2(dx, dz);
    const pitch = -Math.atan2(dy, flat || 1e-9);
    node.worldRotation = node.worldRotation.setFromEuler(pitch, yaw, 0);
  }

  /** Content advances by FIXED_DT next frame (the scale applies to the real step the next frame gets). */
  private fixStep(): void {
    const real = Time.unscaledDeltaTime;
    Time.timeScale = real > 1e-4 ? Math.min(100, FIXED_DT / real) : 1;
  }

  /** Progress in the overlay; `log`: on the console too (`[nightcity-bench] …`, which run.mjs prints), now and then. */
  private status(text: string, log = false): void {
    if (this.overlay) this.overlay.textContent = `nightcity-bench · ${text}`;
    if (log) console.log(`[nightcity-bench] ${text}`);
  }
}

// --- Helpers --------------------------------------------------------------------------------------------------------

/** The upscaling modes `Graphics.upscaling` takes (ADR 0780 §1.2, FSR 2's names). */
type UpscaleMode = NonNullable<typeof Graphics.upscaling>;
const UPSCALE_MODES: readonly UpscaleMode[] = ["nativeAA", "quality", "balanced", "performance", "ultraPerformance"];

/**
 * Apply an upscaling mode through the player's setting (`Graphics.upscaling`, ADR 0780 §1.7); false for a name that isn't
 * one. "native" (the bench's first name for it, kept so earlier baselines still compare) is Native AA. A mode applies
 * only where the tier's anti-aliasing is TAA.
 */
function applyMode(mode: string): boolean {
  const m = mode === "native" ? "nativeAA" : (UPSCALE_MODES.find((x) => x === mode) ?? null);
  if (m === null) return false;
  Graphics.upscaling = m;
  return true;
}

/** The control points of the scene's BenchPath node (its children's world positions), or null without one (or with fewer than 2). */
function pathPoints(roots: readonly GameObject[]): Vector3[] | null {
  const find = (nodes: readonly GameObject[]): GameObject | null => {
    for (const n of nodes) {
      if (n.name === PATH_NODE) return n;
      const inner = find(n.children);
      if (inner) return inner;
    }
    return null;
  };
  const path = find(roots);
  if (!path) return null;
  const points = path.children.filter((c) => c.transform).map((c) => c.transform!.worldPosition.clone());
  return points.length >= 2 ? points : null;
}

/** The node's forward axis (+Z) in world space. */
function forwardOf(node: GameObject): Vector3 {
  const q = node.transform!.worldRotation;
  // The third column of the rotation matrix.
  return new Vector3(2 * (q.x * q.z + q.w * q.y), 2 * (q.y * q.z - q.w * q.x), 1 - 2 * (q.x * q.x + q.y * q.y));
}

/** The uniform Catmull-Rom spline through `p` at `t` (0..1 over the whole path), into `out`. */
function catmullRom(p: readonly Vector3[], t: number, out: Vector3): void {
  const segments = p.length - 1;
  const x = Math.min(Math.max(t, 0), 1) * segments;
  const i = Math.min(segments - 1, Math.floor(x));
  const u = x - i;
  const p0 = p[Math.max(0, i - 1)]!, p1 = p[i]!, p2 = p[i + 1]!, p3 = p[Math.min(segments, i + 2)]!;
  const u2 = u * u, u3 = u2 * u;
  const c = (a: number, b: number, c2: number, d: number) => 0.5 * (2 * b + (-a + c2) * u + (2 * a - 5 * b + 4 * c2 - d) * u2 + (-a + 3 * b - 3 * c2 + d) * u3);
  out.set(c(p0.x, p1.x, p2.x, p3.x), c(p0.y, p1.y, p2.y, p3.y), c(p0.z, p1.z, p2.z, p3.z));
}

/** size=WxH: the game's container sized so its drawing buffer is W×H device pixels (best effort: the page's layout decides). */
function applySize([w, h]: readonly [number, number]): void {
  const canvas = document.querySelector("canvas");
  const host = canvas?.parentElement;
  if (!host) return;
  const dpr = globalThis.devicePixelRatio || 1;
  host.style.position = "fixed";
  host.style.left = host.style.top = "0";
  host.style.width = `${w / dpr}px`;
  host.style.height = `${h / dpr}px`;
}

/** A small status line over the game, which becomes the report at the end (for a person running the bench by hand). */
function makeOverlay(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const el = document.createElement("div");
  el.setAttribute("role", "status");
  el.style.cssText = "position:fixed;left:8px;top:8px;z-index:10;max-width:calc(100vw - 16px);max-height:calc(100vh - 16px);overflow:auto;padding:6px 10px;background:rgba(0,0,0,.72);color:#eee;font:12px/1.4 ui-monospace,monospace;border-radius:4px;pointer-events:auto;white-space:pre";
  document.body.appendChild(el);
  return el;
}

/** The report in the overlay: a line per mode, then the JSON (selectable, to copy). */
function showReport(el: HTMLElement | null, r: BenchReport): void {
  if (!el) return;
  const ms = (p: { p50: number; p95: number; p99: number } | null) => (p ? `${p.p50.toFixed(2)} / ${p.p95.toFixed(2)} / ${p.p99.toFixed(2)}` : "n/a");
  const lines = [
    `nightcity-bench · done · ${r.bench} (${r.path}) · ${r.backend}${r.software ? " (software)" : ""} · ${r.adapter.description || r.adapter.vendor || r.adapter.webgl}`,
    `tier ${r.tier} · cpu / gpu ms as p50 / p95 / p99`,
    ...Object.entries(r.modes).map(
      ([name, m]) =>
        `${name.padEnd(12)} ${m.internal[0]}x${m.internal[1]}  cpu ${ms(m.cpuMs)}  gpu ${ms(m.gpuMs)}  frame ${ms(m.frameMs)}  draws ${m.drawCalls.p50} (max ${m.drawCalls.max})  tris ${m.triangles.p50} (max ${m.triangles.max})`,
    ),
    "",
    `${REPORT_PREFIX} ${JSON.stringify(r)}`,
  ];
  el.textContent = lines.join("\n");
  el.style.userSelect = "text";
}
