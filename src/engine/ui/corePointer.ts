/**
 * ADR 0515: the UI core's pointer and keyboard routing (ADR 0069, 0310, 0426): hit-test the pointer against the last
 * layout, claim it for UI, and record the frame's UI events with their default actions (focus, clicks, UI drags,
 * scrolling by wheel, touch, scrollbar and key, ADR 0427; sliders and form keys, ADR 0428; editable text, ADR 0429),
 * and the `scroll`/`scrollend` events a layout's offsets show. Not public API.
 */
import type { World } from "../core/World";
import type { InputClaim, PointerFrame } from "../input/devices";
import { UIButton, UIInputField, UISelect, UISlider, UITextArea, isFocusableUI, type UIComponentType, type UIFocusableElement } from "./components";
import { uiClickRecord, controlChanged, formOf, setSelectOpen, sliderValue, stepNumberField, submitForm } from "./formControls";
import { uiInteractions } from "./interactions";
import { pointerFocus } from "./navigation";
import { inRect } from "./layout";
import type { UICoreLike } from "./uiCoreTypes";
import { fireUIEvent, uiDomCode, uiDomKey, uiEventRecord, UIDataTransfer, type UIEventData, type UIEventRecord } from "./events";
import { uiEndScrollGesture, uiScrollBy, uiScrollMoving, uiScrollTo, uiStopScrolling, uiWheelScroll, type UIScrollable } from "./scrolling";
import { commonAncestor, disabledPath, pathOf, pickScroller, scrollChain, textsOn, toLocal, up, type CanvasEntry, type Entry } from "./coreEntries";
import type { Hit, UIHitTester } from "./coreHitTest";
import type { UIEditableText } from "./coreEditing";

/** The keys the text entry took this frame (handed back in the claim). */
type UIKeyClaim = InputClaim["keys"];

/** ADR 0426/0427: how far (CSS pixels) a press moves before it's a drag: a mouse drag of a draggable element, a touch or pen drag scroll. */
const DRAG_THRESHOLD = 4;
const TOUCH_SCROLL_THRESHOLD = 10;
/** Two clicks this close (seconds, CSS pixels) on the same element make a `dblclick`. */
const DBLCLICK_SECONDS = 0.5;
const DBLCLICK_DISTANCE = 5;
/** Keyboard scrolling: an arrow key's step (UI pixels), and a page key's share of the scroller's height. */
const ARROW_STEP = 40;
const PAGE_SHARE = 0.875;

/** ADR 0426/0427: what a held press is doing: maybe a drag, scrolling by touch, a UI drag, or dragging a scrollbar. */
interface Gesture {
  kind: "pending" | "scroll" | "drag" | "thumb" | "slider" | "none";
  readonly pointerType: "mouse" | "touch" | "pen";
  readonly startX: number;
  readonly startY: number;
  lastX: number;
  lastY: number;
  /** The pointerdown wasn't prevented (a prevented press neither drag-scrolls nor drags). */
  armed: boolean;
  /** The element pressed (the raycast target). */
  readonly target: Entry | null;
  /** The nearest draggable element at or above it. */
  readonly source: Entry | null;
  /** The scrollers at or above it, innermost first. */
  chain: readonly Entry[];
  /** A touch drag: the scroller it moves; a thumb drag: the scroller and axis; ADR 0428, a slider drag: the slider (and `startScroll` its value at the press). */
  scroller: Entry | null;
  axis: "x" | "y" | null;
  startScroll: number;
  /** ADR 0432: a touch drag's or thumb drag's scroller's offsets when it took the gesture (where a snap measures `scroll-snap-stop` from). */
  scrollFrom: { x: number; y: number } | null;
  /** Recent positions (seconds, CSS pixels) for momentum. */
  samples: { t: number; x: number; y: number }[];
  /** A UI drag's data, the element under the pointer, and whether its last `dragover` was prevented (a drop allowed). */
  data: UIDataTransfer | null;
  dropTarget: Entry | null;
  accepts: boolean;
}

/** What routing needs from the core. */
export interface PointerRouterParts {
  /** The core, as navigation searches it and the interaction log names it (ADR 0340). */
  readonly core: UICoreLike;
  readonly entries: ReadonlyMap<UIComponentType, Entry>;
  readonly hits: UIHitTester;
  readonly editing: UIEditableText;
}

export class UIPointerRouter {
  /** The button a pointer press began on, until it's released. */
  private pressed: Entry | null = null;
  /** The pointer's position at the last routing: moving it ends navigation's focus colours (ADR 0340). */
  private lastPointer: { x: number; y: number } | null = null;
  /** ADR 0426: the raycast target under the pointer at the last routing (pointerover/out/enter/leave follow it). */
  private hoverTarget: Entry | null = null;
  /** ADR 0426: the raycast target a left press began on (a click goes to what it and the release share). */
  private pressTarget: Entry | null = null;
  /** ADR 0426: the last click, for `dblclick`. */
  private lastClick: { comp: UIComponentType; time: number; x: number; y: number; count: number } | null = null;
  /** ADR 0426/0427: what the held press is doing. */
  private gesture: Gesture | null = null;
  /** ADR 0427: the scroller the last press landed in: with nothing focused, keys scroll it. */
  private activeScroller: Entry | null = null;
  /** ADR 0427: each scroller's offsets at the last layout, and whether it was moving (for `scroll` and `scrollend`). */
  private readonly lastScroll = new Map<Entry, { x: number; y: number; moving: boolean }>();

  constructor(private readonly parts: PointerRouterParts) {}

  /** ADR 0432: true while a touch drag or a scrollbar thumb drag holds `e` (a layout doesn't snap it again). */
  holdsScroll(e: Entry): boolean {
    return this.gesture?.scroller === e && (this.gesture.kind === "scroll" || this.gesture.kind === "thumb");
  }

  /**
   * Forget a released element wherever the routing holds it (called while its tree links are still in place).
   * - Hover moves to its nearest remaining ancestor, as the DOM's boundary events treat a removed node: the pointer
   *   hasn't left the ancestors, so they get no second `pointerenter`.
   * - A held press keeps going unless what it moves is gone (the scroller a touch drag or thumb moves, the slider): a
   *   UI drag outlives its drop target (the next one gets `dragenter`) and its source, and a touch drag scroll the row
   *   it began on (a virtualized list recycling it).
   */
  forget(entry: Entry): void {
    if (this.pressed === entry) this.pressed = null;
    if (this.hoverTarget && pathOf(this.hoverTarget).includes(entry)) {
      const heir = up(entry);
      this.hoverTarget = heir && heir.kind !== "canvas" ? heir : null;
    }
    if (this.pressTarget === entry) this.pressTarget = null;
    if (this.activeScroller === entry) this.activeScroller = null;
    const g = this.gesture;
    if (g?.scroller === entry) this.gesture = null;
    else if (g) {
      if (g.dropTarget === entry) g.dropTarget = null;
      if (g.chain.includes(entry)) g.chain = g.chain.filter((e) => e !== entry);
    }
    this.lastScroll.delete(entry);
  }

  /**
   * ADR 0427: a scroller whose offsets changed since the last layout gets a `scroll` event, and one that stopped (no
   * change, no gesture holding it, no smooth scroll or momentum) a `scrollend`, published with the next routing, so
   * they're dispatched the frame after (as the DOM fires them before the next frame's rendering).
   */
  noteScrolls(world: World, canvases: Iterable<CanvasEntry>): void {
    const log = uiInteractions(world);
    const seen = new Set<Entry>();
    for (const canvas of canvases) {
      for (const e of canvas.elements) {
        const s = e.place.scroll;
        if (!s) continue;
        seen.add(e);
        const last = this.lastScroll.get(e);
        if (!last) {
          this.lastScroll.set(e, { x: s.x, y: s.y, moving: false });
          continue;
        }
        if (last.x !== s.x || last.y !== s.y) {
          last.x = s.x;
          last.y = s.y;
          last.moving = true;
          log.queue(uiEventRecord("scroll", e.comp));
        } else if (last.moving && !uiScrollMoving(world, e.comp as UIScrollable) && this.gesture?.scroller !== e) {
          last.moving = false;
          log.queue(uiEventRecord("scrollend", e.comp));
        }
      }
    }
    for (const e of [...this.lastScroll.keys()]) if (!seen.has(e)) this.lastScroll.delete(e);
  }


  /**
   * The routing step (ADR 0069, 0310), run in the device snapshot before any World steps: hit-test
   * the pointer against last frame's layout, claim it for UI, and hand the World's interaction log
   * (ADR 0309) what the pointer did; the log publishes the frame's events.
   *
   * ADR 0426: it also records the frame's UI events in order, each on the raycast target it happened on (the element
   * that claims the pointer, 0385): `pointerover`/`pointerout`/`pointerenter`/`pointerleave` as the target changes,
   * `pointermove`, `pointerdown`/`pointerup` for each button, `click` on what the left press and release share (and
   * `dblclick`), `contextmenu`, `wheel`, `keydown`/`keyup` on the focused element (else the scroller last pressed in),
   * `pointercancel` when a touch drag starts scrolling, and UI drags. Default actions ride on them, run after their
   * dispatch unless a handler prevents them: focus on press, scrolling (ADR 0427), a drag starting, submit on Enter.
   */
  route(raw: PointerFrame, world: World, keys: UIKeyClaim, interactive: boolean): InputClaim | void {
    const core = this.parts.core;
    const log = uiInteractions(world);
    if (!interactive || !world._takesInput) {
      if (log.layout === core) log.layout = null;
      log.idle();
      this.pressed = null;
      this.hoverTarget = this.pressTarget = this.activeScroller = null;
      this.gesture = null;
      return;
    }
    log.layout = core; // navigation searches this core's layout (ADR 0340)
    // A raycast target claims the pointer (ADR 0385); the button or input field it's in, if any, takes it.
    const blocked = this.parts.hits.hit(raw.x, raw.y);
    const hit = blocked?.handler ?? null;
    const usable = (e: Entry | null): e is Entry => !!e && e.comp instanceof UIButton && e.comp.interactable && e.comp.isActiveAndEnabled;
    // The pointer moving or pressing makes it the last UI input: focus colours hide.
    const last = this.lastPointer;
    const moved = !last || last.x !== raw.x || last.y !== raw.y;
    if (last && moved) log.navigating = false;
    this.lastPointer = { x: raw.x, y: raw.y };
    const now = world.time.realtimeSinceStartup;

    // ADR 0426: the frame's records, with what each needs.
    const records: UIEventRecord[] = [];
    const mods = { shiftKey: raw.keyHeld("shift"), ctrlKey: raw.keyHeld("control"), altKey: raw.keyHeld("alt"), metaKey: raw.keyHeld("meta") };
    const buttons = (raw.held(0) ? 1 : 0) | (raw.held(2) ? 2 : 0) | (raw.held(1) ? 4 : 0);
    const live = (e: Entry | null): Entry | null => (e && this.parts.entries.has(e.comp) && e.canvas ? e : null);
    const pdata = (e: Entry | null, extra: UIEventData = {}): UIEventData => ({ canvasX: raw.x, canvasY: raw.y, ...this.pointAt(e, blocked, raw.x, raw.y), button: -1, buttons, pointerType: raw.pointerType, pointerId: raw.pointerType === "mouse" ? 1 : 2, isPrimary: true, ...mods, ...extra });
    const over = blocked?.target ?? null;
    const g = this.gesture;

    // Hover: out and leave from what it left, over and enter on what it's on (DOM order: leave innermost first, enter outermost first).
    const old = live(this.hoverTarget);
    if (over !== old) {
      const oldPath = old ? pathOf(old) : [];
      const newPath = over ? pathOf(over) : [];
      const related = (e: Entry | null) => ({ related: e?.comp ?? null });
      if (old) records.push(uiEventRecord("pointerout", old.comp, pdata(old, related(over))));
      for (const e of oldPath) if (!newPath.includes(e)) records.push(uiEventRecord("pointerleave", e.comp, pdata(e, related(over))));
      if (over) records.push(uiEventRecord("pointerover", over.comp, pdata(over, related(old))));
      for (let i = newPath.length - 1; i >= 0; i--) if (!oldPath.includes(newPath[i])) records.push(uiEventRecord("pointerenter", newPath[i].comp, pdata(newPath[i], related(old))));
    }
    this.hoverTarget = over;
    if (moved && over && g?.kind !== "scroll") records.push(uiEventRecord("pointermove", over.comp, pdata(over)));

    // Presses.
    if (raw.down(0)) {
      log.navigating = false;
      this.pressed = usable(hit) ? hit : null;
      // A press focuses what it hit (an input field starts typing); elsewhere it unfocuses, unless a modal canvas keeps focus.
      // ADR 0426: that's the pointerdown's default action, after its dispatch.
      // ADR 0428: every control takes focus this way, but an option (in a select's list) leaves it on its select.
      const target = hit && isFocusableUI(hit.comp) && hit.kind !== "option" ? (hit.comp as UIFocusableElement) : null;
      const press = pointerFocus(core, target);
      const typing = hit?.kind === "input" || hit?.kind === "textarea";
      this.pressTarget = over;
      const chain = over ? scrollChain(over) : [];
      for (const s of chain) uiStopScrolling(world, s.comp as UIScrollable); // a press stops a fling
      this.activeScroller = chain[0] ?? null;
      let source: Entry | null = null;
      for (let at = over; at && at.kind !== "canvas" && !source; at = up(at)) if ((at.comp as UIScrollable).draggable) source = at;
      const gesture: Gesture = { kind: "pending", pointerType: raw.pointerType, startX: raw.x, startY: raw.y, lastX: raw.x, lastY: raw.y, armed: true, target: over, source, chain, scroller: null, axis: null, startScroll: 0, scrollFrom: null, samples: [{ t: now, x: raw.x, y: raw.y }], data: null, dropTarget: null, accepts: false };
      let barAction: (() => void) | null = null;
      if (blocked?.bar && over) barAction = this.pressBar(world, gesture, over, blocked.bar, blocked.ux, blocked.uy);
      // ADR 0428: a press on a slider drags its thumb (not a scroll or a UI drag).
      const slider = !blocked?.bar && hit?.kind === "slider" && (hit.comp as UISlider).interactable ? hit : null;
      if (slider) {
        gesture.kind = "slider";
        gesture.scroller = slider;
        gesture.startScroll = (slider.comp as UISlider).value;
      }
      this.gesture = gesture;
      const ux = blocked?.ux ?? 0, uy = blocked?.uy ?? 0;
      records.push(
        uiEventRecord("pointerdown", over?.comp ?? null, pdata(over, { button: 0, buttons: buttons | 1 }), (prevented) => {
          if (prevented) {
            if (gesture.kind === "pending") gesture.armed = false;
            if (gesture.kind === "slider") gesture.kind = "none";
            return;
          }
          barAction?.();
          if (press.focus) log.focus(target, "press", typing);
          else if (!press.trapped) log.focus(null, "press");
          // ADR 0428: a press outside an open select's list closes it; on a slider, the thumb jumps there.
          const path = over ? pathOf(over) : [];
          for (const e of this.parts.entries.values()) if (e.kind === "select" && (e.comp as UISelect).open && !path.includes(e)) setSelectOpen(e.comp as UISelect, false);
          if (slider && gesture.kind === "slider") this.slideTo(world, slider, ux, uy, null);
          // ADR 0429: a press on an editable text puts its caret there (and edits it); a press elsewhere ends editing.
          const editable = this.parts.editing.editableOf(over);
          if (editable && !press.trapped) this.parts.editing.begin(world, editable, ux, uy, mods.shiftKey);
          else if (this.parts.editing.state) this.parts.editing.end();
        }),
      );
    }
    // ADR 0429: dragging from a press in an editable text selects.
    const ed = this.parts.editing.state;
    if (ed?.dragging) {
      if (raw.held(0) && !raw.down(0) && moved) {
        const at = this.parts.hits.canvasPoint(ed.entry, raw.x, raw.y);
        if (at) {
          ed.focus = this.parts.editing.indexAt(ed.entry, at.x, at.y);
          ed.selectionChanged = true;
        }
      }
      if (!raw.held(0) && !raw.down(0)) ed.dragging = false;
    }
    for (const b of [1, 2]) {
      if (raw.down(b) && over) records.push(uiEventRecord("pointerdown", over.comp, pdata(over, { button: b, buttons: buttons | (b === 2 ? 2 : 4) })));
      if (raw.down(b) && over && b === 2) records.push(uiEventRecord("contextmenu", over.comp, pdata(over, { button: 2, buttons: buttons | 2 })));
      if (raw.up(b) && over) records.push(uiEventRecord("pointerup", over.comp, pdata(over, { button: b })));
    }

    // A held press moving: a touch or pen drag scrolls, a draggable element drags, a scrollbar thumb follows.
    if (g && g === this.gesture && raw.held(0) && !raw.down(0)) this.moveGesture(world, g, raw, records, pdata);
    const dragging = this.gesture?.kind === "drag" ? this.gesture : null;
    if (dragging && (raw.held(0) || raw.up(0))) {
      const source = live(dragging.source);
      const under = over;
      if (source) records.push(uiEventRecord("drag", source.comp, pdata(source, { dataTransfer: dragging.data! })));
      if (under !== dragging.dropTarget) {
        const before = live(dragging.dropTarget);
        if (before) records.push(uiEventRecord("dragleave", before.comp, pdata(before, { related: under?.comp ?? null, dataTransfer: dragging.data! })));
        if (under) records.push(uiEventRecord("dragenter", under.comp, pdata(under, { related: before?.comp ?? null, dataTransfer: dragging.data! })));
        dragging.dropTarget = under;
        dragging.accepts = false;
      }
      if (under && raw.held(0)) records.push(uiEventRecord("dragover", under.comp, pdata(under, { dataTransfer: dragging.data! }), (prevented) => (dragging.accepts = prevented)));
    }

    if (this.pressed && !this.parts.entries.has(this.pressed.comp)) this.pressed = null;
    let clicked: UIButton | null = null;
    if (raw.up(0)) {
      const done = this.gesture;
      // ADR 0428: a slider let go after its value moved: `change` (its `input`s were sent as it moved).
      const slid = done?.kind === "slider" ? live(done.scroller) : null;
      if (slid && (slid.comp as UISlider).value !== done!.startScroll) log.record("change", slid.comp as UISlider);
      // ADR 0432: a scrollbar thumb let go snaps (as a gesture's end).
      if (done?.kind === "thumb" && done.scroller && done.scrollFrom && this.parts.entries.has(done.scroller.comp)) uiEndScrollGesture(world, done.scroller.comp as UIScrollable, 0, 0, done.scrollFrom.x, done.scrollFrom.y);
      if (done?.kind === "scroll" && done.scroller) this.fling(world, done);
      else if (done?.kind === "drag") {
        const target = live(done.dropTarget);
        const source = live(done.source);
        if (target && done.accepts) records.push(uiEventRecord("drop", target.comp, pdata(target, { button: 0, dataTransfer: done.data! })));
        if (source) records.push(uiEventRecord("dragend", source.comp, pdata(source, { button: 0, dataTransfer: done.data! })));
      } else if (done?.kind !== "thumb" || over) {
        if (over) records.push(uiEventRecord("pointerup", over.comp, pdata(over, { button: 0 })));
        if (this.pressed && this.pressed === hit) clicked = this.pressed.comp as UIButton;
        // ADR 0426: `click` on the element the press and the release share, unless a disabled button holds it.
        const pressedOn = live(this.pressTarget);
        const target = pressedOn && over ? commonAncestor(pressedOn, over) : null;
        if (target && !disabledPath(target)) {
          const prev = this.lastClick;
          const again = prev && prev.comp === target.comp && now - prev.time <= DBLCLICK_SECONDS && Math.hypot(raw.x - prev.x, raw.y - prev.y) <= DBLCLICK_DISTANCE;
          const count = again ? prev.count + 1 : 1;
          this.lastClick = { comp: target.comp, time: now, x: raw.x, y: raw.y, count };
          // ADR 0428: its default action activates the control it's on (a checkbox toggles, an option is chosen…).
          const clickData = pdata(target, { button: 0, detail: count });
          const on = target.comp;
          records.push(uiClickRecord(world, on, clickData));
          if (count === 2) records.push(uiEventRecord("dblclick", target.comp, pdata(target, { button: 0, detail: 2 })));
        }
      }
      this.pressed = null;
      this.pressTarget = null;
      this.gesture = null;
    } else if (this.pressed && !raw.held(0) && !raw.down(0)) this.pressed = null; // released without an up (focus lost)
    if (this.gesture && !raw.held(0) && !raw.down(0) && !raw.up(0)) this.gesture = null;

    // The wheel (ADR 0427): the innermost scroller under the pointer that can still move that way takes it, as its default action.
    let wheelTaken = false;
    if ((raw.wheelX !== 0 || raw.wheelY !== 0) && over) {
      const scale = over.canvas?.comp.mode === "screen" ? over.canvas.scale : 1;
      let dx = raw.wheelX / scale, dy = raw.wheelY / scale;
      if (mods.shiftKey && dx === 0) [dx, dy] = [dy, 0]; // Shift turns the wheel sideways, as browsers do
      const chain = scrollChain(over);
      const sx = dx !== 0 ? pickScroller(chain, dx, 0) : null;
      const sy = dy !== 0 ? pickScroller(chain, 0, dy) : null;
      wheelTaken = !!(sx || sy);
      records.push(
        uiEventRecord("wheel", over.comp, pdata(over, { button: 0, deltaX: raw.wheelX, deltaY: raw.wheelY, deltaMode: 0 }), (prevented) => {
          if (prevented) return;
          if (sx) uiWheelScroll(world, sx.comp as UIScrollable, dx, 0);
          if (sy) uiWheelScroll(world, sy.comp as UIScrollable, 0, dy);
        }),
      );
    }

    // Keys (ADR 0426): to the focused element, else (ADR 0427) the scroller the last press landed in.
    const focusedEntry = live(log.focused ? (this.parts.entries.get(log.focused) ?? null) : null);
    // ADR 0429: an editable text being edited has the keys, as a focused contenteditable does.
    const editingEntry = this.parts.editing.state ? live(this.parts.editing.state.entry) : null;
    const keyTarget = editingEntry ?? focusedEntry ?? live(this.activeScroller);
    if (keyTarget) {
      for (const k of raw.keys) {
        const data: UIEventData = { key: uiDomKey(k.key), code: uiDomCode(k.key), repeat: false, ...mods };
        if (!k.down) {
          records.push(uiEventRecord("keyup", keyTarget.comp, data));
          continue;
        }
        records.push(
          uiEventRecord("keydown", keyTarget.comp, data, (prevented) => {
            const field = keyTarget.comp instanceof UIInputField ? keyTarget.comp : null;
            if (prevented) {
              if (k.key === "enter" && field) log.retract("submit", field); // Enter's default: the submit
              return;
            }
            // ADR 0428: Page Up/Down and Home/End move a focused slider; a typing number field's arrows step it; Enter in a
            // one-line field submits its form.
            const c = keyTarget.comp;
            if (focusedEntry && c instanceof UISlider && this.keySlider(world, c, k.key)) return;
            if (field?.typing && field.type === "number" && (k.key === "arrowup" || k.key === "arrowdown")) {
              if (stepNumberField(field, k.key === "arrowup" ? 1 : -1)) controlChanged(world, field);
              return;
            }
            if (k.key === "enter" && field?.typing && !(field instanceof UITextArea)) {
              const form = formOf(field);
              if (form) submitForm(world, form, true);
            }
            this.keyScroll(world, keyTarget, k.key, !focusedEntry && !editingEntry, !!field?.typing || !!editingEntry);
          }),
        );
      }
    }

    // ADR 0432: text elements and runs on the hovered path are `:hover`; on the pressed path while held, `:active`.
    const heldOn = raw.held(0) ? live(this.pressTarget) : null;
    log.route({ hovered: usable(hit) ? (hit.comp as UIButton) : null, pressed: (this.pressed?.comp as UIButton | undefined) ?? null, clicked, hoveredText: textsOn(live(this.hoverTarget)), pressedText: textsOn(heldOn) }, records);

    const focused = log.focused;
    const typing = focused instanceof UIInputField && focused.typing;
    return { pointer: !!blocked, keyboard: typing || !!this.parts.editing.state, keys, wheel: wheelTaken };
  }

  /** ADR 0426: a point's position for an event on `e`: the target canvas's UI pixels, and `e`'s own (through its transform). */
  private pointAt(e: Entry | null, hit: Hit | null, x: number, y: number): UIEventData {
    let ux = hit?.ux ?? x, uy = hit?.uy ?? y;
    if (e?.canvas && hit && e.canvas !== hit.target.canvas && e.canvas.comp.mode === "screen") [ux, uy] = [x / e.canvas.scale, y / e.canvas.scale];
    else if (e?.canvas && !hit && e.canvas.comp.mode === "screen") [ux, uy] = [x / e.canvas.scale, y / e.canvas.scale];
    if (!e) return { clientX: ux, clientY: uy, offsetX: 0, offsetY: 0 };
    const [lx, ly] = toLocal(e, ux, uy);
    const offsetOf = (comp: UIComponentType) => {
      const o = this.parts.entries.get(comp);
      if (!o) return null;
      const [ox, oy] = toLocal(o, ux, uy);
      return { x: ox - o.box.x, y: oy - o.box.y };
    };
    return { clientX: ux, clientY: uy, offsetX: lx - e.box.x, offsetY: ly - e.box.y, offsetOf };
  }

  /**
   * ADR 0427: a press on a scrollbar. On the thumb it starts dragging it; on the track it pages toward the press (the
   * pointerdown's default action, returned to run after its dispatch).
   */
  private pressBar(world: World, g: Gesture, scroller: Entry, axis: "x" | "y", ux: number, uy: number): (() => void) | null {
    const s = scroller.place.scroll;
    const bar = axis === "x" ? s?.barX : s?.barY;
    if (!s || !bar) return null;
    const [lx, ly] = toLocal(scroller, ux, uy);
    if (inRect(lx, ly, bar.thumb)) {
      g.kind = "thumb";
      g.scroller = scroller;
      g.axis = axis;
      g.startScroll = axis === "x" ? s.x : s.y;
      g.scrollFrom = { x: s.x, y: s.y };
      return null;
    }
    g.kind = "none";
    const before = axis === "x" ? lx < bar.thumb.x : ly < bar.thumb.y;
    const page = (axis === "x" ? s.clientWidth : s.clientHeight) * PAGE_SHARE * (before ? -1 : 1);
    return () => uiScrollBy(world, scroller.comp as UIScrollable, axis === "x" ? page : 0, axis === "y" ? page : 0);
  }

  /** ADR 0426/0427: a held press moved (the frames after it went down). */
  private moveGesture(world: World, g: Gesture, raw: PointerFrame, records: UIEventRecord[], pdata: (e: Entry | null, extra?: UIEventData) => UIEventData): void {
    const now = world.time.realtimeSinceStartup;
    g.samples.push({ t: now, x: raw.x, y: raw.y });
    while (g.samples.length > 2 && now - g.samples[0].t > 0.1) g.samples.shift();
    const scaleOf = (e: Entry | null) => (e?.canvas?.comp.mode === "screen" ? e.canvas.scale : 1);
    if (g.kind === "pending" && g.armed) {
      const fx = raw.x - g.startX, fy = raw.y - g.startY;
      const distance = Math.hypot(fx, fy);
      // A touch or pen drag past the threshold scrolls the innermost scroller that can move its main way; the press is cancelled.
      if (g.pointerType !== "mouse" && distance > TOUCH_SCROLL_THRESHOLD) {
        const along = Math.abs(fx) > Math.abs(fy) ? { dx: -fx, dy: 0 } : { dx: 0, dy: -fy };
        const scroller = pickScroller(g.chain, along.dx, along.dy);
        if (scroller) {
          g.kind = "scroll";
          g.scroller = scroller;
          g.scrollFrom = { x: (scroller.comp as UIScrollable).scrollX, y: (scroller.comp as UIScrollable).scrollY };
          const target = g.target && this.parts.entries.has(g.target.comp) ? g.target : null;
          if (target) records.push(uiEventRecord("pointercancel", target.comp, pdata(target, { button: 0 })));
          this.pressed = null;
          this.pressTarget = null;
          const scale = scaleOf(scroller);
          uiScrollBy(world, scroller.comp as UIScrollable, -fx / scale, -fy / scale, "instant", "none");
        }
      }
      // A draggable element dragged past the threshold starts a UI drag, unless `dragstart` is prevented.
      if (g.kind === "pending" && g.source && distance > DRAG_THRESHOLD && this.parts.entries.has(g.source.comp)) {
        g.kind = "none";
        g.data = new UIDataTransfer();
        records.push(
          uiEventRecord("dragstart", g.source.comp, pdata(g.source, { button: 0, dataTransfer: g.data }), (prevented) => {
            if (prevented || this.gesture !== g) return;
            g.kind = "drag";
            this.pressed = null; // a drag isn't a click
            this.pressTarget = null;
          }),
        );
      }
    } else if (g.kind === "slider" && g.scroller && this.parts.entries.has(g.scroller.comp)) {
      // ADR 0428: the thumb follows the pointer; each new value sends `input`.
      const at = this.parts.hits.canvasPoint(g.scroller, raw.x, raw.y);
      if (at) this.slideTo(world, g.scroller, at.x, at.y, records);
    } else if (g.kind === "scroll" && g.scroller) {
      const scale = scaleOf(g.scroller);
      uiScrollBy(world, g.scroller.comp as UIScrollable, -(raw.x - g.lastX) / scale, -(raw.y - g.lastY) / scale, "instant", "none");
    } else if (g.kind === "thumb" && g.scroller && g.axis) {
      const s = g.scroller.place.scroll;
      const bar = g.axis === "x" ? s?.barX : s?.barY;
      if (s && bar) {
        const room = g.axis === "x" ? bar.track.width - bar.thumb.width : bar.track.height - bar.thumb.height;
        const moved = (g.axis === "x" ? raw.x - g.startX : raw.y - g.startY) / scaleOf(g.scroller);
        const range = g.axis === "x" ? s.maxX - s.minX : s.maxY - s.minY;
        const to = g.startScroll + (room > 0 ? (moved * range) / room : 0);
        uiScrollTo(world, g.scroller.comp as UIScrollable, g.axis === "x" ? to : null, g.axis === "y" ? to : null, "instant", { snap: "none" });
      }
    }
    g.lastX = raw.x;
    g.lastY = raw.y;
  }

  /**
   * ADR 0428: move a slider's thumb to a point (its canvas's UI pixels): the value there, snapped to its steps. A new
   * value sends `input`: into `records` from the routing, else now (a press's default action).
   */
  private slideTo(world: World, e: Entry, ux: number, uy: number, records: UIEventRecord[] | null): void {
    const s = e.comp as UISlider;
    const [lx] = toLocal(e, ux, uy);
    const thumb = e.box.height;
    const room = e.box.width - thumb;
    const f = room > 0 ? (lx - e.box.x - thumb / 2) / room : 0;
    const v = sliderValue(s, s.min + Math.min(1, Math.max(0, f)) * (s.max - s.min));
    if (v === s.value) return;
    s.value = v;
    if (records) records.push(uiEventRecord("input", s));
    else fireUIEvent(world, uiEventRecord("input", s));
  }

  /** ADR 0428: a key's default action on a focused slider (Page Up/Down a tenth of its range, Home/End its ends). Returns whether it was one. */
  private keySlider(world: World, s: UISlider, key: string): boolean {
    if (key !== "pageup" && key !== "pagedown" && key !== "home" && key !== "end") return false;
    if (!s.interactable) return true;
    const tenth = (s.max - s.min) / 10;
    const to = key === "home" ? s.min : key === "end" ? s.max : s.value + (key === "pageup" ? tenth : -tenth);
    const v = sliderValue(s, to);
    if (v !== s.value) {
      s.value = v;
      controlChanged(world, s);
    }
    return true;
  }

  /**
   * ADR 0427: a touch or pen drag scroll let go: it keeps moving at the speed of its last tenth of a second (ADR 0432:
   * or, snapping, eases to the snap position nearest where that would end).
   */
  private fling(world: World, g: Gesture): void {
    const a = g.samples[0], b = g.samples[g.samples.length - 1];
    const dt = b.t - a.t;
    if (!g.scroller || !this.parts.entries.has(g.scroller.comp)) return;
    const scale = g.scroller.canvas?.comp.mode === "screen" ? g.scroller.canvas.scale : 1;
    const s = g.scroller.place.scroll;
    const vx = s?.userX && dt > 0 ? -(b.x - a.x) / dt / scale : 0;
    const vy = s?.userY && dt > 0 ? -(b.y - a.y) / dt / scale : 0;
    const comp = g.scroller.comp as UIScrollable;
    const from = g.scrollFrom ?? { x: comp.scrollX, y: comp.scrollY };
    uiEndScrollGesture(world, comp, vx, vy, from.x, from.y);
  }

  /**
   * ADR 0427: keyboard scrolling, a keydown's default action. Page Up/Down and Home/End scroll the scroller the target is
   * in (not while an input field types, for Home/End); with nothing focused (the target is the scroller last pressed
   * in), the arrow keys scroll too (with something focused they're navigation's, ADR 0340).
   */
  private keyScroll(world: World, target: Entry, key: string, nothingFocused: boolean, typing: boolean): void {
    const page = key === "pageup" || key === "pagedown";
    const edge = key === "home" || key === "end";
    const arrow = key === "arrowup" || key === "arrowdown" || key === "arrowleft" || key === "arrowright";
    if (!page && !(edge && !typing) && !(arrow && nothingFocused)) return;
    const horizontal = key === "arrowleft" || key === "arrowright";
    const sign = key === "pageup" || key === "home" || key === "arrowup" || key === "arrowleft" ? -1 : 1;
    const scroller = pickScroller(scrollChain(target), horizontal ? sign : 0, horizontal ? 0 : sign);
    const s = scroller?.place.scroll;
    if (!scroller || !s) return;
    const comp = scroller.comp as UIScrollable;
    if (edge) uiScrollTo(world, comp, null, sign < 0 ? s.minY : s.maxY);
    else if (page) uiScrollBy(world, comp, 0, sign * s.clientHeight * PAGE_SHARE);
    else uiScrollBy(world, comp, horizontal ? sign * ARROW_STEP : 0, horizontal ? 0 : sign * ARROW_STEP);
  }
}
