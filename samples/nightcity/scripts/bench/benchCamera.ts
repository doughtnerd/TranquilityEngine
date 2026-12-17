// What the night-city bench's drivers share (ADR 0780 §3.2; ADR 0781 §9): the path's spline, the camera's placing, the
// size the page is held at, the upscaling modes and the progress overlay. Public `myco` API and the browser's own only.
import { GameObject, Graphics, Light, Vector3, type Camera } from "myco";
import type { ContentFlag, FeatureFlag } from "./benchFlags";

/** The fixed step animated content advances by while benchmarking (s). */
export const FIXED_DT = 1 / 60;
/** The scene node whose children are the path's control points. */
export const PATH_NODE = "BenchPath";

/** The upscaling modes `Graphics.upscaling` takes (ADR 0780 §1.2, FSR 2's names). */
export type UpscaleMode = NonNullable<typeof Graphics.upscaling>;
export const UPSCALE_MODES: readonly UpscaleMode[] = ["nativeAA", "quality", "balanced", "performance", "ultraPerformance"];

/**
 * Apply an upscaling mode through the player's setting (`Graphics.upscaling`, ADR 0780 §1.7); false for a name that isn't
 * one. "native" (the bench's first name for it, kept so earlier baselines still compare) is Native AA. A mode applies
 * only where the tier's anti-aliasing is TAA.
 */
export function applyMode(mode: string): boolean {
  const m = mode === "native" ? "nativeAA" : (UPSCALE_MODES.find((x) => x === mode) ?? null);
  if (m === null) return false;
  Graphics.upscaling = m;
  return true;
}

/**
 * ADR 0784 §12: a run's `gi=` and `reflections=` through their public switches (`Graphics.globalIllumination`,
 * `Graphics.tracedReflections`; not saved): "off" turns one off, a level keeps it on at the tier's own level (a switch
 * can't choose a level: the tier does; a warning when the tier's isn't the one named). What the run measured is
 * returned (the tier's levels with the switches applied), or null for a flag that was absent. Call after the tier.
 */
export function applyGiFlags(gi: string | null, reflections: string | null): { gi: string | null; reflections: string | null } {
  if (gi !== null && gi !== "ab") Graphics.globalIllumination = gi !== "off";
  if (reflections !== null) Graphics.tracedReflections = reflections !== "off";
  const tier = Graphics.tier;
  if (gi !== null && gi !== "ab" && gi !== "off" && tier.globalIllumination !== gi) console.warn(`[nightcity-bench] gi=${gi}: tier ${Graphics.quality}'s global illumination is ${tier.globalIllumination}; measuring that (choose the level with tier=).`);
  if (reflections !== null && reflections !== "off" && tier.tracedReflections !== reflections) console.warn(`[nightcity-bench] reflections=${reflections}: tier ${Graphics.quality}'s traced reflections are ${tier.tracedReflections}; measuring that (choose the level with tier=).`);
  return { gi: gi === null || gi === "ab" ? null : tier.globalIllumination, reflections: reflections === null ? null : tier.tracedReflections };
}

/** The first node named `name` in the scene's trees (depth first), or null. */
export function findNode(nodes: readonly GameObject[], name: string): GameObject | null {
  for (const n of nodes) {
    if (n.name === name) return n;
    const inner = findNode(n.children, name);
    if (inner) return inner;
  }
  return null;
}

/** The control points of the scene's BenchPath node (its children's world positions), or null without one (or with fewer than 2). */
export function pathPoints(roots: readonly GameObject[], name: string = PATH_NODE): Vector3[] | null {
  const path = findNode(roots, name);
  if (!path) return null;
  const points = path.children.filter((c) => c.transform).map((c) => c.transform!.worldPosition.clone());
  return points.length >= 2 ? points : null;
}

/** The node's forward axis (+Z) in world space. */
export function forwardOf(node: GameObject): Vector3 {
  const q = node.transform!.worldRotation;
  // The third column of the rotation matrix.
  return new Vector3(2 * (q.x * q.z + q.w * q.y), 2 * (q.y * q.z - q.w * q.x), 1 - 2 * (q.x * q.x + q.y * q.y));
}

/** The uniform Catmull-Rom spline through `p` at `t` (0..1 over the whole path), into `out`. */
export function catmullRom(p: readonly Vector3[], t: number, out: Vector3): void {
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
export function applySize([w, h]: readonly [number, number]): void {
  const canvas = document.querySelector("canvas");
  const host = canvas?.parentElement;
  if (!host) return;
  const dpr = globalThis.devicePixelRatio || 1;
  host.style.position = "fixed";
  host.style.left = host.style.top = "0";
  host.style.width = `${w / dpr}px`;
  host.style.height = `${h / dpr}px`;
}

/**
 * The camera's place at fraction `t` (0..1) of the spline through `points`, into `at`, and what it looks at, into `look`: a
 * point `lookAhead` (a fraction of the path) further on, or, at the end, further along the way the path went. `scratch` is
 * a vector the call uses.
 */
export function splinePose(points: readonly Vector3[], t: number, lookAhead: number, at: Vector3, look: Vector3, scratch: Vector3): void {
  catmullRom(points, t, at);
  catmullRom(points, Math.min(1, t + lookAhead), scratch);
  if (t + lookAhead > 1) {
    // At the end, keep looking the way the path went.
    catmullRom(points, 1 - lookAhead, look);
    scratch.set(2 * at.x - look.x, 2 * at.y - look.y, 2 * at.z - look.z);
  }
  look.set(scratch.x, scratch.y, scratch.z);
}

/** Put `camera` at `at`, looking at `look`. Forward is +Z: yaw about Y, then pitch about X (ZXY, Unity's order); positive X pitches the view down. */
export function aimCamera(camera: Camera, at: Vector3, look: Vector3): void {
  const node = camera.node.transform!;
  node.worldPosition = at;
  const dx = look.x - at.x, dy = look.y - at.y, dz = look.z - at.z;
  setView(camera, at, Math.atan2(dx, dz), -Math.atan2(dy, Math.hypot(dx, dz) || 1e-9));
}

/** Put `camera` at `at` with the view's yaw and pitch (radians, as `aimCamera` takes them). */
export function setView(camera: Camera, at: Vector3, yaw: number, pitch: number): void {
  const node = camera.node.transform!;
  node.worldPosition = at;
  node.worldRotation = node.worldRotation.setFromEuler(pitch, yaw, 0);
}

/** A small status line over the game, which becomes the report at the end (for a person running the bench by hand). */
export function makeOverlay(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const el = document.createElement("div");
  el.setAttribute("role", "status");
  el.style.cssText = "position:fixed;left:8px;top:8px;z-index:10;max-width:calc(100vw - 16px);max-height:calc(100vh - 16px);overflow:auto;padding:6px 10px;background:rgba(0,0,0,.72);color:#eee;font:12px/1.4 ui-monospace,monospace;border-radius:4px;pointer-events:auto;white-space:pre";
  document.body.appendChild(el);
  return el;
}

/** The root group of each ADR 0785 feature the bench can turn off (tools/generate.mjs). */
const CONTENT_GROUPS: Readonly<Record<Exclude<ContentFlag, "cookies">, string>> = { planar: "Planar Probes", tubes: "Sign Tubes", decals: "Street Decals" };

/**
 * ADR 0785 §8: turn off the features the run's flags say `off` (the city's planar probes, its lights' cookies, its tube
 * lights, its street decals), through the public API: a feature's group made inactive, or every light's cookie cleared.
 * Returns the flags that were given (for the report), so a run that kept the city as built reports none.
 */
export function applyContentFlags(roots: readonly GameObject[], flags: Readonly<Record<ContentFlag, FeatureFlag | null>>): Partial<Record<ContentFlag, FeatureFlag>> {
  const given: Partial<Record<ContentFlag, FeatureFlag>> = {};
  for (const key of ["planar", "tubes", "decals"] as const) {
    const flag = flags[key];
    if (flag === null) continue;
    given[key] = flag;
    const group = findNode(roots, CONTENT_GROUPS[key]);
    if (!group) console.warn(`[nightcity-bench] ${key}=${flag}: the scene has no "${CONTENT_GROUPS[key]}" group.`);
    else if (flag === "off") group.setActive(false);
  }
  if (flags.cookies !== null) {
    given.cookies = flags.cookies;
    if (flags.cookies === "off") for (const light of GameObject.findObjectsOfType(Light)) light.cookie = "";
  }
  return given;
}

