/**
 * ADR 0667: a `<canvas>` element's 2D context. A script draws what changes every frame (a minimap, a radar) through
 * `getContext("2d")`, a subset of Canvas2D's API; the calls are recorded as a display list of `UICanvasCommand`s
 * (the draw contract's, ADR 0505) that a backend replays into the element's own layer (ADR 0666). Drawing touches no
 * styles, layout or other elements.
 *
 * - **A frame's drawing replaces the last one.** The first call in a new frame starts a new list; a frame that draws
 *   nothing keeps the last frame's drawing (and its version). A `clearRect` over the whole drawing also starts the list
 *   again, as it erases everything before it.
 * - **Each change bumps `version`**, which the backend compares to redraw only then.
 * - **State carries over** as in Canvas2D: styles, the transform and `save`d states stay from frame to frame; a new
 *   list starts by setting the state the last one left.
 *
 * Calls with a non-finite number are ignored, as Canvas2D ignores them; so are a `lineWidth` that isn't positive and a
 * `globalAlpha` outside 0..1. Renderer-neutral; the public names are `UICanvasContext2D` and `UICanvasDrawing`.
 */
import type { UIAffine, UICanvasCommand, UICanvasTextAlign, UICanvasTextBaseline } from "./draw/contract";

/** ADR 0667: the 2D context of a `<canvas>` UI element (`UICanvasElement.getContext("2d")`): a subset of Canvas2D's. */
export interface UICanvasContext2D {
  /** The fill colour, as CSS text (`#ffd966`, `rgba(…)`). */
  fillStyle: string;
  /** The stroke colour, as CSS text. */
  strokeStyle: string;
  /** Stroke width in the drawing's pixels (before its transform). */
  lineWidth: number;
  /** 0..1, multiplied into everything drawn. */
  globalAlpha: number;
  /** A CSS font (`bold 12px Inter`). */
  font: string;
  textAlign: UICanvasTextAlign;
  textBaseline: UICanvasTextBaseline;
  /** Push the current state (styles and transform). */
  save(): void;
  /** Pop the last `save`d state; nothing when none is saved. */
  restore(): void;
  translate(x: number, y: number): void;
  /** Turn by `angle` radians, clockwise. */
  rotate(angle: number): void;
  scale(x: number, y: number): void;
  /** Replace the transform: `x' = a·x + c·y + e`, `y' = b·x + d·y + f`. */
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  resetTransform(): void;
  /** Erase a rectangle to transparent. */
  clearRect(x: number, y: number, width: number, height: number): void;
  fillRect(x: number, y: number, width: number, height: number): void;
  strokeRect(x: number, y: number, width: number, height: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  /** A circular arc about (x, y) from `startAngle` to `endAngle` (radians, clockwise unless `counterclockwise`). */
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number, counterclockwise?: boolean): void;
  rect(x: number, y: number, width: number, height: number): void;
  closePath(): void;
  fill(): void;
  stroke(): void;
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  /** Draw a project image (`asset:images/icon.png`) at (x, y), at its own size or at `width × height`. */
  drawImage(image: string, x: number, y: number, width?: number, height?: number): void;
}

/** ADR 0667: what a `<canvas>` element drew last: the recorded calls, and a version that changes with them. */
export interface UICanvasDrawing {
  readonly commands: readonly UICanvasCommand[];
  readonly version: number;
}

interface State {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  globalAlpha: number;
  font: string;
  textAlign: UICanvasTextAlign;
  textBaseline: UICanvasTextBaseline;
  matrix: UIAffine;
}

const IDENTITY: UIAffine = [1, 0, 0, 1, 0, 0];
/** Canvas2D's initial state. */
const INITIAL: State = { fillStyle: "#000000", strokeStyle: "#000000", lineWidth: 1, globalAlpha: 1, font: "10px sans-serif", textAlign: "start", textBaseline: "alphabetic", matrix: IDENTITY };
const STYLES = ["fillStyle", "strokeStyle", "font", "textAlign", "textBaseline", "lineWidth", "globalAlpha"] as const;
const TEXT_ALIGNS: ReadonlySet<string> = new Set(["start", "end", "left", "right", "center"]);
const TEXT_BASELINES: ReadonlySet<string> = new Set(["top", "hanging", "middle", "alphabetic", "ideographic", "bottom"]);

const finite = (...v: number[]) => v.every(Number.isFinite);

/** `m · n` as affine maps (`n` applied first). */
function multiply(m: UIAffine, n: UIAffine): UIAffine {
  return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
}

/**
 * @internal ADR 0667: records a `<canvas>` element's drawing: its 2D context and its display list. `frame` says which
 * frame it is now (a new one starts a new list); `size` is the drawing's size in pixels (a clear over all of it starts
 * the list again).
 */
export class UICanvasRecorder implements UICanvasContext2D, UICanvasDrawing {
  private list: UICanvasCommand[] = [];
  private changes = 0;
  private frame = Number.NaN;
  private state: State = { ...INITIAL };
  private readonly stack: State[] = [];
  /** `save`s in the current list not yet restored (a `restore` past them sets the state instead). */
  private depth = 0;

  constructor(
    private readonly frameNow: () => number,
    private readonly size: () => { readonly width: number; readonly height: number },
  ) {}

  get commands(): readonly UICanvasCommand[] {
    return this.list;
  }

  get version(): number {
    return this.changes;
  }

  // --- State --------------------------------------------------------------------------------------

  get fillStyle(): string {
    return this.state.fillStyle;
  }
  set fillStyle(value: string) {
    this.style("fillStyle", String(value));
  }
  get strokeStyle(): string {
    return this.state.strokeStyle;
  }
  set strokeStyle(value: string) {
    this.style("strokeStyle", String(value));
  }
  get font(): string {
    return this.state.font;
  }
  set font(value: string) {
    this.style("font", String(value));
  }
  get lineWidth(): number {
    return this.state.lineWidth;
  }
  set lineWidth(value: number) {
    if (finite(value) && value > 0) this.style("lineWidth", value);
  }
  get globalAlpha(): number {
    return this.state.globalAlpha;
  }
  set globalAlpha(value: number) {
    if (finite(value) && value >= 0 && value <= 1) this.style("globalAlpha", value);
  }
  get textAlign(): UICanvasTextAlign {
    return this.state.textAlign;
  }
  set textAlign(value: UICanvasTextAlign) {
    if (TEXT_ALIGNS.has(value)) this.style("textAlign", value);
  }
  get textBaseline(): UICanvasTextBaseline {
    return this.state.textBaseline;
  }
  set textBaseline(value: UICanvasTextBaseline) {
    if (TEXT_BASELINES.has(value)) this.style("textBaseline", value);
  }

  save(): void {
    this.begin();
    this.stack.push({ ...this.state });
    this.depth++;
    this.record({ op: "save" });
  }

  restore(): void {
    this.begin();
    const saved = this.stack.pop();
    if (!saved) return;
    this.state = saved;
    if (this.depth > 0) {
      this.depth--;
      this.record({ op: "restore" });
    } else {
      // Saved in an earlier frame's list: this list never saw it, so the state is set instead.
      for (const k of STYLES) this.record({ op: k, value: saved[k] } as UICanvasCommand);
      this.record({ op: "setTransform", matrix: saved.matrix });
    }
  }

  translate(x: number, y: number): void {
    if (finite(x, y)) this.transform({ op: "translate", x, y }, [1, 0, 0, 1, x, y]);
  }

  rotate(angle: number): void {
    if (!finite(angle)) return;
    const c = Math.cos(angle), s = Math.sin(angle);
    this.transform({ op: "rotate", angle }, [c, s, -s, c, 0, 0]);
  }

  scale(x: number, y: number): void {
    if (finite(x, y)) this.transform({ op: "scale", x, y }, [x, 0, 0, y, 0, 0]);
  }

  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    if (!finite(a, b, c, d, e, f)) return;
    this.begin();
    const matrix: UIAffine = [a, b, c, d, e, f];
    this.state.matrix = matrix;
    this.record({ op: "setTransform", matrix });
  }

  resetTransform(): void {
    this.setTransform(1, 0, 0, 1, 0, 0);
  }

  // --- Drawing ------------------------------------------------------------------------------------

  clearRect(x: number, y: number, width: number, height: number): void {
    if (!finite(x, y, width, height)) return;
    this.begin();
    if (this.depth === 0 && this.coversAll(x, y, width, height)) {
      // Everything drawn so far is erased: the list starts again from the state.
      this.restart();
      this.changes++;
      return;
    }
    this.record({ op: "clearRect", x, y, width, height });
  }

  fillRect(x: number, y: number, width: number, height: number): void {
    this.box("fillRect", x, y, width, height);
  }

  strokeRect(x: number, y: number, width: number, height: number): void {
    this.box("strokeRect", x, y, width, height);
  }

  rect(x: number, y: number, width: number, height: number): void {
    this.box("rect", x, y, width, height);
  }

  beginPath(): void {
    this.bare("beginPath");
  }

  closePath(): void {
    this.bare("closePath");
  }

  fill(): void {
    this.bare("fill");
  }

  stroke(): void {
    this.bare("stroke");
  }

  moveTo(x: number, y: number): void {
    if (!finite(x, y)) return;
    this.begin();
    this.record({ op: "moveTo", x, y });
  }

  lineTo(x: number, y: number): void {
    if (!finite(x, y)) return;
    this.begin();
    this.record({ op: "lineTo", x, y });
  }

  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number, counterclockwise = false): void {
    if (!finite(x, y, radius, startAngle, endAngle) || radius < 0) return;
    this.begin();
    this.record({ op: "arc", x, y, radius, startAngle, endAngle, counterclockwise: !!counterclockwise });
  }

  fillText(text: string, x: number, y: number, maxWidth?: number): void {
    if (!finite(x, y) || (maxWidth !== undefined && !finite(maxWidth))) return;
    this.begin();
    this.record({ op: "fillText", text: String(text), x, y, maxWidth: maxWidth ?? null });
  }

  drawImage(image: string, x: number, y: number, width?: number, height?: number): void {
    if (!finite(x, y) || (width !== undefined && !finite(width)) || (height !== undefined && !finite(height))) return;
    this.begin();
    const sized = width !== undefined && height !== undefined;
    this.record({ op: "drawImage", image: String(image), x, y, width: sized ? width : null, height: sized ? height : null });
  }

  // --- Recording ----------------------------------------------------------------------------------

  /** The first call of a frame starts a new list. */
  private begin(): void {
    const now = this.frameNow();
    if (now === this.frame) return;
    this.frame = now;
    this.restart();
    this.changes++;
  }

  /** A new list (a new array: the last one may still be held by whoever drew it), starting from the current state. */
  private restart(): void {
    this.list = [];
    this.depth = 0;
    const s = this.state;
    for (const k of STYLES) if (s[k] !== INITIAL[k]) this.list.push({ op: k, value: s[k] } as UICanvasCommand);
    if (s.matrix.some((v, i) => v !== IDENTITY[i])) this.list.push({ op: "setTransform", matrix: s.matrix });
  }

  private record(command: UICanvasCommand): void {
    this.list.push(command);
    this.changes++;
  }

  private style<K extends (typeof STYLES)[number]>(key: K, value: State[K]): void {
    this.begin();
    if (this.state[key] === value) return;
    this.state[key] = value;
    this.record({ op: key, value } as UICanvasCommand);
  }

  private transform(command: UICanvasCommand, by: UIAffine): void {
    this.begin();
    this.state.matrix = multiply(this.state.matrix, by);
    this.record(command);
  }

  private bare(op: "beginPath" | "closePath" | "fill" | "stroke"): void {
    this.begin();
    this.record({ op });
  }

  private box(op: "fillRect" | "strokeRect" | "rect", x: number, y: number, width: number, height: number): void {
    if (!finite(x, y, width, height)) return;
    this.begin();
    this.record({ op, x, y, width, height });
  }

  /** True when a cleared rectangle covers the whole drawing (through a transform without turn or skew). */
  private coversAll(x: number, y: number, width: number, height: number): boolean {
    const [a, b, c, d, e, f] = this.state.matrix;
    if (b !== 0 || c !== 0) return false;
    const x0 = a * x + e, x1 = a * (x + width) + e, y0 = d * y + f, y1 = d * (y + height) + f;
    const { width: w, height: h } = this.size();
    return Math.min(x0, x1) <= 0 && Math.min(y0, y1) <= 0 && Math.max(x0, x1) >= w && Math.max(y0, y1) >= h;
  }
}
