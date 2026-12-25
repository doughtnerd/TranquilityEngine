/**
 * The editor's handle on a World's view (ADR 0022, 0128, 0548): the viewport, the renderer's diagnostics, giving
 * input back to the World's canvas, and the editor overlays drawn on top, filtered by kind.
 */
import { World } from "../core/World";
import { Input } from "../input/Input";
import { ViewportHandle, type EditorOverlay, type EditorViewport } from "../render/editorViewport";
import type { RenderPolicyPort } from "../render/renderPolicy";
import type { RenderDiagnostics } from "../render/RenderSurface";
import { htmlCanvasOf } from "../render/webSurface";

export type { EditorColors, EditorGrid, EditorOverlay, EditorViewport, GizmoHandlers, GizmoOptions, ScreenRect, ViewRay, WorldBox } from "../render/editorViewport";
export type { RenderDiagnostics, RenderStats } from "../render/RenderSurface";
export type { DebugView } from "../render/renderPolicy";
export { OVERDRAW_RAMP, overdrawCss, type OverdrawStop } from "../render/overdraw";
export { CLUSTER_LEVEL_RAMP } from "../render/clusters/idPass";
export { atlasColor, DENSITY_RAMP, LIGHTMAP_DEBUG_COLORS, type DensityStop } from "../render/lightmaps/debugView";
export { sceneLightmapSettings } from "../render/lightmaps/settings";

/** The canvas the World renders into, or null when headless. */
export function viewportCanvas(world: World): HTMLCanvasElement | null {
  return world.render ? htmlCanvasOf(world.render.surface) : null;
}

const headlessViewports = new WeakMap<World, EditorViewport>();
/** A headless World has no renderer to steer: policy settings go nowhere (ADR 0129). */
const NO_POLICY: RenderPolicyPort = { setPolicy() {} };

/**
 * The editor's handle on `world`'s viewport (ADR 0128): overlays, the transform gizmo, picking, rays,
 * screen bounds and camera queries, in canvas CSS pixels (origin top-left). State set on it (selection,
 * grid, colours, overlay, gizmo, previews) holds until changed, from before the renderer has loaded;
 * its queries answer nothing (empty, null, false) until it has, and always headless.
 */
export function viewport(world: World): EditorViewport {
  const surface = world.render;
  if (surface) return surface.editorViewport();
  let v = headlessViewports.get(world);
  if (!v) headlessViewports.set(world, (v = new ViewportHandle(() => null, NO_POLICY)));
  return v;
}

/**
 * `world`'s renderer state now, as engine facts (ADR 0128): quality, lighting, post-processing, probes,
 * particles, render counters, the cameras that drew the last frame and the nodes drawn. Null headless.
 */
export function renderDiagnostics(world: World): RenderDiagnostics | null {
  return world.render?.diagnostics() ?? null;
}

/** Give keyboard and pointer input back to this World's canvas and make it the active World (after play mode). */
export function resumeEditorWorld(world: World): void {
  World.active = world;
  if (world.render) Input.attach(htmlCanvasOf(world.render.surface));
}

// --- Overlays --------------------------------------------------------------------------------------

/**
 * What an overlay draws, so the editor can show or hide each kind (play mode's Gizmos menu):
 * "navigation", "colliders", or "other" (the default: anything else, a game's own debug drawing).
 */
export type EditorOverlayKind = "navigation" | "colliders" | "other";

interface OverlayEntry {
  readonly provider: () => EditorOverlay;
  readonly kind: EditorOverlayKind;
}

const overlayProviders = new WeakMap<World, Map<string, OverlayEntry>>();
const overlayFilters = new WeakMap<World, (kind: EditorOverlayKind) => boolean>();

/** Several overlays in one: lines, segments and handles concatenated in order. */
function mergeOverlays(overlays: readonly EditorOverlay[]): EditorOverlay {
  const merged: EditorOverlay = { lines: [], handles: [] };
  for (const o of overlays) {
    merged.lines.push(...o.lines);
    merged.handles.push(...o.handles);
    if (o.segments?.length) (merged.segments ??= []).push(...o.segments);
  }
  return merged;
}

/**
 * Draw `provider`'s overlay every frame, with any others added under other ids (merged in the order
 * added). Same id replaces. `kind` says what it draws (see `setEditorOverlayFilter`). No-op headless.
 */
export function addEditorOverlay(world: World, id: string, provider: () => EditorOverlay, kind: EditorOverlayKind = "other"): void {
  let map = overlayProviders.get(world);
  if (!map) overlayProviders.set(world, (map = new Map()));
  map.set(id, { provider, kind });
  installOverlays(world, map);
}

/** Stop the overlay added under `id`. */
export function removeEditorOverlay(world: World, id: string): void {
  const map = overlayProviders.get(world);
  if (!map?.delete(id)) return;
  installOverlays(world, map);
}

/**
 * Draw only the overlays whose kind `filter` accepts on `world` (null: all of them, the default),
 * now and as overlays are added later. Play mode's Gizmos toggle sets it on the game's Worlds.
 */
export function setEditorOverlayFilter(world: World, filter: ((kind: EditorOverlayKind) => boolean) | null): void {
  if (filter) overlayFilters.set(world, filter);
  else overlayFilters.delete(world);
  const map = overlayProviders.get(world);
  if (map) installOverlays(world, map);
}

function installOverlays(world: World, map: Map<string, OverlayEntry>): void {
  const filter = overlayFilters.get(world);
  const shown = [...map.values()].filter((e) => !filter || filter(e.kind)).map((e) => e.provider);
  // None shown: no provider, so the backend clears what it drew and stops asking.
  if (shown.length === 0) return viewport(world).setOverlay(null);
  viewport(world).setOverlay(() => mergeOverlays(shown.map((p) => p())));
}
