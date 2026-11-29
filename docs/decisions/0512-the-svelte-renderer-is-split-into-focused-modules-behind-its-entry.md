# 0512. The Svelte renderer is split into focused modules behind its entry

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0423, 0426, 0428, 0429, 0430, 0432, 0425

## Context

`src/plugins/ui/svelte/renderer.ts`, the engine's Svelte renderer (ADR 0423), was the biggest file in `src/`: 2,624 lines
and 21 imports (13 engine files, 4 Svelte modules, 4 siblings). It held about a dozen jobs: the node classes and their
Element subset, the DOM attribute views (`classList`, `style`, `dataset`), event tables and propagation, HTML's rules as
data, building and dropping hosted UI elements, text runs, inline SVG, media, HTML's form defaults, Svelte's bindings,
inline HTML, the global targets and head, styles, mounting, and `createRenderer`'s operations. Everything could reach
everything, so the parts had no stated interfaces. Two pieces of knowledge were copied: "give a hosted element its
attributes again" was written out six times, and "relay every UI event a node listens for" twice.

Compiled components import the file as `myco/ui-renderer`, `UIView` and the conformance harness import it by path, and the
player's UI host entry (ADR 0425, `vite.shared.ts`) follows its relative imports to find the engine names it uses.

## Decision

We split the renderer into modules in the same folder, each owning one job, and keep `renderer.ts` as the entry with
the same exports (`default` renderer, `UIRenderElement`/`Fragment`/`Text`/`Comment`, `useHtmlParser`, `InlineHtmlNode`,
`addStyles`, `injectStyles`, `componentOf`, `mountView`, `MountedView`, `MountViewOptions`).

| Module | Owns |
|---|---|
| `nodes.ts` | the node classes and their Element subset; `treeOf`, `svgRootOf` |
| `tree.ts` | where a node sits: text element, run, leaf, media; hosted parent and next hosted sibling; `detach` |
| `attributeViews.ts` | `classList`, `style`, `dataset` over an `AttributeOwner` |
| `htmlRules.ts` | HTML's tags, attributes, namespaces, escaping, white-space collapsing; focusable and leaf UI tags |
| `domEvents.ts` | DOM type → UI event (`uiEventOf`), `DOM_TYPES_OF`, `POSITIONED`, `runListeners`, `setEventField` |
| `eventRelay.ts` | relaying UI events from hosted elements to listeners (`attachDispatcher`, `relayListenedEvents`), SVG retargeting |
| `hostAttributes.ts` | the attributes a hosted element gets; `rewriteHostAttributes` (the one place that writes them) |
| `hostSync.ts` | `materialize`, `forget`, `dematerialize`, `retag`, `attributeChanged`, an input button's label |
| `text.ts` | text elements' content and runs; an editable text taking the player's edit |
| `svg.ts`, `media.ts` | inline SVG (ADR 0430); `<video>`/`<audio>` fields, relays and bindings |
| `formDefaults.ts`, `bindings.ts` | HTML's defaults and selectedness (ADR 0428); Svelte's element bindings |
| `htmlContent.ts`, `styles.ts` | `{@html}`/`innerHTML` and the parser registry; external and injected CSS |
| `page.ts`, `mount.ts` | global targets, head, mounted trees, hosted-node map; `mountView` |
| `rendererHooks.ts` | `createRenderer`'s operations and the patch's hooks; wires the rest |

**The nodes don't depend on the renderer.** An element's Element methods (`setAttribute`, `textContent`, `innerHTML`,
`addEventListener`, `defaultValue`, `ownerDocument`, `dispatchEvent` leaving the view) go through a port that
`rendererHooks.ts` provides once:

```ts
export interface NodeHost {
  insert(parent: UIParent, node: UINode | UIRenderFragment, anchor: UINode | null): void;
  remove(node: UINode): void;
  setAttribute(el: UIRenderElement, name: string, value: unknown): void;
  removeAttribute(el: UIRenderElement, name: string): void;
  addEventListener(el, type, handler, options?): void;
  removeEventListener(el, type, handler, options?): void;
  htmlFragment(html: string): UIRenderFragment;
  setDefault(el: UIRenderElement, key: "defaultValue" | "defaultChecked", value: unknown): void;
  readonly document: unknown;
  bubbleOut(event: Propagating, types: readonly string[]): void;
}
export function useNodeHost(renderer: NodeHost): void;
```

Modules lower in the order import higher ones by type only (`domEvents`, `media` → `nodes`), so there is no runtime
import cycle in the folder.

## Alternatives considered

- **Leave one file** — every part stays able to reach every other; the copies stay.
- **Let `nodes.ts` import the renderer and the page** (an ES module cycle that works because the uses are at call time)
  — rejected: a cycle is one module in disguise, and the order modules evaluate in would decide whether it works.
- **A subfolder** — the folder already holds only the renderer and its helpers (`animation.ts`, `timing.ts`,
  `globalTargets.ts`); a subfolder would move those import paths too, for nothing.

## Consequences

**Positive**
- The biggest module is `nodes.ts` (1,012 lines, 14 imports, one job: the Element subset); every other part is
  under 300 lines. `rendererHooks.ts` imports the most (25), as the place that wires them.
- Writing a hosted element's attributes and relaying listened event types each have one function.
- The engine files the folder imports are the same 17; the folder's edges to other folders are unchanged.

**Behaviour changed on purpose (bugs fixed, `renderer.test.ts`)**
- `classList.add("a", "a")` added the class twice; it adds each name once, as the DOM does.
- `dataset.cssFloat` read and wrote `data-float` (the style proxy's `cssFloat` → `float` rule); it is `data-css-float`.
- Attribute and event names that are `Object.prototype` members were read from the lookup tables as if they were
  entries: `setAttribute("constructor", "x")` on a checkbox was taken for a default (it checked the box and stored no
  attribute), and `setAttribute("toString", true)` removed the attribute. The tables are read by own key only
  (`DEFAULT_KEYS` is a `Map`; `uiEventOf`, `BOOLEAN_KEYWORDS` and the media bindings use `Object.hasOwn`).

**Negative / costs**
- More files to open for a change that crosses parts; the module map in `renderer.ts`'s header says where each is.
- `NodeHost` is set at load time by `rendererHooks.ts`: a node made before the renderer module loads can't change
  itself (nothing does that: the entry loads the renderer first).

## Deprecates

Nothing. Dead helpers removed: `hostedTag` (it returned `_uiTag`), `rootText` and `isEditable` (unused).

## Open questions

- `nodes.ts` could shed its media and form-field members into delegating helpers if it grows past ~1,000 lines again.

## References

- `src/plugins/ui/svelte/renderer.ts` and the modules beside it; `docs/architecture/svelte-patch.md`.
- Svelte conformance (`npm run test:svelte-conformance`): 1,278 of 1,278 in-scope fixtures pass before and after,
  the same result for every fixture.
