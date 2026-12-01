// Editor panel layout (docking). Pure data and geometry, no DOM, so the rules are unit-tested.
//
// Every panel, the scene view included, lives in a dock. Docks are listed outermost first: each
// claims a strip on one side (left, right or bottom) of whatever space the docks outside it left,
// so an outer dock spans the full height (left/right) or width (bottom) of that space. The
// innermost dock fills whatever is left (its side only sets how it splits). A dock holds one or
// more tab groups split evenly along it (stacked in side docks, side by side in bottom docks); a
// group shows one panel at a time, with tabs when it has more than one.
//
// Groups list panel *instances* (ADR 0174): a UUID each, mapped to its panel type in
// `Layout.instances`, so a type can be open more than once (two Hierarchies). Panels can be closed
// (`closePanel`) and added (`addPanel`); `known` remembers which types a layout has seen, so a panel
// the user closed stays closed while one added to the editor since the layout was saved shows up.
// A panel whose type isn't registered (its plugin is off) keeps its place: `panelInfo` remembers its
// title and plugin for the placeholder.
//
// A dock other than the filling one can be collapsed to its edge: it keeps its size (to come back
// to) but draws as a strip one header thick, its tabs along it. Tabs that don't fit a header go
// behind an overflow button (`fitTabs`).
//
// What the rules know about each panel type (its title, where it starts, whether it can be closed,
// copied or detached) comes from the `PanelCatalog` the caller passes (ADR 0182); nothing here names a
// panel type or reads the panel registry.

import { canClosePanel, canDetach, isOnDemand, isSinglePanel, panelBeside, panelDock, panelTitle, type PanelCatalog, type PanelId } from "./catalog";
import { randomUuid } from "../../engine/core/uuid";
import { deepEqual } from "../../engine/core/deepEqual";

export type { PanelId } from "./catalog";
/** One open panel in a layout (ADR 0174): a UUID, mapped to its type by `Layout.instances`. */
export type PanelInstanceId = string;
export type Side = "left" | "right" | "bottom";

export interface TabGroup {
  id: string;
  /** Panel instances (UUIDs), in tab order. */
  panels: PanelInstanceId[];
  active: PanelInstanceId;
}

export interface Dock {
  id: string;
  side: Side;
  /** Thickness in CSS pixels: width for left/right docks, height for bottom docks. */
  size: number;
  groups: TabGroup[];
  /** Share of the dock's length for each group; sums to 1. */
  fractions: number[];
  /** Collapsed to a strip at its edge (`size` is kept for when it expands). Never set on the filling dock. */
  collapsed?: boolean;
}

/** What a layout remembers about a plugin's panel type, to show it while the plugin is off (ADR 0174). */
export interface PanelInfo {
  title: string;
  /** The plugin's name ("myco.sky"). */
  plugin?: string;
  /** The plugin's title ("Sky"). */
  pluginTitle?: string;
}

/** A detached window (ADR 0174): its own docks, laid out by the same rules as the main window's. */
export interface LayoutWindow {
  id: string;
  /** Where it was (screen pixels, outer top-left) and its content size, to reopen it there. */
  bounds?: { x: number; y: number; w: number; h: number };
  docks: Dock[];
}

export interface Layout {
  version: 2;
  /** The main window's docks, outermost first. The last fills the space the others leave (its `size` is unused). */
  docks: Dock[];
  /** Detached windows (ADR 0174), each with its own docks; their panels are in `instances` too. */
  windows?: LayoutWindow[];
  /** Each panel instance's type. */
  instances: Record<PanelInstanceId, { type: PanelId }>;
  /** Panel types this layout has seen: missing ones the user closed; missing others are new and get added. */
  known: PanelId[];
  /** Titles and plugins of the plugin panels it holds, for when their plugin is off. */
  panelInfo: Partial<Record<PanelId, PanelInfo>>;
}

/**
 * Where a dragged panel would go. A `tab` target joins the group; `index` (ADR 0381) is the slot in the group's
 * current tab order to insert at (0 before the first tab, `panels.length` after the last), and without it the
 * panel goes last. Dropping a panel on its own group's header with an index reorders its tabs.
 */
export type DropTarget =
  | { kind: "tab"; group: string; index?: number }
  | { kind: "split"; dock: string; index: number }
  | { kind: "edge"; side: Side; placement: "outer" | "inner" };

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Height of a group's header (title or tabs); keep in sync with the CSS. */
export const HEADER_HEIGHT = 28;
/** Distance from the layout's outer edge, or the filling dock's edge, that targets a new dock. */
const EDGE_BAND = 28;
const DEFAULT_SIZE: Record<Side, number> = { left: 240, right: 300, bottom: 190 };
const MIN_DOCK = 120;
/** The smallest the filling (innermost) dock gets: other docks shrink to leave it this much. */
const MIN_FILL = { w: 200, h: 140 };
/** Smallest share of a dock a group can be resized to. */
const MIN_FRACTION = 0.1;

let nextId = 1;
const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}-${nextId++}`;

/** A new panel instance id: a v4 UUID. */
const newInstanceId = (): PanelInstanceId => randomUuid();

// --- instances ----------------------------------------------------------------------------------

/** Every window's docks: the main window's, then each detached window's. */
function allDocks(layout: Layout): Dock[] {
  return [...layout.docks, ...(layout.windows ?? []).flatMap((w) => w.docks)];
}

/** The detached window holding the instance `id`, or null when it's in the main window (or not open). */
export function windowOf(layout: Layout, id: PanelInstanceId): LayoutWindow | null {
  return (layout.windows ?? []).find((w) => w.docks.some((d) => d.groups.some((g) => g.panels.includes(id)))) ?? null;
}

/** The type of the panel instance `id` (the id itself when the layout doesn't map it). */
export function typeOf(layout: Layout, id: PanelInstanceId): PanelId {
  return layout.instances[id]?.type ?? id;
}

/** Every instance of `type` in the layout, in dock order. */
export function instancesOf(layout: Layout, type: PanelId): PanelInstanceId[] {
  return allDocks(layout).flatMap((d) => d.groups.flatMap((g) => g.panels)).filter((id) => typeOf(layout, id) === type);
}

/** The title an instance shows: its type's, or the layout's memory of an unavailable plugin panel. */
export function instanceTitle(layout: Layout, id: PanelInstanceId, catalog: PanelCatalog): string {
  const type = typeOf(layout, id);
  return panelTitle(catalog, type, layout.panelInfo[type]);
}

/** Every instance's type in the layout, in dock order (for tests and menus). */
export function openTypes(layout: Layout): PanelId[] {
  return allDocks(layout).flatMap((d) => d.groups.flatMap((g) => g.panels.map((id) => typeOf(layout, id))));
}

/**
 * The group holding `type`'s neighbour, else its neighbour's neighbour and so on (the Sky panel → Particle
 * Graph → Scene), else the first group holding a panel that starts in the right dock (the Inspector's),
 * else the first.
 */
function groupFor(layout: Layout, type: PanelId, catalog: PanelCatalog): TabGroup {
  const groups = layout.docks.flatMap((d) => d.groups);
  const holding = (p: PanelId) => groups.find((g) => g.panels.some((id) => typeOf(layout, id) === p));
  const seen = new Set<PanelId>([type]);
  for (let near = panelBeside(catalog, type); near !== undefined && !seen.has(near); near = panelBeside(catalog, near)) {
    seen.add(near);
    const group = holding(near);
    if (group) return group;
  }
  for (const p of catalog.keys()) {
    const group = panelDock(catalog, p) === "right" ? holding(p) : undefined;
    if (group) return group;
  }
  return groups[0] ?? addFillDock(layout);
}

/** A new innermost (filling) dock with one empty group, which it returns. */
function addFillDock(layout: Layout): TabGroup {
  const group: TabGroup = { id: newId("g"), panels: [], active: "" };
  layout.docks.push({ id: newId("d"), side: "left", size: 0, groups: [group], fractions: [1] });
  return group;
}

/** Put a new instance of `type` into `layout` (mutated): in `group`, or beside its neighbour (after its tab when `afterNeighbour`). */
function insertInstance(layout: Layout, type: PanelId, catalog: PanelCatalog, group?: TabGroup, afterNeighbour = false): PanelInstanceId {
  const id = newInstanceId();
  layout.instances[id] = { type };
  if (!layout.known.includes(type)) layout.known.push(type);
  if (group) {
    group.panels.push(id);
    return id;
  }
  // A second copy joins the first; otherwise beside its neighbour.
  const sibling = instancesOf(layout, type).find((i) => i !== id);
  if (sibling !== undefined) {
    const g = locate(layout, sibling)!.group;
    g.panels.splice(g.panels.indexOf(sibling) + 1, 0, id);
    return id;
  }
  const near = panelBeside(catalog, type);
  const nearId = near !== undefined ? instancesOf(layout, near)[0] : undefined;
  const at = nearId !== undefined ? locate(layout, nearId) : null;
  if (afterNeighbour && at) at.group.panels.splice(at.group.panels.indexOf(nearId!) + 1, 0, id);
  else groupFor(layout, type, catalog).panels.push(id);
  return id;
}

/** A layout from docks that list panel types (one instance each), as the default layout and old saved layouts do. */
function fromTypes(docks: Dock[]): Layout {
  const instances: Layout["instances"] = {};
  const ids = new Map<string, PanelInstanceId>();
  for (const d of docks) {
    for (const g of d.groups) {
      g.panels = g.panels.map((type) => {
        const id = newInstanceId();
        instances[id] = { type };
        ids.set(`${g.id}:${type}`, id);
        return id;
      });
      g.active = ids.get(`${g.id}:${g.active}`) ?? g.panels[0];
    }
  }
  return { version: 2, docks, instances, known: [], panelInfo: {} };
}

/** The default layout's docks, outermost first, with their ids; the last fills the middle. */
const DEFAULT_DOCKS: readonly { dock: "left" | "right" | "bottom" | "fill"; id: string; side: Side; size: number }[] = [
  { dock: "bottom", id: "bottom", side: "bottom", size: DEFAULT_SIZE.bottom },
  { dock: "left", id: "left", side: "left", size: DEFAULT_SIZE.left },
  { dock: "right", id: "right", side: "right", size: DEFAULT_SIZE.right },
  { dock: "fill", id: "main", side: "left", size: 0 },
];

/**
 * The editor's first layout: each panel type that names a `dock` as a tab of that dock's one group (named
 * after its first panel), in catalog order (Assets and Code at the bottom, the Hierarchy left, the
 * Inspector and others right, the Scene view filling the middle); then each other panel that isn't on
 * demand (the Shader Graph, from the Materials plugin) as the tab after its `beside` neighbour.
 */
export function defaultLayout(catalog: PanelCatalog): Layout {
  const types = [...catalog.keys()].filter((type) => !isOnDemand(catalog, type));
  const docks: Dock[] = [];
  for (const d of DEFAULT_DOCKS) {
    const panels = types.filter((type) => panelDock(catalog, type) === d.dock);
    if (panels.length > 0) docks.push({ id: d.id, side: d.side, size: d.size, groups: [{ id: panels[0]!, panels, active: panels[0]! }], fractions: [1] });
  }
  const layout = fromTypes(docks);
  for (const type of types) if (instancesOf(layout, type).length === 0) insertInstance(layout, type, catalog, undefined, true);
  layout.known = [...catalog.keys()];
  return withPanelInfo(layout, catalog);
}

/** `layout` with `panelInfo` refreshed for the registered plugin panels it holds (others' entries kept), and entries for types it no longer holds dropped. */
function withPanelInfo(layout: Layout, catalog: PanelCatalog): Layout {
  const held = new Set(Object.values(layout.instances).map((i) => i.type));
  const info: Partial<Record<PanelId, PanelInfo>> = {};
  for (const type of held) {
    const registered = catalog.get(type);
    const owner = registered?.owner;
    const kept = layout.panelInfo[type];
    if (registered && owner) info[type] = { title: registered.title, plugin: owner.plugin, pluginTitle: owner.pluginTitle };
    else if (kept) info[type] = kept;
  }
  return { ...layout, panelInfo: info };
}

const even = (n: number) => Array.from({ length: n }, () => 1 / n);

/**
 * Drop empty groups and docks, empty detached windows and instances no group lists; keep every group's
 * active panel valid and fractions summing to 1.
 */
function normalize(layout: Layout): Layout {
  const docks = normalizeDocks(layout.docks);
  const windows = (layout.windows ?? []).map((w) => ({ ...w, docks: normalizeDocks(w.docks) })).filter((w) => w.docks.length > 0);
  const listed = new Set([...docks, ...windows.flatMap((w) => w.docks)].flatMap((d) => d.groups.flatMap((g) => g.panels)));
  const instances: Layout["instances"] = {};
  for (const [id, i] of Object.entries(layout.instances)) if (listed.has(id)) instances[id] = i;
  const out: Layout = { ...layout, version: 2, docks, instances };
  if (windows.length > 0) out.windows = windows;
  else delete out.windows;
  return out;
}

function normalizeDocks(list: readonly Dock[]): Dock[] {
  const docks: Dock[] = [];
  for (const d of list) {
    const kept = d.groups.map((g, i) => ({ g, f: d.fractions[i] ?? 0 })).filter(({ g }) => g.panels.length > 0);
    if (kept.length === 0) continue;
    const total = kept.reduce((s, k) => s + k.f, 0);
    const fractions = total > 0 ? kept.map((k) => k.f / total) : even(kept.length);
    const groups = kept.map(({ g }) => ({ ...g, active: g.panels.includes(g.active) ? g.active : g.panels[0] }));
    docks.push({ ...d, groups, fractions });
  }
  // The filling dock (whichever is last now) has no edge to collapse to.
  const last = docks.at(-1);
  if (last?.collapsed) docks[docks.length - 1] = withoutCollapsed(last);
  return docks;
}

function withoutCollapsed(d: Dock): Dock {
  const { collapsed: _collapsed, ...rest } = d;
  return rest;
}

function locate(layout: Layout, panel: PanelInstanceId): { dock: Dock; group: TabGroup } | null {
  for (const dock of allDocks(layout)) for (const group of dock.groups) if (group.panels.includes(panel)) return { dock, group };
  return null;
}

/** A structural fingerprint (ignores sizes, ids and which instance is which, only types), to detect moves that change nothing and layouts that match. */
export function layoutShape(layout: Layout): string {
  const docks = (list: Dock[]) => list.map((d) => [d.side, d.groups.map((g) => g.panels.map((id) => typeOf(layout, id)))]);
  return JSON.stringify([docks(layout.docks), ...(layout.windows ?? []).map((w) => docks(w.docks))]);
}

/** Instance-exact fingerprint: a move inside a group of two same-type instances does change the layout. */
function shape(layout: Layout): string {
  const docks = (list: Dock[]) => list.map((d) => [d.side, d.groups.map((g) => [...g.panels])]);
  return JSON.stringify([docks(layout.docks), ...(layout.windows ?? []).map((w) => docks(w.docks))]);
}

/**
 * Move `panel` (an instance) to `target`. Returns `layout` itself (unchanged, same object) when the target
 * doesn't exist or the move wouldn't change anything; otherwise a new layout. A group that gains
 * a split gets even shares in its dock, so panels in a zone stay uniform.
 */
export function movePanel(layout: Layout, panel: PanelInstanceId, target: DropTarget): Layout {
  const from = locate(layout, panel);
  if (!from) return layout;
  // A slot in the target group's current order; once the panel is taken out of its own group, later slots shift down one.
  let slot = target.kind === "tab" ? target.index : undefined;
  if (slot !== undefined && target.kind === "tab" && from.group.id === target.group && from.group.panels.indexOf(panel) < slot) slot--;
  // Work on a copy with the panel taken out (leaving an empty group in place, so indices hold).
  const next: Layout = structuredClone(layout);
  for (const d of allDocks(next)) for (const g of d.groups) g.panels = g.panels.filter((p) => p !== panel);

  if (target.kind === "tab") {
    const dock = allDocks(next).find((d) => d.groups.some((g) => g.id === target.group));
    const group = dock?.groups.find((g) => g.id === target.group);
    if (!group) return layout;
    group.panels.splice(slot === undefined ? group.panels.length : Math.max(0, Math.min(slot, group.panels.length)), 0, panel);
    group.active = panel;
    delete dock!.collapsed; // dropped onto a collapsed dock: open it to show the panel
  } else if (target.kind === "split") {
    const dock = next.docks.find((d) => d.id === target.dock);
    if (!dock) return layout;
    delete dock.collapsed;
    const index = Math.max(0, Math.min(target.index, dock.groups.length));
    dock.groups.splice(index, 0, { id: newId("g"), panels: [panel], active: panel });
    // Uniform with the other panels in the zone: every group that will remain gets an equal share.
    const remaining = dock.groups.filter((g) => g.panels.length > 0).length;
    dock.fractions = dock.groups.map((g) => (g.panels.length > 0 ? 1 / remaining : 0));
  } else {
    const dock: Dock = { id: newId("d"), side: target.side, size: DEFAULT_SIZE[target.side], groups: [{ id: newId("g"), panels: [panel], active: panel }], fractions: [1] };
    if (target.placement === "outer") next.docks.unshift(dock);
    else next.docks.splice(Math.max(0, next.docks.length - 1), 0, dock); // just outside the filling dock
  }

  const result = normalize(next);
  return shape(result) === shape(layout) ? layout : result;
}

/**
 * Show a panel: given an instance id, make it its group's visible tab; given a type, its first
 * instance, or a new one (beside its neighbour) when none is open. Expands a collapsed dock.
 */
export function activatePanel(layout: Layout, panel: PanelInstanceId | PanelId, catalog: PanelCatalog): Layout {
  const id = layout.instances[panel] ? panel : instancesOf(layout, panel)[0];
  if (id === undefined) return catalog.has(panel) ? addPanel(layout, panel, catalog).layout : layout;
  const from = locate(layout, id);
  if (!from || (from.group.active === id && !from.dock.collapsed)) return layout;
  const next = structuredClone(layout);
  const to = locate(next, id)!;
  to.group.active = id;
  delete to.dock.collapsed;
  return next;
}

/**
 * Open a new instance of `type`: in the group `groupId` when given (and it exists), else beside its
 * neighbour. It becomes its group's visible tab, and a collapsed dock expands. A single panel already
 * open is shown instead.
 */
export function addPanel(layout: Layout, type: PanelId, catalog: PanelCatalog, groupId?: string): { layout: Layout; id: PanelInstanceId } {
  const open = instancesOf(layout, type);
  if (open.length > 0 && isSinglePanel(catalog, type)) return { layout: activatePanel(layout, open[0], catalog), id: open[0] };
  const next = structuredClone(layout);
  const group = groupId !== undefined ? allDocks(next).flatMap((d) => d.groups).find((g) => g.id === groupId) : undefined;
  const id = insertInstance(next, type, catalog, group);
  const at = locate(next, id)!;
  at.group.active = id;
  delete at.dock.collapsed;
  return { layout: withPanelInfo(normalize(next), catalog), id };
}

/** Close a panel instance (never one whose type can't close, the Scene view). Returns `layout` itself when it isn't open or can't close. */
export function closePanel(layout: Layout, panel: PanelInstanceId, catalog: PanelCatalog): Layout {
  if (!locate(layout, panel) || !canClosePanel(catalog, typeOf(layout, panel))) return layout;
  const next = structuredClone(layout);
  for (const d of allDocks(next)) {
    for (const g of d.groups) {
      const at = g.panels.indexOf(panel);
      if (at < 0) continue;
      g.panels.splice(at, 1);
      // The neighbouring tab shows next, as browsers do.
      if (g.active === panel) g.active = g.panels[Math.min(at, g.panels.length - 1)] ?? "";
    }
  }
  return withPanelInfo(normalize(next), catalog);
}

/** Close every instance of the given types (a plugin's panels the user chose to remove). Returns `layout` itself when none is open. */
export function removePanelTypes(layout: Layout, types: readonly PanelId[], catalog: PanelCatalog): Layout {
  let next = layout;
  for (const id of Object.keys(layout.instances)) if (types.includes(typeOf(layout, id))) next = closePanel(next, id, catalog);
  return next;
}

// --- detached windows (ADR 0174) ------------------------------------------------------------------

/** The id the main window goes by inside a detached window's view (`windowView`). */
export const MAIN_WINDOW = "main";

/**
 * A detached window seen as a layout of its own: its docks as `docks`, and the main window's docks as
 * one of `windows` (id `MAIN_WINDOW`), so every function here (moving, closing, hit testing) works on
 * it unchanged. `fromWindowView` puts the result back. The main window's own view is the layout itself.
 */
export function windowView(layout: Layout, windowId: string): Layout | null {
  if (windowId === MAIN_WINDOW) return layout;
  const win = (layout.windows ?? []).find((w) => w.id === windowId);
  if (!win) return null;
  return { ...layout, docks: win.docks, windows: [{ id: MAIN_WINDOW, docks: layout.docks }, ...(layout.windows ?? []).filter((w) => w !== win)] };
}

/** Put a window's view (from `windowView`, then changed) back into the full layout. */
export function fromWindowView(view: Layout, windowId: string, before: Layout): Layout {
  if (windowId === MAIN_WINDOW) return view;
  const main = (view.windows ?? []).find((w) => w.id === MAIN_WINDOW);
  if (!main) return view;
  const win = (before.windows ?? []).find((w) => w.id === windowId);
  const others = (view.windows ?? []).filter((w) => w.id !== MAIN_WINDOW);
  const windows = [...others];
  // Keep the window's place in the list (its docks may be empty now: normalize drops it then).
  const at = (before.windows ?? []).findIndex((w) => w.id === windowId);
  windows.splice(Math.max(0, at), 0, { ...(win ?? { id: windowId }), docks: view.docks });
  return normalize({ ...view, docks: main.docks, windows });
}

/** Move `panel` into a new detached window of its own (at `bounds`). Returns the layout itself when its type can't be detached. */
export function detachPanel(layout: Layout, panel: PanelInstanceId, catalog: PanelCatalog, bounds?: LayoutWindow["bounds"]): { layout: Layout; windowId: string | null } {
  if (!locate(layout, panel) || !canDetach(catalog, typeOf(layout, panel))) return { layout, windowId: null };
  const next = structuredClone(layout);
  for (const d of allDocks(next)) for (const g of d.groups) g.panels = g.panels.filter((p) => p !== panel);
  const id = newId("w");
  const win: LayoutWindow = { id, docks: [{ id: newId("d"), side: "left", size: 0, groups: [{ id: newId("g"), panels: [panel], active: panel }], fractions: [1] }] };
  if (bounds) win.bounds = bounds;
  next.windows = [...(next.windows ?? []), win];
  return { layout: normalize(next), windowId: id };
}

/** Move `panel` into the window `windowId` (`MAIN_WINDOW` for the main one), as a tab of its first group. */
export function movePanelToWindow(layout: Layout, panel: PanelInstanceId, windowId: string, catalog: PanelCatalog): Layout {
  const view = windowView(layout, windowId);
  if (!view || !locate(layout, panel) || (windowId !== MAIN_WINDOW && !canDetach(catalog, typeOf(layout, panel)))) return layout;
  const group = view.docks.flatMap((d) => d.groups)[0];
  if (!group || group.panels.includes(panel)) return layout;
  return movePanel(layout, panel, { kind: "tab", group: group.id });
}

/** Close a detached window: its panels close with it, except one that can't be closed, which goes back to the main window. */
export function closeWindow(layout: Layout, windowId: string, catalog: PanelCatalog): Layout {
  const win = (layout.windows ?? []).find((w) => w.id === windowId);
  if (!win) return layout;
  const next: Layout = structuredClone({ ...layout, windows: (layout.windows ?? []).filter((w) => w !== win) });
  for (const id of win.docks.flatMap((d) => d.groups.flatMap((g) => g.panels))) {
    const type = typeOf(layout, id);
    if (!canClosePanel(catalog, type)) groupFor(next, type, catalog).panels.push(id);
  }
  return withPanelInfo(normalize(next), catalog);
}

/** Remember where a detached window is (to reopen it there). */
export function setWindowBounds(layout: Layout, windowId: string, bounds: NonNullable<LayoutWindow["bounds"]>): Layout {
  const win = (layout.windows ?? []).find((w) => w.id === windowId);
  if (!win || deepEqual(win.bounds, bounds)) return layout;
  return { ...layout, windows: (layout.windows ?? []).map((w) => (w.id === windowId ? { ...w, bounds } : w)) };
}

/** Set a dock's thickness (clamped later to fit, by `computeRects`). Resizing a collapsed dock expands it. */
export function resizeDock(layout: Layout, dockId: string, size: number): Layout {
  return { ...layout, docks: layout.docks.map((d) => (d.id === dockId ? { ...withoutCollapsed(d), size: Math.max(MIN_DOCK, Math.round(size)) } : d)) };
}

/** True if a dock can collapse: any but the filling (innermost) one. */
export function canCollapse(layout: Layout, dockId: string): boolean {
  const index = layout.docks.findIndex((d) => d.id === dockId);
  return index >= 0 && index < layout.docks.length - 1;
}

/** Collapse or expand a dock (the filling dock never collapses). Returns `layout` itself when nothing changes. */
function setDockCollapsed(layout: Layout, dockId: string, collapsed: boolean): Layout {
  const dock = layout.docks.find((d) => d.id === dockId);
  if (!dock || !!dock.collapsed === collapsed || (collapsed && !canCollapse(layout, dockId))) return layout;
  return { ...layout, docks: layout.docks.map((d) => (d.id === dockId ? (collapsed ? { ...d, collapsed: true } : withoutCollapsed(d)) : d)) };
}

/** Collapse an expanded dock, or expand a collapsed one. */
export function toggleDock(layout: Layout, dockId: string): Layout {
  const dock = layout.docks.find((d) => d.id === dockId);
  return dock ? setDockCollapsed(layout, dockId, !dock.collapsed) : layout;
}

/**
 * Move the boundary between groups `index` and `index + 1` of a dock by `delta` (a share of the
 * dock's length), keeping both groups at least `MIN_FRACTION`.
 */
export function resizeSplit(layout: Layout, dockId: string, index: number, delta: number): Layout {
  return {
    ...layout,
    docks: layout.docks.map((d) => {
      if (d.id !== dockId || index < 0 || index >= d.groups.length - 1) return d;
      const f = [...d.fractions];
      const pair = f[index] + f[index + 1];
      const a = Math.max(MIN_FRACTION, Math.min(pair - MIN_FRACTION, f[index] + delta));
      f[index] = a;
      f[index + 1] = pair - a;
      return { ...d, fractions: f };
    }),
  };
}

/**
 * Accept a saved layout only if it's well formed and lists each panel instance at most once;
 * otherwise null (the caller falls back to the default). Guards against stale or hand-edited
 * storage. Version-1 layouts (groups listing panel types) are migrated: one instance each.
 *
 * Panels whose type isn't in `catalog` (a plugin that is off or gone) are kept, shown as unavailable.
 * Panel types the layout hasn't seen (added to the editor after it was saved) are added as tabs
 * beside their neighbour (the Code panel: the Assets panel; the Worlds panel: the History panel; …)
 * or the group holding the Inspector, or the first group; types it has seen but doesn't hold were
 * closed and stay closed. A missing panel that can't be closed goes back regardless: the Scene view
 * (layouts from when it was fixed in the middle) gets a new innermost dock, filling the middle again.
 * The catalog's rules also hold for hand-edited files: a panel that can't be detached is dropped
 * from detached windows, and a single panel open twice keeps its first copy.
 */
export function parseLayout(value: unknown, catalog: PanelCatalog): Layout | null {
  try {
    const raw = structuredClone(value) as Omit<Partial<Layout>, "version"> & { version?: number; docks?: Dock[] };
    if (!raw || (raw.version !== 1 && raw.version !== 2) || !Array.isArray(raw.docks)) return null;
    const v1 = raw.version === 1;
    const seen: string[] = [];
    const windows = !v1 && Array.isArray(raw.windows) ? raw.windows.filter((w) => w && typeof w.id === "string" && Array.isArray(w.docks)) : [];
    for (const w of windows) if (w.bounds && !["x", "y", "w", "h"].every((k) => typeof (w.bounds as Record<string, unknown>)[k] === "number")) delete w.bounds;
    for (const d of [...raw.docks, ...windows.flatMap((w) => w.docks)]) {
      if (!d || !["left", "right", "bottom"].includes(d.side) || typeof d.size !== "number" || !Array.isArray(d.groups) || !Array.isArray(d.fractions)) return null;
      if (d.groups.length !== d.fractions.length || d.groups.length === 0) return null;
      if (d.collapsed !== undefined && typeof d.collapsed !== "boolean") delete (d as { collapsed?: unknown }).collapsed;
      d.fractions = savedShares(d.fractions);
      for (const g of d.groups) {
        if (!g || typeof g.id !== "string" || !Array.isArray(g.panels) || g.panels.length === 0) return null;
        for (const p of g.panels) if (typeof p !== "string" || seen.includes(p)) return null;
        seen.push(...g.panels);
      }
    }
    let l: Layout;
    if (v1) {
      // Every panel type a version-1 layout didn't hold was new (panels couldn't be closed then).
      l = fromTypes(raw.docks);
    } else {
      const instances = raw.instances && typeof raw.instances === "object" ? raw.instances : {};
      for (const id of seen) if (typeof instances[id]?.type !== "string") return null;
      const known = Array.isArray(raw.known) ? raw.known.filter((k): k is string => typeof k === "string") : [];
      const info = raw.panelInfo && typeof raw.panelInfo === "object" ? raw.panelInfo : {};
      l = { version: 2, docks: raw.docks, instances, known, panelInfo: info };
      if (windows.length > 0) l.windows = windows;
    }
    const first = normalize(l);
    const drop = (keep: (p: PanelInstanceId) => boolean, docks: readonly Dock[]) => {
      for (const d of docks) for (const g of d.groups) g.panels = g.panels.filter(keep);
    };
    // A panel that can't be detached (the Scene view) in a detached window (a hand-edited file) can't be: drop it there.
    drop((p) => canDetach(catalog, typeOf(first, p)), (first.windows ?? []).flatMap((w) => w.docks));
    // Two copies of a single panel (a hand-edited file): keep the first.
    const extras = new Set([...new Set(openTypes(first))].filter((t) => isSinglePanel(catalog, t)).flatMap((t) => instancesOf(first, t).slice(1)));
    drop((p) => !extras.has(p), allDocks(first));
    const result = normalize(first);
    // A panel that can't be closed is always there: one missing (the Scene view, in layouts from when it was
    // fixed in the middle) goes back, a filling one into a new innermost dock.
    for (const p of catalog.keys()) {
      if (canClosePanel(catalog, p) || instancesOf(result, p).length > 0) continue;
      insertInstance(result, p, catalog, panelDock(catalog, p) === "fill" ? addFillDock(result) : undefined);
    }
    const held = new Set(openTypes(result));
    const missing = [...catalog.keys()].filter((p) => !held.has(p) && !isOnDemand(catalog, p) && !result.known.includes(p));
    for (const p of missing) insertInstance(result, p, catalog);
    for (const p of [...catalog.keys(), ...held]) if (!result.known.includes(p)) result.known.push(p);
    return withPanelInfo(withDrawableSizes(normalize(result)), catalog);
  } catch {
    return null;
  }
}

/**
 * A saved dock's group shares, each one positive (ADR 0634): a share that isn't a finite positive number (0, negative,
 * a string or null in a hand-edited or merged file) would draw its group with no room, or none of them, so it gets
 * `MIN_FRACTION`, and the shares are scaled to sum to 1. Shares the editor wrote come back as they were.
 */
function savedShares(raw: readonly unknown[]): number[] {
  const finite = raw.map((f) => (typeof f === "number" && Number.isFinite(f) && f > 0 ? f : 0));
  const total = finite.reduce((s, f) => s + f, 0);
  if (total <= 0) return even(raw.length);
  const lifted = finite.map((f) => Math.max(f / total, Math.min(MIN_FRACTION, 1 / raw.length)));
  const sum = lifted.reduce((s, f) => s + f, 0);
  return lifted.map((f) => f / sum);
}

/** Every dock but each window's filling one at least `MIN_DOCK` thick, as `resizeDock` keeps it (ADR 0634): a saved size of 0 or less drew it as nothing. */
function withDrawableSizes(layout: Layout): Layout {
  const fix = (docks: Dock[]) => docks.map((d, i) => (i < docks.length - 1 && !(d.size >= MIN_DOCK) ? { ...d, size: MIN_DOCK } : d));
  const out: Layout = { ...layout, docks: fix(layout.docks) };
  if (layout.windows) out.windows = layout.windows.map((w) => ({ ...w, docks: fix(w.docks) }));
  return out;
}

// --- geometry -----------------------------------------------------------------------------------

export interface GroupRect {
  group: TabGroup;
  rect: Rect;
  header: Rect;
}

export interface DockRect {
  dock: Dock;
  rect: Rect;
  /** Drawn as a strip one header thick (its groups' rects are all header). */
  collapsed: boolean;
  groups: GroupRect[];
  /** The dock's resize handle, on its inner edge; null for the filling dock, which has no size of its own. */
  handle: Rect | null;
  /** Handles between consecutive groups (index i sits between group i and i + 1). */
  splits: Rect[];
}

export interface Geometry {
  bounds: Rect;
  docks: DockRect[];
  /** The filling (innermost) dock's area. */
  fill: Rect;
}

const HANDLE = 6;

/**
 * Lay the docks out in `bounds`, outermost first; the last fills what's left. Other docks' sizes
 * are clamped so it keeps at least `MIN_FILL` (the stored size is kept; only the drawn size
 * shrinks).
 */
export function computeGeometry(layout: Layout, bounds: Rect, headerHeight = HEADER_HEIGHT): Geometry {
  let free: Rect = { ...bounds };
  const docks: DockRect[] = [];
  layout.docks.forEach((dock, index) => {
    const horizontal = dock.side === "bottom";
    const filling = index === layout.docks.length - 1;
    const collapsed = !filling && !!dock.collapsed;
    const room = horizontal ? free.h - MIN_FILL.h : free.w - MIN_FILL.w;
    const size = Math.max(0, Math.min(collapsed ? headerHeight : dock.size, room));
    let rect: Rect;
    let handle: Rect | null;
    if (filling) {
      rect = { ...free };
      handle = null;
    } else if (dock.side === "left") {
      rect = { x: free.x, y: free.y, w: size, h: free.h };
      handle = { x: rect.x + size - HANDLE / 2, y: rect.y, w: HANDLE, h: rect.h };
      free = { x: free.x + size, y: free.y, w: free.w - size, h: free.h };
    } else if (dock.side === "right") {
      rect = { x: free.x + free.w - size, y: free.y, w: size, h: free.h };
      handle = { x: rect.x - HANDLE / 2, y: rect.y, w: HANDLE, h: rect.h };
      free = { x: free.x, y: free.y, w: free.w - size, h: free.h };
    } else {
      rect = { x: free.x, y: free.y + free.h - size, w: free.w, h: size };
      handle = { x: rect.x, y: rect.y - HANDLE / 2, w: rect.w, h: HANDLE };
      free = { x: free.x, y: free.y, w: free.w, h: free.h - size };
    }
    const groups: GroupRect[] = [];
    const splits: Rect[] = [];
    let offset = 0;
    dock.groups.forEach((group, i) => {
      const share = dock.fractions[i];
      const g: Rect = horizontal
        ? { x: rect.x + offset * rect.w, y: rect.y, w: share * rect.w, h: rect.h }
        : { x: rect.x, y: rect.y + offset * rect.h, w: rect.w, h: share * rect.h };
      groups.push({ group, rect: g, header: collapsed ? { ...g } : { x: g.x, y: g.y, w: g.w, h: Math.min(headerHeight, g.h) } });
      offset += share;
      if (i < dock.groups.length - 1) {
        splits.push(horizontal ? { x: g.x + g.w - HANDLE / 2, y: g.y, w: HANDLE, h: g.h } : { x: g.x, y: g.y + g.h - HANDLE / 2, w: g.w, h: HANDLE });
      }
    });
    docks.push({ dock, rect, collapsed, groups, handle, splits: collapsed ? [] : splits });
  });
  return { bounds, docks, fill: docks.at(-1)?.rect ?? free };
}

const inside = (r: Rect, x: number, y: number) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;

export interface DropHit {
  target: DropTarget;
  /** Where the panel would appear: the area to highlight while dragging. Absent when the insertion mark alone shows it (reordering a group's own tabs). */
  preview?: Rect;
  /** Joining or reordering a header's tabs at a position (ADR 0381): the thin mark between the tabs where it goes. */
  insert?: Rect;
}

/** One tab as a header draws it (ADR 0381): its panel and where it starts and ends along the header, in layout coordinates. */
export interface TabSpan {
  panel: PanelInstanceId;
  start: number;
  end: number;
}

/** Width of the insertion mark between tabs. */
const INSERT_MARK = 2;

/**
 * Where a pointer at `x` along a header would insert among its drawn tabs `spans` (in order, the hidden ones left
 * out): before the first tab whose middle is past it, else after the last. Returns the slot in `panels` (the group's
 * whole tab order) and where along the header the mark goes; null when no drawn tab belongs to the group.
 */
function tabSlot(panels: readonly PanelInstanceId[], spans: readonly TabSpan[], x: number): { index: number; at: number } | null {
  const shown = spans.filter((s) => panels.includes(s.panel));
  if (shown.length === 0) return null;
  const before = shown.find((s) => x < (s.start + s.end) / 2);
  if (before) return { index: panels.indexOf(before.panel), at: before.start };
  const last = shown[shown.length - 1];
  return { index: panels.indexOf(last.panel) + 1, at: last.end };
}

/**
 * The drop target under a pointer while dragging `panel`, or null for an invalid spot (the top
 * edge, outside the layout, where it already is). In order of priority: a group's header
 * (join as a tab, or reorder its own group's tabs), the layout's outer edge (new outermost dock, full height or width), the filling
 * dock's edge (a new dock just outside it), inside a dock (split it evenly at that position).
 *
 * `tabs` gives each expanded group's drawn tabs by group id (ADR 0381): with them, a header target carries the slot
 * the pointer is at and the insertion mark, and the panel's own header reorders it; without them (or over a collapsed
 * strip) the panel goes last in the group.
 */
export function hitTest(layout: Layout, geo: Geometry, panel: PanelInstanceId, x: number, y: number, tabs?: Readonly<Record<string, readonly TabSpan[]>>): DropHit | null {
  const b = geo.bounds;
  if (!inside(b, x, y)) return null;

  for (const d of geo.docks) {
    for (const g of d.groups) {
      if (inside(g.header, x, y)) {
        if (g.group.panels.length === 1 && g.group.panels[0] === panel) return null; // onto itself
        const spans = d.collapsed ? undefined : tabs?.[g.group.id];
        const slot = spans && tabSlot(g.group.panels, spans, x);
        if (!slot) return { target: { kind: "tab", group: g.group.id }, preview: g.rect };
        const own = g.group.panels.includes(panel);
        const target: DropTarget = { kind: "tab", group: g.group.id, index: slot.index };
        if (movePanel(layout, panel, target) === layout) return null; // where it already is
        const insert: Rect = { x: slot.at - INSERT_MARK / 2, y: g.header.y, w: INSERT_MARK, h: g.header.h };
        return own ? { target, insert } : { target, preview: g.rect, insert };
      }
    }
  }

  const band = (side: Side, outer: boolean): DropHit => {
    const area = outer ? b : geo.fill;
    const size = Math.min(DEFAULT_SIZE[side], side === "bottom" ? area.h / 2 : area.w / 2);
    const preview: Rect =
      side === "left" ? { x: area.x, y: area.y, w: size, h: area.h }
      : side === "right" ? { x: area.x + area.w - size, y: area.y, w: size, h: area.h }
      : { x: area.x, y: area.y + area.h - size, w: area.w, h: size };
    return { target: { kind: "edge", side, placement: outer ? "outer" : "inner" }, preview };
  };
  if (x < b.x + EDGE_BAND) return band("left", true);
  if (x >= b.x + b.w - EDGE_BAND) return band("right", true);
  if (y >= b.y + b.h - EDGE_BAND) return band("bottom", true);

  const c = geo.fill;
  if (inside(c, x, y)) {
    if (x < c.x + EDGE_BAND) return band("left", false);
    if (x >= c.x + c.w - EDGE_BAND) return band("right", false);
    if (y >= c.y + c.h - EDGE_BAND) return band("bottom", false);
  }

  for (const d of geo.docks) {
    if (!inside(d.rect, x, y)) continue;
    const horizontal = d.dock.side === "bottom";
    const along = horizontal ? (x - d.rect.x) / d.rect.w : (y - d.rect.y) / d.rect.h;
    // Insert before the group under the pointer if in its first half, else after it.
    let index = d.groups.length;
    let acc = 0;
    for (let i = 0; i < d.groups.length; i++) {
      const f = d.dock.fractions[i];
      if (along < acc + f / 2) { index = i; break; }
      if (along < acc + f) { index = i + 1; break; }
      acc += f;
    }
    // Moving within its own group/dock to where it already is: no change.
    const target: DropTarget = { kind: "split", dock: d.dock.id, index };
    if (movePanel(layout, panel, target) === layout) return null;
    // If the panel's own group (holding only it) is in this dock, it vacates its slot.
    const own = d.groups.findIndex((g) => g.group.panels.length === 1 && g.group.panels[0] === panel);
    const slots = d.groups.length + 1 - (own >= 0 ? 1 : 0);
    const slot = Math.min(own >= 0 && own < index ? index - 1 : index, slots - 1);
    const preview: Rect = horizontal
      ? { x: d.rect.x + (slot * d.rect.w) / slots, y: d.rect.y, w: d.rect.w / slots, h: d.rect.h }
      : { x: d.rect.x, y: d.rect.y + (slot * d.rect.h) / slots, w: d.rect.w, h: d.rect.h / slots };
    return { target, preview };
  }
  return null;
}

// --- tab overflow -------------------------------------------------------------------------------

/** How far tabs may shrink (a share of their natural size) before some go behind the overflow button. */
const TAB_MIN_SHRINK = 0.88;
/** Room the overflow button ("» N") takes at the end of a header. */
const OVERFLOW_BUTTON = 40;

export interface TabFit {
  /** Indices of the tabs shown, in their order. */
  visible: number[];
  /** Indices of the tabs behind the overflow button, in their order. */
  hidden: number[];
  /** How much the shown tabs are scaled to fit (1 = natural size, never above 1). */
  scale: number;
}

/**
 * Which tabs fit a header `available` long, given their natural lengths. They shrink at most to
 * `minShrink` of their size; past that, tabs go behind an overflow button (`moreSize` long). The
 * active tab always shows; the others fill the room left in order, so picking a hidden tab swaps it
 * in for the last one shown.
 */
export function fitTabs(sizes: readonly number[], available: number, activeIndex: number, minShrink = TAB_MIN_SHRINK, moreSize = OVERFLOW_BUTTON): TabFit {
  const all = sizes.map((_, i) => i);
  const total = sizes.reduce((s, w) => s + w, 0);
  if (total <= available) return { visible: all, hidden: [], scale: 1 };
  // Never below `minShrink`: a tab with no room at all stays its (slightly shrunk) size and is clipped, rather than vanishing.
  if (sizes.length <= 1 || total * minShrink <= available) return { visible: all, hidden: [], scale: total > 0 ? Math.max(minShrink, available / total) : 1 };
  const room = Math.max(0, available - moreSize);
  const active = activeIndex >= 0 && activeIndex < sizes.length ? activeIndex : 0;
  const chosen = new Set([active]);
  let used = sizes[active];
  for (const i of all) {
    if (i === active) continue;
    if ((used + sizes[i]) * minShrink > room) break;
    chosen.add(i);
    used += sizes[i];
  }
  const visible = all.filter((i) => chosen.has(i));
  return { visible, hidden: all.filter((i) => !chosen.has(i)), scale: used > 0 ? Math.max(minShrink, Math.min(1, room / used)) : 1 };
}
