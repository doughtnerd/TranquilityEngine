/**
 * The renderer-neutral UI core's types (ADR 0076): layout with Yoga, pointer and keyboard routing, and input fields'
 * typing (through a text entry port, ADR 0449), in `UICore.ts`. The shapes themselves are the draw contract's
 * (`draw/contract.ts`, ADR 0505), which a drawing backend sees with opaque component handles; here they carry the UI
 * component classes, as the core and its other callers (the UI host, the editor) use them. Nothing here is public API.
 */
import type { World } from "../core/World";
import type { UICanvas, UIComponentType } from "./components";
import type * as Draw from "./draw/contract";
import type { UICoreSetup } from "./draw/contract";
import type { UITextEntry } from "./textEntry";

export type {
  TextMeasureRequest,
  UICoreHost,
  UICorners,
  UIInlineAtomSize,
  UIInlineEditing,
  UIInlineLayout,
  UIKind,
  UIPart,
  UIPickRay,
  UIScrollbar,
  UITextWrap,
  UIVerticalAlign,
} from "./draw/contract";

/** An element's resolved text (`draw/contract.ts`), with the core's component handles. */
export type UITextRun = Draw.UITextRun<UIComponentType>;
export type UIInlineRun = Draw.UIInlineRun<UIComponentType>;
export type UIInlineBox = Draw.UIInlineBox<UIComponentType>;
export type UIScrollInfo = Draw.UIScrollInfo<UIComponentType>;
export type UIScrollSnapArea = Draw.UIScrollSnapArea<UIComponentType>;
export type UIScrollSnap = Draw.UIScrollSnap<UIComponentType>;
/** A canvas as laid out in the last `sync`. */
export type UILaidOutCanvas = Draw.UILaidOutCanvas<UICanvas>;
/** An element (not a canvas) as laid out in the last `sync`. */
export type UILaidOutElement = Draw.UILaidOutElement<UIComponentType, UICanvas>;

export interface UICoreOptions extends UICoreSetup {
  /**
   * ADR 0449: how the player's typing reaches input fields and editable texts. Default: hidden DOM elements
   * (`domTextEntry`), which make nothing without a `document` (Node: nothing types).
   */
  textEntry?: UITextEntry;
}

/** The renderer-neutral UI core (ADR 0076). */
export interface UICoreLike extends Draw.UIViewportQueries<UIComponentType, UICanvas> {
  /** Step 8: mirror the World's UI components and lay them out for a drawing canvas of `width × height` CSS pixels. */
  sync(world: World, width: number, height: number, deltaSeconds?: number): void;
  /** Canvases from the last sync, ascending `sortOrder`. */
  canvases(): readonly UILaidOutCanvas[];
  /** Elements from the last sync, grouped by canvas in `canvases()` order, each canvas's in tree order (parents first; `order` is the draw order). */
  elements(): readonly UILaidOutElement[];
  /** Increases whenever `sync` changed any box, visibility, text run or the element set (drawing layers can skip work otherwise). */
  readonly layoutVersion: number;
  /** True when there's a visible screen canvas. */
  readonly hasScreenUI: boolean;
  /** Tests and the editor: an element's rectangle in canvas CSS pixels (screen canvases only; null otherwise or before layout). */
  rectOf(c: UIComponentType): { x: number; y: number; width: number; height: number } | null;
  /** Forget a removed component. */
  release(c: UIComponentType): void;
  dispose(): void;
}
