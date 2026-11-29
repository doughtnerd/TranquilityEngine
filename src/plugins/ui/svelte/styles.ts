/**
 * A compiled component's CSS (ADR 0423), as rule data parsed when it compiled: `css: 'external'` joins every view's
 * cascade when the module is imported; `css: 'injected'` waits, by scoping hash, for the renderer's `addStyles` hook.
 */
import { setUIHostStyles } from "../../../engine/ui/host/UIHost";
import type { UIStylesheet } from "../../../engine/ui/document/types";

/**
 * What a compiled component (or a `.css` file it imports) calls when it's imported: its CSS (`css: 'external'`),
 * parsed into rule data when it compiled, joins every view's cascade.
 */
export function addStyles(file: string, css: UIStylesheet): void {
  setUIHostStyles(file, css);
}

/** `css: 'injected'` styles parsed when their component compiled, by scoping hash: what the `addStyles` hook registers when one is created. */
const injected = new Map<string, UIStylesheet>();

/**
 * What a compiled component with `css: 'injected'` calls when it's imported: its CSS as rule data (parsed when it
 * compiled; games ship no CSS parser), registered by the renderer's `addStyles` hook once the component is created.
 */
export function injectStyles(hash: string, css: UIStylesheet): void {
  injected.set(hash, css);
}

/** The `css: 'injected'` rule data registered for a scoping hash, if its component's module was imported. */
export function injectedStyles(hash: string): UIStylesheet | undefined {
  return injected.get(hash);
}

