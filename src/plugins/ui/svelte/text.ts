/**
 * Text in text elements (ADR 0429, 0432): a text element's (or inline run's) content written to its hosted element,
 * as its own text or as text pieces beside inline children; and an editable text's nodes taking the player's edit.
 */
import { UIText } from "../../../engine/ui/components";
import { UIRenderElement, UIRenderText, type UINode, type UIParent } from "./nodes";
import { holdsText, hostedBefore } from "./tree";

/**
 * A text element's (or run's) content changed: write its text. ADR 0429: with inline children, its text nodes become text
 * pieces (runs of it beside them) and its own text is empty; with text only, that's its text (collapsed: trimmed for a
 * text element, ends kept for a run, which the text's layout joins; kept as typed when editable). A `<br>` is a line break.
 */
export function refreshText(el: UIRenderElement | null): void {
  if (!el?._hosted) return;
  const tree = el._hosted.tree;
  if (el.localName.toLowerCase() === "br") return tree.setText(el._hosted, "\n");
  // An empty Text with a `text` attribute shows the attribute (its white space as the text's `white-space` says, ADR 0432).
  if (el._children.length === 0 && el.hasAttribute("text")) return;
  if (el._children.some((c) => c instanceof UIRenderElement)) {
    tree.setText(el._hosted, "");
    for (const c of el._children) {
      if (!(c instanceof UIRenderText)) continue;
      const t = c.data; // ADR 0432: as written; the UI core applies `white-space` (an editable text keeps it as typed)
      if (!c._hosted) {
        if (t === "") continue;
        c._hosted = tree.create("#text", "Text", el._hosted, hostedBefore(c), new Map(), { synthetic: true });
        tree.setText(c._hosted, t);
        tree.restyle(c._hosted);
      } else tree.setText(c._hosted, t);
    }
    return;
  }
  for (const c of el._children) {
    if (c instanceof UIRenderText && c._hosted) {
      tree.remove(c._hosted);
      c._hosted = null;
    }
  }
  const flat = el.textContent;
  tree.setText(el._hosted, flat);
}

/**
 * ADR 0429: an editable text the player edited: its nodes take the text the UI core wrote into its runs' components (each
 * text piece's, or a text-only element's own), so its `input` listeners read what was typed.
 */
export function reconcileEdit(el: UIRenderElement): void {
  const comp = el._hosted?.component;
  if (!(comp instanceof UIText) || el.localName.toLowerCase() === "br") return;
  if (el._children.some((c) => c instanceof UIRenderElement)) {
    for (const c of el._children) {
      if (c instanceof UIRenderText) {
        const piece = c._hosted?.component;
        if (piece instanceof UIText && piece.text !== c.data) c.data = piece.text;
      } else if (c instanceof UIRenderElement) reconcileEdit(c);
    }
    return;
  }
  if (el.textContent === comp.text) return;
  const texts = el._children.filter((c): c is UIRenderText => c instanceof UIRenderText);
  if (texts.length) {
    texts[0].data = comp.text;
    for (const t of texts.slice(1)) t.data = "";
  } else if (comp.text !== "") {
    const t = new UIRenderText(comp.text);
    t._parent = el;
    el._children.push(t);
  }
}

/** A node's text again, if it holds text. */
export function refreshTextOf(node: UINode | UIParent | null): void {
  if (holdsText(node)) refreshText(node);
}

/** ADR 0429: `el` and every text-holding element in it write their text again (`contenteditable` changed how it's kept). */
export function refreshTexts(el: UIRenderElement): void {
  if (holdsText(el)) refreshText(el);
  for (const c of el._children) if (c instanceof UIRenderElement) refreshTexts(c);
}
