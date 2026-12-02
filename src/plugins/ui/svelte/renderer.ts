/**
 * The engine's Svelte renderer (ADR 0423): `createRenderer` from `svelte/renderer`, whose nodes become UI
 * core elements through the UI core's external tree host (`engine/ui/host/UIHost.ts`). Compiled UI
 * components import it (`experimental.customRenderer`, as `myco/ui-renderer`); `UIView` loads it on demand,
 * so games without Svelte UI never download Svelte.
 *
 * - **Tags are HTML names**, mapped onto UI elements (`engine/ui/host/htmlTags.ts`): `div`, `section`,
 *   `nav`… → Panel; `span`, `p`, `h1`–`h6`, `label` → Text; `img` → Image; `button` → Button; `input` →
 *   InputField; (ADR 0430) `svg` → Svg, `video` → Video, `audio` → Audio. Unknown tags warn once and are Panels. The
 *   cascade matches the tag as written.
 * - **Inline SVG (ADR 0430).** An `<svg>`'s descendants (`path`, `rect`, `circle`, `g`, `text`, `use`, gradients…) aren't
 *   UI elements: the renderer keeps them as nodes and writes the subtree as SVG text to the `<svg>`'s `UISvg.markup`
 *   whenever anything in it changes; the drawing layer rasterises it. Only the `<svg>` itself is styled by the cascade
 *   (its size, `color` for `currentColor`); shapes take their paint from attributes and inline styles. Pointer events on
 *   the `<svg>` go on to the shape under them (`svgShapeAt`: geometry and `pointer-events`), through its groups. Shapes
 *   have `getTotalLength()`/`getPointAtLength()`, and `draw` writes its stroke dashes into the subtree each frame.
 * - **Media (ADR 0430).** `<video>` and `<audio>` nodes have the media API (`play`, `pause`, `currentTime`, `duration`,
 *   `paused`, `ended`, `volume`, `muted`, `playbackRate`, `loop`…) over their `UIVideo`/`UIAudio`, media events
 *   (`onplay`, `onended`, `ontimeupdate`…) and Svelte's media bindings through `bind`. `src` (or a `<source>` child's),
 *   `autoplay`, `loop` and `muted` attributes are fields.
 * - **Attributes are component fields** in kebab-case (ADR 0077), converted by the cascade as markup
 *   attributes are; `class`, `id` and `style` (Svelte's `class:` and `style:` arrive inside them) feed the
 *   cascade. Typed values pass as CSS text (a `Color` becomes `rgba(…)`). `img src` is the image, and
 *   `disabled` makes a button or field not interactable. HTML-only attributes (`type`, `name`, `for`,
 *   `alt`, `title`, `role`, `tabindex`, `aria-*`, `data-*`) stay on the node and don't reach the cascade.
 * - **Text.** Text inside a Text element (and inside elements nested in one, as `<p>Hi <b>you</b></p>`) is
 *   its text. Anywhere else, text with something other than whitespace is a Text element of its own (a
 *   button's label). Whitespace is collapsed as UI markup does. Comments (Svelte's anchors) are never built.
 * - **Events** are the UI core's (ADR 0309) with DOM names: `onclick`, `oninput`, `onchange`, `onsubmit`,
 *   `onfocus`, `onblur`, `onpointerenter`, `onpointerleave` (and `onmouseenter`/`onmouseleave`), and (ADR 0426)
 *   `onpointerdown`/`up`/`move`/`over`/`out`/`cancel` (and their `onmouse…` names), `ondblclick`, `oncontextmenu`,
 *   `onwheel`, `onkeydown`/`onkeyup` (on the focused element), `onfocusin`/`onfocusout`, `onscroll`/`onscrollend`
 *   (ADR 0427) and drags, as event attributes or legacy `on:` directives (with their modifiers). They travel through
 *   the nodes' ancestors in capture (`onclickcapture`, `addEventListener(…, { capture: true })`), target and bubble
 *   phases, then, bubbling out of the view, through `<svelte:body>`, `<svelte:document>` and `<svelte:window>`. A
 *   handler gets a `UIHostEvent` whose `target` is the node it happened on and `currentTarget` the node listening
 *   (so `e.currentTarget.value` reads a field, as on the web), and whose `element` is the hosted UI element. Listeners
 *   of any other type are kept for `dispatchEvent` (an action's custom event), which propagates the same way.
 * - **The patch's hooks** (`patches/svelte+5.59.2.patch`, `docs/architecture/svelte-patch.md`): `bind`
 *   (`bind:value` on `input`; the window's and document's bindings), `globalTarget` (`<svelte:window>`,
 *   `<svelte:document>` and `<svelte:body>` are `globalTargets.ts`'s targets, fed from the device snapshot and
 *   the canvas; `<svelte:head>` content goes into a head node nothing shows, and its `<title>` sets the page's
 *   title), `addStyles` (`css: 'injected'`, as rule data parsed when the component compiled), and `animate` and
 *   `measure` (`transition:`, `in:`, `out:`, `animate:` and `svelte/transition`: keyframes played on the UI animator,
 *   and geometry laid out when read; `animation.ts`).
 * - **Nodes offer an Element subset** for actions, attachments and `bind:this`: `setAttribute`/
 *   `getAttribute`/`removeAttribute`/`hasAttribute`/`getAttributeNames`, `classList`, `style` (also by
 *   camel-case property), `dataset`, `addEventListener`/`removeEventListener`/`dispatchEvent`, `focus`/`blur`
 *   (the UI's focus, ADR 0340), `getBoundingClientRect` (transformed, in canvas UI pixels), `closest`/`matches`/
 *   `querySelector`/`querySelectorAll`, `contains`, `parentElement`/`parentNode`/`children`/`childNodes`/
 *   `firstElementChild`/`lastElementChild`/`nextElementSibling`/`previousElementSibling` (and the node
 *   versions), `value`, `tagName`, `textContent`, `innerHTML` (read-only), `isConnected`, `element` (the
 *   hosted UI element), and (ADR 0427) `scrollTop`/`scrollLeft`, `scrollWidth`/`scrollHeight`/`clientWidth`/
 *   `clientHeight`, `scrollTo`, `scrollBy` and `scrollIntoView`, and (ADR 0667) a `<canvas>`'s `getContext("2d")`.
 * - **`t()`** from "myco" is reactive in components: the renderer installs a reactive read of `Locale.epoch`.
 *
 * Svelte builds a template instance as a detached subtree and inserts it; the hosted elements are made
 * when a subtree is connected to a mounted view, and the subtree is styled once, at once. An `insert` of a
 * node already in the same view is a move (a keyed `{#each}` reorder keeps its GameObjects).
 *
 * The renderer's parts (ADR 0512), each a module in this folder: `nodes.ts` (the node tree and its Element subset),
 * `rendererHooks.ts` (`createRenderer`'s operations and the patch's hooks), `hostSync.ts` (building and dropping hosted
 * elements), `hostAttributes.ts`, `text.ts`, `svg.ts`, `media.ts`, `eventRelay.ts` and `domEvents.ts`, `formDefaults.ts`
 * and `bindings.ts`, `htmlContent.ts`, `page.ts` (the global targets and the head), `styles.ts` and `mount.ts`. This
 * file is the one compiled components and `UIView` import.
 */
/// <reference path="./svelte-modules.d.ts" />
export { default } from "./rendererHooks";
export { UIRenderComment, UIRenderElement, UIRenderFragment, UIRenderText } from "./nodes";
export { useHtmlParser, type InlineHtmlNode } from "./htmlContent";
export { addStyles, injectStyles } from "./styles";
export { componentOf, mountView, type MountedView, type MountViewOptions } from "./mount";
