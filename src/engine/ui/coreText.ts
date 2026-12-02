/**
 * ADR 0515: how the UI core sizes text for the layout engine (ADR 0434: a text-bearing element is a measured leaf) and
 * lays inline runs out (ADR 0429), through the host's text measuring (the drawing backend's), else estimates (Node).
 * Not public API.
 */
import type { MeasureInput } from "./taffy/layoutTree";
import type { UISelect, UITextArea } from "./components";
import { sameTextMeasure, sameTextRun, textRunOf, type UIInlineAtomSizes } from "./elementKinds";
import { selectLabels } from "./formControls";
import { fontEpoch } from "./fonts";
import { ESTIMATED_CHAR_EM, estimateText } from "./layout";
import { INLINE_ASCENT, INLINE_DESCENT, inlineFont, layoutInline, type RunMeasure, type UIInlineLayout } from "./text/inlineLayout";
import type { TextMeasureRequest, UICoreHost, UITextRun } from "./uiCoreTypes";
import type { Entry, MeasuredText } from "./coreEntries";

/** A run's first line's baseline down from its top: half the leading, then the font's ascent (as text is drawn, 0432). */
export function firstBaseline(run: UITextRun): number {
  const fs = run.fontSize, lh = fs * run.lineHeight;
  return (lh - (INLINE_ASCENT + INLINE_DESCENT) * fs) / 2 + INLINE_ASCENT * fs;
}

export class UITextMeasure {
  constructor(
    private readonly host: UICoreHost,
    /** ADR 0432: atomic inline boxes' sizes, from their own layouts, for their texts' runs. */
    private readonly atomSizes: UIInlineAtomSizes,
  ) {}

  /** ADR 0429: a string's width in a run's font: the host's exact measure, else an estimate (Node). */
  readonly runWidth: RunMeasure = (text, run) => {
    const exact = this.host.measureRunWidth?.(text, inlineFont(run));
    if (exact !== undefined) return exact;
    let n = 0;
    for (const _ of text) n++;
    return n * ESTIMATED_CHAR_EM * run.fontSize;
  };

  /** A text run's size at `maxWidth` as the host measures it, else estimated. */
  measureText(r: TextMeasureRequest): { width: number; height: number } {
    return this.host.measureText?.(r) ?? estimateText(r);
  }

  /** ADR 0429: a text run with inline runs laid out at `maxWidth` (and aligned in `alignWidth`). */
  layoutRuns(run: UITextRun, maxWidth: number, alignWidth?: number): UIInlineLayout {
    return layoutInline(run.runs!, { maxWidth: run.wrap === "none" ? Infinity : maxWidth, alignWidth, wrap: run.wrap, lineHeight: run.lineHeight, align: run.align, direction: run.direction, fontSize: run.fontSize, keepTrailingBreak: !!run.editable, boxes: run.boxes }, this.runWidth);
  }

  /**
   * The text run is the measure's dirty signature: a changed run, or a font arriving (which changes every text's size),
   * measures again. An unchanged run keeps its object, so `elements()` compare it by identity. True when the text has to
   * be measured again (its size may change).
   */
  updateRun(entry: Entry): boolean {
    const c = entry.comp;
    const run = textRunOf(c, this.atomSizes)!;
    const epoch = fontEpoch();
    // ADR 0428: a select's size follows every option's label, a text area's its rows.
    const key = entry.kind === "select" ? selectLabels(c as UISelect).join("\u0000") : entry.kind === "textarea" ? String((c as UITextArea).rows) : undefined;
    if (!sameTextRun(run, entry.run) || epoch !== entry.measuredEpoch || key !== entry.measureKey) {
      // ADR 0429: runs that changed only colour, decoration or background (a link's hover) are drawn again, not measured.
      const remeasure = !sameTextMeasure(run, entry.run) || epoch !== entry.measuredEpoch || key !== entry.measureKey;
      entry.run = run;
      entry.measuredEpoch = epoch;
      entry.measureKey = key;
      if (remeasure) {
        entry.measured?.clear();
        entry.node.markDirty();
        return true;
      }
    }
    return false;
  }

  /**
   * ADR 0434: a measured leaf's size for the layout engine. A known width is kept (the text wraps to it); otherwise the text
   * wraps to the room (none under a max-content constraint, every chance under a min-content one) and its width is CSS's
   * shrink-to-fit width, min(max-content, max(min-content, room)): text that wrapped takes the whole room, not its widest line.
   */
  measureNode(entry: Entry, input: MeasureInput): MeasuredText {
    if (input.knownWidth !== undefined) return { ...this.measureCached(entry, input.knownWidth), width: input.knownWidth };
    const room = input.availableWidth === -Infinity ? 0 : input.availableWidth;
    const size = this.measureCached(entry, room);
    if (!Number.isFinite(room) || size.width >= room) return size;
    return this.measureCached(entry, Infinity).width > room ? { ...size, width: room } : size;
  }

  /** `measure`, remembered per width until the entry is marked dirty. */
  private measureCached(entry: Entry, maxWidth: number): MeasuredText {
    const cache = (entry.measured ??= new Map());
    let size = cache.get(maxWidth);
    if (!size) cache.set(maxWidth, (size = this.measure(entry, maxWidth)));
    return size;
  }

  /**
   * Measure the entry's text run, wrapped to `maxWidth` unless it doesn't wrap, with its first line's baseline down from
   * its content box's top (ADR 0434: what `align-items: baseline` lines up). An empty plain text has no line, so none.
   */
  private measure(entry: Entry, maxWidth: number): MeasuredText {
    const run = entry.run;
    if (!run) return { width: 0, height: 0 };
    const measure = (r: TextMeasureRequest) => this.measureText(r);
    const lineHeight = run.fontSize * run.lineHeight;
    // ADR 0428: a select fits its widest option's label; a text area is `rows` lines tall whatever its text (which scrolls).
    if (entry.kind === "select") {
      let width = 0;
      for (const text of selectLabels(entry.comp as UISelect)) width = Math.max(width, measure({ ...run, text, maxWidth: Infinity }).width);
      return { width, height: lineHeight, baseline: firstBaseline(run) };
    }
    if (entry.kind === "textarea") {
      const rows = Math.max(1, Math.round((entry.comp as UITextArea).rows) || 1);
      return { width: Number.isFinite(maxWidth) ? maxWidth : 20 * run.fontSize * ESTIMATED_CHAR_EM, height: rows * lineHeight, baseline: firstBaseline(run) };
    }
    // ADR 0429: inline runs measure together, as they're laid out and drawn.
    if (run.runs) {
      const laid = this.layoutRuns(run, maxWidth);
      return { width: laid.width, height: laid.height, baseline: laid.lines[0]?.baseline };
    }
    // An empty text (once its white space has collapsed) has no line box, as an empty block in CSS: 0 × 0.
    if (entry.kind === "text" && run.text === "") return { width: 0, height: 0 };
    const request: TextMeasureRequest = { ...run, maxWidth: run.wrap === "none" ? Infinity : maxWidth };
    return { ...measure(request), baseline: firstBaseline(run) };
  }
}
