/**
 * The renderer-neutral UI core (ADR 0076): mirrors a World's UI components into a layout tree (Taffy, ADR 0434), lays it
 * out, routes the pointer and keyboard to UI before game scripts run, and takes input fields' typing
 * through the text entry it's given (ADR 0449: `textEntry.ts`; hidden DOM elements by default, `domTextEntry.ts`). A backend's drawing layer draws what `canvases()` and `elements()`
 * report, including each text element's resolved text run (ADR 0271), which is what it measured.
 * What each element kind is comes from `elementKinds.ts`. Nothing here is public API (ADR 0010).
 *
 * ADR 0515: this class composes the core's parts, each behind a small interface: the entry tree (`coreTree.ts`), layout
 * properties (`coreProperties.ts`), text measuring (`coreText.ts`), reading the layout (`corePlacement.ts`, with scroll
 * state from `coreScroll.ts`), the published results (`coreResults.ts`), hit-testing (`coreHitTest.ts`), editable text
 * (`coreEditing.ts`) and pointer and keyboard routing (`corePointer.ts`); the entry shapes are `coreEntries.ts`'s.
 *
 * The layout engine loads asynchronously (WebAssembly): the constructor starts the load and `sync` lays nothing
 * out until it's ready (`await core.ready` to wait). Without a `document` (Node) the default text entry makes no
 * boxes, so nothing types; routing and layout work all the same.
 */
import { LayoutTree, layoutEngineLoaded, loadLayoutEngine } from "./taffy/layoutTree";
import type { World } from "../core/World";
import { devices, type InputClaim, type PointerFrame } from "../input/devices";
import type { UICanvas, UIComponentType, UIInputField } from "./components";
import { uiInteractions } from "./interactions";
import type { UICoreHost, UICoreLike, UICoreOptions, UICorners, UILaidOutCanvas, UILaidOutElement, UIPickRay } from "./uiCoreTypes";
import { uiResnap, advanceUIScrolling, type UIScrollable } from "./scrolling";
import { UITextEntryBridge } from "./textEntry";
import { domTextEntry } from "./domTextEntry";
import type { UICoreDriver, UIElementPaint } from "./draw/contract";
import { paintOf } from "./drawPaint";
import type { Entry } from "./coreEntries";
import { UIEntryTree } from "./coreTree";
import { applyCanvas, applyProperties } from "./coreProperties";
import { UITextMeasure } from "./coreText";
import { UILayoutReader } from "./corePlacement";
import type { ScrollSettle } from "./coreScroll";
import { UILaidOut } from "./coreResults";
import { UIHitTester } from "./coreHitTest";
import { UIEditableText } from "./coreEditing";
import { UIPointerRouter } from "./corePointer";
import { onceWarner } from "../core/onceWarnings";
import { wholeOrder } from "../core/wholeOrder";
import { lastUIChange } from "./fieldChanges";
import { fontEpoch } from "./fonts";
import { Locale } from "../localisation/Locale";
import type { CanvasEntry } from "./coreEntries";

/** ADR 0667: a number per World a core has synced, so a core synced with another World lays everything out. */
const worldIds = new WeakMap<World, number>();
let worldCount = 0;
function worldIdOf(world: World): number {
  let id = worldIds.get(world);
  if (id === undefined) worldIds.set(world, (id = ++worldCount));
  return id;
}

export { canvasScale, uiLength } from "./layout";

export class UICore implements UICoreLike, UICoreDriver<UIComponentType, UICanvas> {
  /** Resolves when the layout engine has loaded. */
  readonly ready: Promise<void>;

  /** ADR 0434: the core's layout tree (every canvas, select list and inline atom is a root in it), once the engine has loaded. */
  private tree: LayoutTree | null = null;
  private interactiveMode: boolean;
  private readonly passive: boolean;
  /** In `relayout` (a mid-frame layout read): layout only. */
  private relayingOut = false;
  private readonly warnOnce = onceWarner({ prefix: "[myco] " });
  private world: World | null = null;
  private width = 0;
  private height = 0;
  /** The left button was down or held at the last routing (a press on the canvas takes DOM focus first). */
  private pointerHeld = false;
  private disposed = false;
  private readonly removeHook: () => void;

  private readonly entries: UIEntryTree;
  private readonly text: UITextMeasure;
  private readonly reader: UILayoutReader;
  private readonly laidOut = new UILaidOut();
  private readonly hits: UIHitTester;
  /** ADR 0429: the editable text being edited. */
  private readonly editing: UIEditableText;
  private readonly router: UIPointerRouter;
  /** Typing (ADR 0449): the text entry's boxes, shared by whichever field (or editable text) is focused. */
  private readonly typing: UITextEntryBridge;

  /** Whether clicks press buttons and focus fields (false: the editor's scene view, where they select; ADR 0129). */
  setInteractive(on: boolean): void {
    this.interactiveMode = on;
  }

  constructor(options: UICoreOptions = {}) {
    this.interactiveMode = options.interactive ?? true;
    const host: UICoreHost = options.host ?? {};
    this.passive = options.passive ?? false;
    const live = (c: UIComponentType) => this.entries.entries.has(c);
    this.text = new UITextMeasure(host, (c) => this.entries.entries.get(c)?.atomSize ?? null);
    this.entries = new UIEntryTree({ measure: (entry, input) => this.text.measureNode(entry, input), passive: this.passive, warnOnce: (key, message) => this.warnOnce(key, message) });
    this.reader = new UILayoutReader({ text: this.text, entryOf: (c) => this.entries.entries.get(c), settle: this.passive ? null : this.settle });
    this.hits = new UIHitTester({ laidOut: this.laidOut, canvases: this.entries.canvases, live, host });
    this.editing = new UIEditableText(this.text.runWidth, live, () => this.typing.stopEditing());
    this.router = new UIPointerRouter({ core: this, entries: this.entries.entries, hits: this.hits, editing: this.editing });
    this.typing = new UITextEntryBridge(options.textEntry ?? domTextEntry(), {
      world: () => this.world,
      pointerHeld: () => this.pointerHeld,
      editing: () => this.editing.state,
      endEditing: () => this.editing.end(),
    });
    this.removeHook = this.passive ? () => undefined : devices.addRouter((pointer) => this.route(pointer));
    // With the layout engine loaded already (another core loaded it), lay out from the first sync: a World that
    // syncs only when something changes (the editor's) may not sync again for a while.
    if (layoutEngineLoaded()) this.useLayout();
    this.ready = layoutEngineLoaded() ? Promise.resolve() : loadLayoutEngine().then(() => this.useLayout());
  }

  private useLayout(): void {
    if (this.disposed || this.tree) return;
    this.tree = new LayoutTree(); // boxes aren't rounded: they are exact in UI pixels
  }

  /** ADR 0432: a scroller snaps again after a layout change (the routing core), unless a drag or thumb holds it. */
  private readonly settle: ScrollSettle = (e, base, x, y) => {
    if (this.world && !this.router.holdsScroll(e)) return uiResnap(this.world, e.comp as UIScrollable, base, x, y);
    return { x, y };
  };

  get layoutVersion(): number {
    return this.laidOut.version;
  }

  get hasScreenUI(): boolean {
    return this.laidOut.screens.length > 0;
  }

  canvases(): readonly UILaidOutCanvas[] {
    return this.laidOut.canvases;
  }

  /** The drawing canvas's size in CSS pixels at the last `sync`. */
  get viewport(): { readonly width: number; readonly height: number } {
    return { width: this.width, height: this.height };
  }

  elements(): readonly UILaidOutElement[] {
    return this.laidOut.elements;
  }

  /** Lay the last synced World's UI out again now, at the last size (the UI host reading geometry mid-frame, ADR 0423). */
  relayout(): void {
    if (!this.world || this.disposed) return;
    // Layout only: scrolling moves on, and `scroll`/`scrollend` are noted, once a frame, in the frame's own sync (ADR 0427).
    this.relayingOut = true;
    try {
      this.sync(this.world, this.width, this.height);
    } finally {
      this.relayingOut = false;
    }
  }

  /** ADR 0505: what an element from the last sync looks like now, as a drawing backend draws it. */
  paintOf(el: UILaidOutElement): UIElementPaint {
    return paintOf(el);
  }

  /** The caret index in a focused input field's text, or null when it isn't the one being typed in. */
  caretOf(c: UIInputField): number | null {
    return this.typing.caretOf(c);
  }

  /** ADR 0432: the selection (`[start, end)`) in the input field being typed in, or null when it isn't the one or nothing is selected. */
  selectionOf(c: UIInputField): readonly [number, number] | null {
    return this.typing.selectionOf(c);
  }

  rectOf(c: UIComponentType): { x: number; y: number; width: number; height: number } | null {
    const entry = this.entries.entries.get(c);
    const canvas = entry?.canvas;
    if (!entry || !canvas || canvas.comp.mode !== "screen" || !this.tree) return null;
    const s = canvas.scale;
    const b = entry.box;
    return { x: b.x * s, y: b.y * s, width: b.width * s, height: b.height * s };
  }

  // --- Sync -----------------------------------------------------------------------------------

  sync(world: World, width: number, height: number, deltaSeconds = 0): void {
    const tree = this.tree;
    if (this.disposed || !tree) return;
    this.world = world;
    // ADR 0427: smooth scrolls and momentum move on before layout reads the offsets (the routing core only).
    if (!this.passive && !this.relayingOut) advanceUIScrolling(world, deltaSeconds);
    // The layout scripts' scrolling reads (ADR 0427) and navigation search: the routing core's, from its first layout.
    if (!this.passive && this.interactiveMode && world._takesInput) uiInteractions(world).layout = this;
    this.width = width;
    this.height = height;

    // ADR 0667: what changed since the last sync decides the work. Field changes are stamped on their components
    // (`fieldChanges.ts`); anything else that reaches layout (the tree's shape, the size, fonts, the language's direction,
    // another World) lays everything out again, as before.
    const since = this.syncedAt;
    const now = lastUIChange();
    const shape = this.shapeOf(world);
    let whole = shape !== this.shapeSeen;
    // The World's structure moves for any node (a projectile spawned, a splash destroyed): lay everything out only when
    // the UI's own tree, or which of its elements are active, changed.
    if (!whole && world.structureVersion !== this.structureSeen) whole = this.entries.rebuild(world, tree, (c) => this.release(c)) || this.activityChanged();
    this.structureSeen = world.structureVersion;
    this.syncedAt = now;
    const changed = whole ? null : this.changesSince(since);
    let canvases = this.sortedCanvases();
    if (whole || changed!.layout.size) canvases = this.layOut(world, tree, whole ? null : changed!.layout);
    else {
      // Nothing laid out moved: rebuild texts' runs when something was repainted (a run carries its colours), and lay
      // out after all if one must be measured again; else place the subtrees whose placement changed, from where they were.
      let remeasure = false;
      if (changed!.paint) for (const entry of this.entries.entries.values()) if (entry.canvas && entry.run && entry.kind !== "canvas" && !(entry.inlineIn && !entry.atomOf)) remeasure = this.text.updateRun(entry) || remeasure;
      if (remeasure) canvases = this.layOut(world, tree, null);
      else if (changed!.place.size) {
        for (const canvas of canvases) {
          applyCanvas(canvas, this.width, this.height);
          this.reader.replace(canvas, tree, (e) => changed!.place.has(e));
        }
      }
    }
    if (whole) this.activityChanged(); // what's active now, for the next structure check
    // The shape as laid out (a first layout finds the canvases whose sizes it includes).
    this.shapeSeen = whole ? this.shapeOf(world) : shape;
    this.laidOut.publish(world, canvases, (e) => this.editing.shownOn(e));
    if (!this.passive && !this.relayingOut) this.router.noteScrolls(world, this.entries.canvases.values());
    this.syncTyping();
  }

  /** Lay the canvases out: `dirty` elements' properties (with their subtrees), or every element's when null; texts' runs; layout; reading it. */
  private layOut(world: World, tree: LayoutTree, dirty: ReadonlySet<Entry> | null): CanvasEntry[] {
    // The tree: each canvas's descendants in node order; elements outside a canvas aren't laid out.
    this.entries.rebuild(world, tree, (c) => this.release(c));
    const canvases = this.sortedCanvases();
    // Properties and layout. ADR 0667: only changed elements' properties, and their descendants' (direction, a
    // scroller's axis and other values children read from their parents); new ones have none applied yet.
    // ADR 0432: an atomic inline box is laid out (it's a run of its text only by its size).
    for (const entry of this.entries.entries.values()) {
      if (!entry.canvas || (entry.inlineIn && !entry.atomOf)) continue;
      if (!dirty || dirty.has(entry) || entry.applied.length === 0) applyProperties(entry);
      if (entry.kind !== "canvas" && entry.run) this.text.updateRun(entry);
    }
    this.reader.layoutAtoms(tree, this.entries.entries.values());
    for (const canvas of canvases) {
      applyCanvas(canvas, this.width, this.height);
      // `calc()` mixing % and px (ADR 0422 wave 5) resolves in the layout engine, against this layout's sizes (0434).
      tree.compute(canvas.node, canvas.width, canvas.height);
      this.reader.readLayout(canvas, tree);
    }
    return canvases;
  }

  /** The canvases in whole sorting order (ADR 0662), as Unity's Canvas.sortingOrder: 1.2 and 1.4 tie, and a tie keeps their order. */
  private sortedCanvases(): CanvasEntry[] {
    return [...this.entries.canvases.values()].sort((a, b) => wholeOrder(a.comp.sortOrder) - wholeOrder(b.comp.sortOrder));
  }

  /**
   * ADR 0667: the elements stamped with a change since `since`: those to lay out (with their subtrees), those to place
   * again (an inline run's text, which places its runs), and whether anything was repainted. A canvas's own change lays
   * out its subtree.
   */
  private changesSince(since: number): { layout: Set<Entry>; place: Set<Entry>; paint: boolean } {
    const layout = new Set<Entry>();
    const place = new Set<Entry>();
    let paint = false;
    if (lastUIChange() === since) return { layout, place, paint };
    const addTree = (e: Entry) => {
      if (layout.has(e)) return;
      layout.add(e);
      for (const c of e.children) addTree(c);
      for (const a of e.atoms ?? []) addTree(a);
    };
    for (const entry of this.entries.entries.values()) {
      const c = entry.comp;
      if (c._layoutChanged > since) {
        // An inline run's change reaches layout through its text's run (rebuilt every layout).
        addTree(entry);
        if (entry.inlineIn) layout.add(entry.inlineIn);
      }
      if (c._placeChanged > since) {
        let at: Entry = entry;
        while (at.inlineIn) at = at.inlineIn;
        place.add(at);
      }
      if (c._paintChanged > since) paint = true;
    }
    return { layout, place, paint };
  }

  /**
   * ADR 0667: what reaches layout besides fields and the UI's own tree (checked when the World's structure moves): the
   * World, the drawing canvas's size, fonts arriving, the language's text direction and the canvases' design sizes. A
   * change of any lays everything out.
   */
  private shapeOf(world: World): string {
    // A canvas's design size is a vector a script may change in place (`referenceResolution.x = …`), which no write sees.
    let canvases = "";
    for (const c of this.entries.canvases.keys()) canvases += `|${c.referenceResolution.x},${c.referenceResolution.y}`;
    return `${worldIdOf(world)}|${this.width}x${this.height}|${fontEpoch()}|${Locale.direction}${canvases}`;
  }

  /** ADR 0667: the change count at the last sync, the shape (`shapeOf`) and the World's structure version then. */
  private syncedAt = -1;
  private shapeSeen = "";
  private structureSeen = -1;

  /** ADR 0667: whether any element became active or inactive (enabled, its node shown or hidden) since the last check. */
  private activityChanged(): boolean {
    let changed = false;
    for (const entry of this.entries.entries.values()) {
      const active = entry.comp.isActiveAndEnabled;
      if (entry.active === active) continue;
      entry.active = active;
      changed = true;
    }
    return changed;
  }

  /** Forget a removed component. */
  release(c: UIComponentType): void {
    const held = this.entries.entries.get(c);
    if (held) this.router.forget(held); // before its tree links go: hover moves to its parent
    const entry = this.entries.remove(c);
    if (!entry) return;
    this.shapeSeen = ""; // ADR 0667: the next sync mirrors the World again (a live component comes back)
    this.typing.release(c);
    if (this.editing.state?.entry === entry) this.editing.end();
  }

  dispose(): void {
    if (this.disposed) return;
    this.removeHook();
    if (this.world && uiInteractions(this.world).layout === this) uiInteractions(this.world).layout = null;
    for (const c of [...this.entries.entries.keys()]) this.release(c);
    this.editing.state = null;
    this.typing.dispose();
    this.tree?.free();
    this.tree = null;
    this.disposed = true;
    this.laidOut.clear();
  }

  // --- Typing ---------------------------------------------------------------------------------

  /** The input field that should have the keyboard now: typing, laid out and visible. */
  private wantedField(): Entry | null {
    for (const e of this.entries.entries.values()) {
      if ((e.kind !== "input" && e.kind !== "textarea") || !e.canvas) continue;
      const c = e.comp as UIInputField;
      if (c.typing && e.box.visible) return e;
    }
    return null;
  }

  /** Mirror typing into the text entry's box (ADR 0449): the editable text being edited, else the field that should type. */
  private syncTyping(): void {
    if (this.passive) return;
    this.editing.check();
    const want = this.editing.state ? null : this.wantedField();
    this.typing.sync(want ? { field: want.comp as UIInputField, multiline: want.kind === "textarea", direction: want.run?.direction ?? "ltr" } : null, this.editing.state);
  }

  // --- Pointer routing ------------------------------------------------------------------------

  /** The routing step (ADR 0069, 0310, 0426), run in the device snapshot before any World steps (`corePointer.ts`). */
  private route(raw: PointerFrame): InputClaim | void {
    this.pointerHeld = raw.down(0) || raw.held(0);
    const world = this.world;
    const keys = this.typing.takeKeys();
    if (this.disposed || !world) return;
    return this.router.route(raw, world, keys, this.interactiveMode);
  }

  // --- Editor queries -------------------------------------------------------------------------

  /**
   * Editor (ADR 0077 wave B): every drawn element under a canvas CSS point, not only interactive ones,
   * topmost first: screen canvases from the highest `sortOrder` (each canvas's elements from the last
   * drawn), then world canvases nearest first. Canvases themselves aren't listed. `ray` is the view's
   * ray under the point for world canvases (the editor passes its scene camera's); without it the
   * host's view camera makes one.
   */
  pickAll(x: number, y: number, ray?: UIPickRay | null): UIComponentType[] {
    return this.hits.pickAll(x, y, ray);
  }

  /**
   * Editor (ADR 0117): the canvases a click selects, topmost first. A world canvas is a plane in the
   * scene: its whole rectangle counts (nearest first). A screen canvas covers the view, so only a strip
   * `edge` CSS pixels wide along the inside of its frame counts; a click on its bare interior never
   * selects it (that click deselects). Screen canvases come before world ones, highest `sortOrder` first.
   */
  pickCanvases(x: number, y: number, ray?: UIPickRay | null, edge = 8): UICanvas[] {
    return this.hits.pickCanvases(x, y, ray, edge);
  }

  /**
   * Editor (ADR 0077 wave B): an element's box corners (top-left, top-right, bottom-right,
   * bottom-left) from the last layout: canvas CSS pixels `[x, y]` on a screen canvas, world points
   * `[x, y, z]` on a world canvas, with the box's size in UI pixels. Null when it isn't laid out. `clip` has the
   * corners of the part that's drawn when an `overflow: hidden` ancestor clips it (ADR 0422).
   */
  cornersOf(c: UIComponentType): UICorners | null {
    const entry = this.entries.entries.get(c);
    if (!entry || !this.tree) return null;
    return this.hits.cornersOf(entry);
  }
}
