/**
 * The shoreline bake (ADR 0663 §2): the Inspector's "Bake shoreline" on a `WaterSurface` casts rays straight down
 * over the surface's area against the scene's static render geometry, builds the depth map from the hits
 * (`buildWaterDepthMap`), writes it as `<scene>.water/<node>.waterdepth` beside the scene and points the surface's
 * `depthMap` at it through an undoable edit.
 *
 * **Static render geometry** (`staticShoreGeometry`): enabled MeshRenderers on active nodes, except those that move:
 * on a node, or under one, with a dynamic or kinematic `RigidBody`, a `CharacterController` or a `Buoyancy` (a kinematic
 * Buoyancy floats its node with no RigidBody at all, ADR 0758), and those on a node with a `WaterSurface`. Render geometry rather than colliders, since decor rocks often have none. Sprites, particles, lines,
 * gizmos and icons aren't MeshRenderers, and the renderer only answers for "meshes" drawings, so they're never hit.
 * Skinned meshes are left out: they animate.
 *
 * **The rays** (`castRaysDown` on the scene view's viewport, answered in `render/babylon/downRayCast.ts`): one per
 * texel centre of a `shoreResolution`² grid over the surface's square (surface-local XZ, centred, side `size`; the node
 * may be turned about Y and scaled, mapped as `sampleSurface` maps it). They start at the rest level plus the highest a
 * shoaled wave can reach (twice the waves' summed amplitude, Green's law's 2× cap, plus a margin) and end
 * `max(50, longest wavelength)` below rest: deeper ground doesn't shoal any wave, and no hit is open water.
 *
 * **Walls above the water.** A ray that starts inside a rock wall must count as solid, not report the wall's base or the
 * sea floor beneath. The ray caster tells a start inside a mesh by the facing of the surfaces around it (the nearest
 * below facing down, or the nearest above facing up; `downRays.ts`), and such a ray's ground is the ray's start: solid
 * above every wave. A bridge or arch above open water faces down from below, so the water under it stays water. A hit
 * higher than the start can't happen (the caster looks down from it), so ground never exceeds it either.
 *
 * **Staleness** (`shorelineHash`): a hash of what the bake read (the surface's transform, size, resolution and wave
 * height; each static MeshRenderer's node id, world transform and mesh) is stored in the map. The Inspector compares it
 * with the hash now and says when the map is out of date. Edits to a mesh file's contents aren't seen: rebake by hand.
 */
import type { Component } from "../../../engine/core/Component";
import type { GameObject } from "../../../engine/core/GameObject";
import { fnv1a, hex32 } from "../../../engine/core/hash";
import { getComponentId } from "../../../engine/core/registry";
import type { World } from "../../../engine/core/World";
import type { DownRayGrid, DownRayHits } from "../../../engine/render/downRays";
import { MeshRenderer } from "../../../engine/render/meshRenderer";
import { buildWaterDepthMap, encodeWaterDepthMap, setSurfaceDepthMap, surfaceDepthMap, type WaterDepthMap } from "../../../engine/render/water/depthMap";
import { cleanWaves, createPackedWaves, maxAmplitude, packWaves } from "../../../engine/render/water/gerstner";
import { WaterSurface } from "../../../engine/render/water/WaterSurface";
import { Assets, normalizeAssetPath } from "../../../engine/scene/Assets";
import { primeWaterDepthMap } from "../runtime/depthMapLoading";

/** Rays cast per frame while baking: about 8k, so a 256² bake takes 8 frames and the editor stays responsive. */
export const RAYS_PER_FRAME = 8192;
/** Above the highest a shoaled wave reaches, in the surface's local units, so a wall just touching the crests is solid. */
const TOP_MARGIN = 0.25;
/** The shallowest the rays reach below rest level (local units); longer waves reach their wavelength. */
const MIN_REACH = 50;

/** What the bake casts against, in the scene view's viewport (`EditorViewport.castRaysDown`). */
export interface DownRayCaster {
  castRaysDown(grid: DownRayGrid, components: ReadonlySet<Component>): DownRayHits | null;
}

// ------------------------------------------------------------------------------------------- inputs

const MOVING_BODY = new Set(["dynamic", "kinematic"]);

/** True if `node` or a node above it moves under physics (a dynamic or kinematic body, a character, a floating Buoyancy), or is water. */
function movesOrIsWater(world: World, node: GameObject): boolean {
  for (let n: GameObject | null = node; n; n = n.parent) {
    for (const c of world._componentsOf(n.entity)) {
      const id = getComponentId(c.constructor as never);
      if (id === "engine.RigidBody" && MOVING_BODY.has(String((c as unknown as { bodyType?: unknown }).bodyType ?? "dynamic"))) return true;
      if (id === "engine.CharacterController" || id === "engine.Buoyancy") return true;
      if (n === node && c instanceof WaterSurface) return true;
    }
  }
  return false;
}

/** The MeshRenderers the bake casts against: static, drawn, not water (see the module comment). */
export function staticShoreGeometry(world: World): MeshRenderer[] {
  const out: MeshRenderer[] = [];
  for (const r of world._componentsOfType(MeshRenderer)) {
    if (!r.isActiveAndEnabled || !r.node.transform) continue;
    if (movesOrIsWater(world, r.node)) continue;
    out.push(r);
  }
  return out;
}

/** A surface's frame: its world matrix's parts the bake uses (a level node: turned about Y, maybe scaled). */
interface SurfaceFrame {
  /** World X and Z per local x (a, c) and per local z (b, d); the translation (tx, ty, tz); world Y per local y (sy). */
  a: number; b: number; c: number; d: number;
  tx: number; ty: number; tz: number; sy: number;
  matrix: readonly number[];
}

function frameOf(surface: WaterSurface): SurfaceFrame {
  const node = surface.node;
  if (!node.transform) return { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0, tz: 0, sy: 1, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };
  const m = node.world.worldMatrix(node.entity), o = node.entity * 16;
  const matrix = Array.from(m.subarray(o, o + 16));
  return { a: m[o]!, b: m[o + 8]!, c: m[o + 2]!, d: m[o + 10]!, tx: m[o + 12]!, ty: m[o + 13]!, tz: m[o + 14]!, sy: m[o + 5]!, matrix };
}

/** The highest the surface's waves reach above rest once shoaled, plus the margin; and how far below the rays reach. Local units. */
function reachOf(surface: WaterSurface): { top: number; bottom: number } {
  const waves = cleanWaves(Array.isArray(surface.waves) ? surface.waves : []);
  const packed = packWaves(waves, Number.isFinite(surface.waveScale) ? surface.waveScale : 1, 0, createPackedWaves());
  const longest = waves.reduce((l, w) => Math.max(l, w.wavelength), 0);
  return { top: 2 * Math.abs(maxAmplitude(packed)) + TOP_MARGIN, bottom: -Math.max(MIN_REACH, longest) };
}

const resolutionOf = (surface: WaterSurface): number => {
  const n = Math.round(Number(surface.shoreResolution));
  if (!(n >= 2 && n <= 8192)) throw new Error(`Shore Resolution must be 2–8192 texels, not ${surface.shoreResolution}.`);
  return n;
};

const sizeOf = (surface: WaterSurface): number => {
  const size = Number(surface.size);
  if (!(size > 0 && Number.isFinite(size))) throw new Error(`The surface's Size must be a positive number, not ${surface.size}.`);
  return size;
};

const round = (v: number, step: number) => String(Math.round(v / step) * step);

/**
 * The hash of everything the bake reads for `surface` (see the module comment): equal hashes mean a bake now would cast
 * against the same geometry over the same grid. Cheap (one pass over the MeshRenderers), but not for every frame.
 */
export function shorelineHash(world: World, surface: WaterSurface, statics: readonly MeshRenderer[] = staticShoreGeometry(world)): string {
  const f = frameOf(surface), reach = reachOf(surface);
  const parts = [
    "myco.shore@1",
    f.matrix.map((v) => round(v, 1e-4)).join(","),
    String(surface.size), String(surface.shoreResolution), round(reach.top, 1e-3), round(reach.bottom, 1e-3),
  ];
  const rows: string[] = [];
  for (const r of statics) {
    const node = r.node, m = world.worldMatrix(node.entity), o = node.entity * 16;
    let row = `${node.id || node.name}|${typeof r.mesh === "string" ? r.mesh : ""}|`;
    for (let i = 0; i < 16; i++) row += `${round(m[o + i]!, 1e-4)},`;
    rows.push(row);
  }
  rows.sort();
  const text = parts.concat(rows).join("\n");
  return hex32(fnv1a(text)) + hex32(fnv1a(text, 0x9747b28c));
}

/** True when `surface` has a map loaded that was baked from other inputs than `currentHash`. */
export function isShorelineStale(surface: WaterSurface, currentHash: string): boolean {
  const map = surfaceDepthMap(surface);
  return !!map && map.hash !== currentHash;
}

// ------------------------------------------------------------------------------------------- baking

/** Progress through a bake: rays cast so far, of all. */
export interface ShorelineProgress {
  readonly done: number;
  readonly total: number;
}

export interface ShorelineMapOptions {
  readonly world: World;
  readonly surface: WaterSurface;
  readonly viewport: DownRayCaster;
  /** Stops the bake between frames (it rejects with an `AbortError`). */
  readonly signal?: AbortSignal;
  readonly onProgress?: (p: ShorelineProgress) => void;
  /** Waits for the next frame between batches of rays (default: an animation frame, else a macrotask). */
  readonly nextFrame?: () => Promise<void>;
}

const defaultNextFrame = (): Promise<void> =>
  new Promise((resolve) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(() => resolve()) : setTimeout(resolve, 0)));

function abortError(): Error {
  const err = new Error("The shoreline bake was cancelled.");
  err.name = "AbortError";
  return err;
}

/** Cast the rays and build the map (nothing is written). See the module comment. */
export async function bakeShorelineMap(options: ShorelineMapOptions): Promise<WaterDepthMap> {
  const { world, surface, viewport, signal, onProgress } = options;
  const nextFrame = options.nextFrame ?? defaultNextFrame;
  const n = resolutionOf(surface), size = sizeOf(surface);
  const f = frameOf(surface);
  if (!(f.sy > 1e-9)) throw new Error("The water surface's node must be upright (a positive Y scale, turned about Y only) to bake its shoreline.");
  const statics = staticShoreGeometry(world);
  const hash = shorelineHash(world, surface, statics);
  const components = new Set<Component>(statics);
  const { top, bottom } = reachOf(surface);
  const h = size / n, x0 = -size / 2 + h / 2;
  const grid = {
    originX: f.a * x0 + f.b * x0 + f.tx,
    originZ: f.c * x0 + f.d * x0 + f.tz,
    iStep: [f.a * h, f.c * h] as const,
    jStep: [f.b * h, f.d * h] as const,
    columns: n,
    top: f.sy * top + f.ty,
    bottom: f.sy * bottom + f.ty,
  };
  const ground = new Float32Array(n * n);
  const rows = Math.max(1, Math.floor(RAYS_PER_FRAME / n));
  onProgress?.({ done: 0, total: n * n });
  for (let j0 = 0; j0 < n; j0 += rows) {
    if (signal?.aborted) throw abortError();
    const j1 = Math.min(n, j0 + rows);
    const hits = viewport.castRaysDown({ ...grid, rowStart: j0, rowEnd: j1 }, components);
    if (!hits) throw new Error("The scene view's renderer hasn't loaded yet: try again in a moment.");
    for (let k = 0; k < (j1 - j0) * n; k++) {
      const y = hits.height[k]!;
      // Inside a mesh: solid up to the rays' start. No hit: open water (NaN, `groundAt` null).
      ground[j0 * n + k] = hits.inside[k] ? top : Number.isNaN(y) ? NaN : Math.min((y - f.ty) / f.sy, top);
    }
    onProgress?.({ done: j1 * n, total: n * n });
    if (j1 < n) await nextFrame();
  }
  if (signal?.aborted) throw abortError();
  return buildWaterDepthMap({
    size,
    resolution: n,
    hash,
    groundAt: (x, z) => {
      const i = Math.min(n - 1, Math.max(0, Math.round((x - x0) / h)));
      const j = Math.min(n - 1, Math.max(0, Math.round((z - x0) / h)));
      const g = ground[j * n + i]!;
      return Number.isNaN(g) ? null : g;
    },
  });
}

// ------------------------------------------------------------------------------------------- the file

/** A file-name-safe version of a node id or name. */
const safe = (s: string) => s.replace(/[\\/:*?"<>|#]+/g, "-").trim() || "water";

/** A scene path without its `.scene.json` / `.prefab.json` (or other) ending: `scenes/bay.scene.json` → `scenes/bay`. */
const sceneStem = (scenePath: string) => scenePath.replace(/\.(scene|prefab)\.json$/i, "").replace(/\.[^./]*$/, "");

/**
 * Where a surface's bake goes: the `.waterdepth` file its `depthMap` already names (overwritten), else
 * `<scene folder>/<scene name>.water/<node id>.waterdepth`.
 */
export function shorelinePath(scenePath: string, node: GameObject, current: unknown): string {
  const named = typeof current === "string" ? normalizeAssetPath(current).split("#")[0]! : "";
  if (/\.waterdepth$/i.test(named)) return named;
  return `${sceneStem(scenePath)}.water/${safe(node.id || node.name)}.waterdepth`;
}

/** What `bakeShoreline` needs beyond the map's own options. */
export interface ShorelineBakeOptions extends Omit<ShorelineMapOptions, "surface"> {
  readonly project: { readonly canSave: boolean; readonly name: string; writeBinary(path: string, bytes: Uint8Array): Promise<void> };
  readonly scenePath: string;
  readonly node: GameObject;
  /** Point the surface's `depthMap` at the file (`asset:` path), as an undoable edit; returns why it couldn't, or null. */
  readonly setDepthMap: (ref: string) => string | null;
}

/**
 * Bake `node`'s WaterSurface, write the file, give the surface the new map at once (the World's loader then keeps it,
 * without fetching it back) and set `depthMap` if it named another file. Returns the file's path. Throws when the
 * project is read-only, the bake fails or is cancelled (nothing is written or edited then).
 */
export async function bakeShoreline(options: ShorelineBakeOptions): Promise<{ path: string; map: WaterDepthMap }> {
  const { project, node } = options;
  if (!project.canSave) throw new Error(`${project.name} is read-only: open a project folder to bake.`);
  const surface = node.getBehavior(WaterSurface);
  if (!surface) throw new Error(`${node.name} has no WaterSurface.`);
  const map = await bakeShorelineMap({ ...options, surface });
  const path = shorelinePath(options.scenePath, node, surface.depthMap);
  await project.writeBinary(path, encodeWaterDepthMap(map));
  try {
    if (Assets.has(path)) primeWaterDepthMap(Assets.url(path), map);
  } catch {
    // the loader fetches it instead
  }
  setSurfaceDepthMap(surface, map);
  const ref = `asset:${path}`;
  if (normalizeAssetPath(String(surface.depthMap ?? "")) !== path) {
    const why = options.setDepthMap(ref);
    if (why) throw new Error(`Baked ${path}, but couldn't set the surface's Depth Map: ${why}`);
  }
  return { path, map };
}
