/**
 * ADR 0515: the UI core's mirror of a World's UI components: one entry (and layout node) per laid-out component, and
 * each canvas's layout tree attached as its nodes nest (texts' inline runs and atomic inline boxes aside, ADR 0429 and
 * 0432). Not public API.
 */
import type { LayoutTree, MeasureInput } from "./taffy/layoutTree";
import type { World } from "../core/World";
import type { GameObject } from "../core/GameObject";
import { UICanvas, UIImage, UIText, type UIComponentType } from "./components";
import { rememberDefaults } from "./formControls";
import { UI_KIND_TYPES, isInlineAtom, isLeafKind, textRunOf, uiKindOf } from "./elementKinds";
import { fontEpoch } from "./fonts";
import { NO_PLACE, holder, type CanvasEntry, type Entry, type MeasuredText } from "./coreEntries";

/** What a sync's walk of a canvas's nodes carries. */
interface CollectWalk {
  readonly canvas: CanvasEntry;
  readonly byNode: Map<number, UIComponentType>;
  readonly placed: Set<Entry>;
  readonly desired: Map<Entry, Entry[]>;
}

/** What the tree needs from the core. */
export interface EntryTreeParts {
  /** A measured leaf's size (a text-bearing element's node measures through it). */
  readonly measure: (entry: Entry, input: MeasureInput) => MeasuredText;
  /** A passive core (the editor's second view) doesn't note controls' defaults. */
  readonly passive: boolean;
  readonly warnOnce: (key: string, message: string) => void;
}

export class UIEntryTree {
  readonly entries = new Map<UIComponentType, Entry>();
  readonly canvases = new Map<UICanvas, CanvasEntry>();

  constructor(private readonly parts: EntryTreeParts) {}

  /**
   * Mirror the World's UI components, one per node (the first wins), into entries (`release` forgets the rest) and attach
   * each canvas's descendants in node order; elements outside a canvas aren't laid out.
   */
  rebuild(world: World, tree: LayoutTree, release: (c: UIComponentType) => void): boolean {
    // ADR 0667: whether the UI's own tree changed (elements made, released, attached elsewhere, moved among siblings, or
    // into or out of a canvas or a text's runs), for a core that saw the World's structure move and must know if it was the UI's.
    const count = this.entries.size;
    const before = new Map<Entry, readonly [CanvasEntry | null, Entry | null | undefined, Entry | null | undefined]>();
    for (const entry of this.entries.values()) before.set(entry, [entry.canvas, entry.inlineIn, entry.atomOf]);
    let changed = false;
    const live = new Set<UIComponentType>();
    const byNode = new Map<number, UIComponentType>();
    for (const type of UI_KIND_TYPES) {
      for (const c of world._componentsOfType(type)) {
        if (live.has(c) || c._destroyed) continue;
        live.add(c);
        const e = c.owner.entity;
        const first = byNode.get(e);
        if (first && first !== c) this.parts.warnOnce(`two|${e}`, `node "${c.owner.name}" has two UI components; only its ${first.constructor.name} is laid out.`);
        else byNode.set(e, c);
      }
    }
    for (const c of [...this.entries.keys()]) {
      if (live.has(c) && byNode.get(c.owner.entity) === c) continue;
      release(c);
      changed = true;
    }
    for (const c of byNode.values()) this.ensure(c, tree);
    if (this.entries.size !== count) changed = true; // new elements

    const desired = new Map<Entry, Entry[]>();
    const placed = new Set<Entry>();
    for (const canvas of this.canvases.values()) {
      canvas.canvas = canvas;
      placed.add(canvas);
      const root: Entry[] = [];
      desired.set(canvas, root);
      this.walkUI({ canvas, byNode, placed, desired }, canvas.comp.owner, root);
    }
    for (const entry of this.entries.values()) {
      if (placed.has(entry)) continue;
      entry.canvas = null;
      if (entry.comp.isActiveAndEnabled) this.parts.warnOnce(`orphan|${entry.comp.owner.entity}`, `UI element "${entry.comp.owner.name}" has no UICanvas above it, so it isn't laid out.`);
    }
    if (this.attach(desired)) changed = true;
    if (!changed) {
      for (const [entry, [canvas, inlineIn, atomOf]] of before) {
        if (entry.canvas !== canvas || entry.inlineIn !== inlineIn || entry.atomOf !== atomOf) return true;
      }
      if (this.entries.size !== before.size) return true;
    }
    return changed;
  }

  /** Forget a component's entry: out of its parent, its children parentless, its layout nodes freed. Returns the entry, if it had one. */
  remove(c: UIComponentType): Entry | undefined {
    const entry = this.entries.get(c);
    if (!entry) return undefined;
    this.entries.delete(c);
    if (c instanceof UICanvas) this.canvases.delete(c);
    // Freeing a layout node takes it out of its parent and leaves its children without one.
    if (entry.parent) {
      entry.parent.children = entry.parent.children.filter((e) => e !== entry);
      entry.parent = null;
    }
    for (const child of entry.children) if (child.parent === entry) child.parent = null;
    entry.children = [];
    entry.node.free();
    entry.popup?.free();
    return entry;
  }

  private ensure(c: UIComponentType, tree: LayoutTree): Entry {
    const existing = this.entries.get(c);
    if (existing) return existing;
    const kind = uiKindOf(c);
    const run = textRunOf(c);
    // A text-bearing element is a measured leaf: its size is its text's (measured only after `entry` below exists).
    const node = run && kind !== "canvas" ? tree.create((input) => this.parts.measure(entry, input)) : tree.create();
    const entry: Entry = { comp: c, kind, node, parent: null, children: [], canvas: null, run, measuredEpoch: fontEpoch(), applied: [], box: { x: 0, y: 0, width: 0, height: 0, visible: false, opacity: 1 }, place: NO_PLACE };
    if (kind === "canvas") {
      const canvas = entry as CanvasEntry;
      canvas.scale = 1;
      canvas.width = canvas.height = 0;
      canvas.elements = [];
      canvas.painted = [];
      canvas.hitOrder = [];
      this.canvases.set(c as UICanvas, canvas);
    }
    // ADR 0428: a select's options lay out in a list of their own; a control's state as built is what a form resets to.
    if (kind === "select") {
      entry.popup = tree.create();
      entry.popup.setFlexDirection("column");
    }
    if (!this.parts.passive) rememberDefaults(c);
    this.entries.set(c, entry);
    return entry;
  }

  /**
   * Walk `n`'s descendants in order into `list` (their layout parent's children), skipping nodes without a UI component;
   * `leaf` is the leaf element they're under (its children join its parent's list), if any.
   */
  private walkUI(w: CollectWalk, n: GameObject, list: Entry[], leaf?: Entry): void {
    for (const child of n.children) {
      if (child.isComponentNode) continue; // its component counts as its owner's (ADR 0009)
      const c = w.byNode.get(child.entity);
      if (!c) {
        this.walkUI(w, child, list, leaf);
        continue;
      }
      if (c instanceof UICanvas) continue; // a nested canvas is a root of its own
      const entry = this.entries.get(c)!;
      entry.canvas = w.canvas;
      w.placed.add(entry);
      entry.inlineIn = null;
      entry.atomOf = null;
      if (leaf?.kind === "text") {
        // ADR 0432: an inline block, a control, an SVG or media element in a text is an atomic inline box of it.
        if (isInlineAtom(c)) {
          this.collectAtom(w, child, entry, leaf, leaf);
          continue;
        }
        // ADR 0429: a text's inline children (texts and images, nested ones too) are its runs: no boxes of their own.
        if (c instanceof UIText || c instanceof UIImage) {
          this.collectInline(w, child, entry, leaf, leaf);
          continue;
        }
      }
      if (leaf) {
        this.parts.warnOnce(`leaf|${child.entity}`, `UI element "${child.name}" is under a ${leaf.comp.constructor.name}, which can't have children; it lays out beside it instead.`);
      }
      list.push(entry);
      this.collectChildren(w, child, entry, list);
    }
  }

  /** An element's own children: a leaf's join `list` (its parent's), a container's are its own. */
  private collectChildren(w: CollectWalk, node: GameObject, entry: Entry, list: Entry[]): void {
    if (isLeafKind(entry.kind)) {
      w.desired.set(entry, []);
      entry.inlineRuns = [];
      entry.atoms = [];
      this.walkUI(w, node, list, entry); // children of a leaf join its parent
    } else {
      const own: Entry[] = [];
      w.desired.set(entry, own);
      this.walkUI(w, node, own);
    }
  }

  /**
   * ADR 0432: an atomic inline box `entry` (on `node`) inside `within` (its text or an inline element) on `text`'s lines:
   * events go up through `within`; its layout node is a root of its own, its subtree laid out in it, and its size a run of the text.
   */
  private collectAtom(w: CollectWalk, node: GameObject, entry: Entry, within: Entry, text: Entry): void {
    entry.inlineIn = within;
    entry.atomOf = text;
    (text.atoms ??= []).push(entry);
    this.collectChildren(w, node, entry, []);
  }

  /** ADR 0429: an inline run `entry` (on `node`) inside `within` (its text or an inline element), and its own inline descendants. */
  private collectInline(w: CollectWalk, node: GameObject, entry: Entry, within: Entry, text: Entry): void {
    entry.inlineIn = within;
    (text.inlineRuns ??= []).push(entry);
    w.desired.set(entry, []);
    const walk = (n: GameObject) => {
      for (const child of n.children) {
        if (child.isComponentNode) continue;
        const c = w.byNode.get(child.entity);
        if (!c) {
          walk(child);
          continue;
        }
        if (c instanceof UICanvas) continue;
        const e = this.entries.get(c)!;
        e.canvas = w.canvas;
        w.placed.add(e);
        e.atomOf = null;
        if (isInlineAtom(c)) this.collectAtom(w, child, e, entry, text);
        else this.collectInline(w, child, e, entry, text);
      }
    };
    walk(node);
  }

  /** Make every layout node's children what `desired` says (and detach elements that have no place). */
  /** Give each entry its desired children; true when any entry's children changed. */
  private attach(desired: Map<Entry, Entry[]>): boolean {
    let changed = false;
    const wanted = (e: Entry) => desired.get(e) ?? [];
    // Detach first, so a node moving between parents is free before its new parent takes it.
    for (const entry of this.entries.values()) {
      const want = wanted(entry);
      const before = entry.children.length;
      for (const c of entry.children) if (c.parent === entry && !want.includes(c)) c.parent = null;
      entry.children = entry.children.filter((c) => c.parent === entry);
      if (entry.children.length !== before) {
        holder(entry).setChildren(entry.children.map((c) => c.node));
        changed = true;
      }
    }
    for (const entry of this.entries.values()) {
      const want = wanted(entry);
      const same = entry.children.length === want.length && entry.children.every((c, i) => c === want[i]);
      if (same) continue;
      for (const c of entry.children) c.parent = null;
      holder(entry).setChildren(want.map((c) => c.node));
      for (const c of want) c.parent = entry;
      entry.children = [...want];
      changed = true;
    }
    return changed;
  }
}
