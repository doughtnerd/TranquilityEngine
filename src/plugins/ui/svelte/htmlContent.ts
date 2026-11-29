/**
 * Inline HTML (ADR 0429): `{@html}`, `innerHTML` and `bind:innerHTML`, parsed by the inline HTML parser compiled
 * components register (`useHtmlParser`), into detached renderer nodes.
 */
import type { InlineHtmlNode } from "./htmlInline";
import { UIRenderComment, UIRenderElement, UIRenderFragment, UIRenderText } from "./nodes";
import { warnOnce } from "./warn";

/** What the inline HTML parser gives (`htmlInline.ts`): elements with their attributes, and text, scripts and handlers gone. */
export type { InlineHtmlNode };

/** The inline HTML parser, registered by compiled components that use `{@html}` or `bind:innerHTML` (so only those games load it). */
let htmlParser: ((html: string) => InlineHtmlNode[]) | null = null;

/**
 * ADR 0429: give the renderer the inline HTML parser (`myco/ui-html`'s `parseInlineHtml`). `compileSvelteUI` adds the call to
 * every component that uses `{@html}` or `bind:innerHTML`, so a game without either never loads the parser.
 */
export function useHtmlParser(parse: (html: string) => InlineHtmlNode[]): void {
  htmlParser = parse;
}

/** ADR 0429: an HTML string as detached renderer nodes in a fragment (an element's tag maps as the renderer maps tags). */
export function htmlFragment(html: string): UIRenderFragment {
  const fragment = new UIRenderFragment();
  const nodes = htmlParser
    ? htmlParser(html)
    : (warnOnce("{@html} and innerHTML need the inline HTML parser, which compileSvelteUI adds to components that use them; showing the text without its tags."), [{ kind: "text" as const, text: html.replace(/<[^>]*>/g, "") }]);
  const build = (n: InlineHtmlNode, parent: UIRenderElement | UIRenderFragment): void => {
    const node = n.kind === "text" ? new UIRenderText(n.text) : n.kind === "comment" ? new UIRenderComment(n.text) : new UIRenderElement(n.tag);
    if (node instanceof UIRenderElement && n.kind === "element") {
      for (const [k, v] of n.attributes) node._attrs.set(k, v);
      for (const c of n.children) build(c, node);
    }
    node._parent = parent;
    parent._children.push(node);
  };
  for (const n of nodes) build(n, fragment);
  return fragment;
}
