/**
 * The DOM's attribute views on a Svelte renderer node (ADR 0423): `classList`, `style` (by kebab-case and camel-case
 * name) and `dataset`, each reading and rewriting the node's attributes through its Element methods.
 */
import { kebabCase } from "../../../engine/ui/document/propertyNames";

/** What the views read and write: an element's attributes. */
export interface AttributeOwner {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: unknown): void;
  removeAttribute(name: string): void;
  hasAttribute(name: string): boolean;
  getAttributeNames(): string[];
}

/** An element's classes, as the DOM's `classList`: changes rewrite its `class` attribute. */
export class RenderClassList {
  constructor(private readonly el: AttributeOwner) {}
  private get list(): string[] {
    return (this.el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
  }
  private write(list: string[]): void {
    this.el.setAttribute("class", list.join(" "));
  }
  contains(name: string): boolean {
    return this.list.includes(name);
  }
  add(...names: string[]): void {
    const list = this.list;
    const add = [...new Set(names)].filter((n) => !list.includes(n)); // each name once, as the DOM's
    if (add.length) this.write([...list, ...add]);
  }
  remove(...names: string[]): void {
    const list = this.list;
    const kept = list.filter((n) => !names.includes(n));
    if (kept.length !== list.length) this.write(kept);
  }
  toggle(name: string, force?: boolean): boolean {
    const has = this.contains(name);
    const want = force ?? !has;
    if (want && !has) this.add(name);
    else if (!want && has) this.remove(name);
    return want;
  }
  get length(): number {
    return this.list.length;
  }
  get value(): string {
    return this.list.join(" ");
  }
  toString(): string {
    return this.value;
  }
}

/** An element's inline style, as the DOM's `style`: changes rewrite its `style` attribute. */
export class RenderStyle {
  constructor(private readonly el: AttributeOwner) {}
  private read(): Map<string, string> {
    const out = new Map<string, string>();
    for (const decl of (this.el.getAttribute("style") ?? "").split(";")) {
      const colon = decl.indexOf(":");
      if (colon > 0) out.set(decl.slice(0, colon).trim(), decl.slice(colon + 1).trim());
    }
    return out;
  }
  private write(map: Map<string, string>): void {
    // As the DOM serialises it (`a: 1; b: 2;`); removing the last property leaves `style=""`, as there.
    this.el.setAttribute("style", [...map].map(([k, v]) => `${k}: ${v};`).join(" "));
  }
  get cssText(): string {
    return this.el.getAttribute("style") ?? "";
  }
  set cssText(text: string) {
    if (text) this.el.setAttribute("style", text);
    else this.el.removeAttribute("style");
  }
  getPropertyValue(name: string): string {
    return this.read().get(name) ?? "";
  }
  setProperty(name: string, value: string | null): void {
    if (value === null || value === "") return void this.removeProperty(name);
    const map = this.read();
    map.set(name, value);
    this.write(map);
  }
  removeProperty(name: string): string {
    const map = this.read();
    const old = map.get(name);
    if (old === undefined) return ""; // nothing removed: the attribute stays as it is
    map.delete(name);
    this.write(map);
    return old;
  }
}

/** `backgroundColor` → `background-color` (`cssFloat` → `float`). */
function kebab(name: string): string {
  return name === "cssFloat" ? "float" : kebabCase(name);
}

/** A `RenderStyle` that also reads and writes properties by camel-case name, as a `CSSStyleDeclaration` does. */
export function styleProxy(style: RenderStyle): RenderStyle {
  return new Proxy(style, {
    get(target, key, receiver) {
      if (typeof key !== "string" || key in target) return Reflect.get(target, key, receiver);
      return target.getPropertyValue(kebab(key));
    },
    set(target, key, value, receiver) {
      if (typeof key !== "string" || key in target) return Reflect.set(target, key, value, receiver);
      target.setProperty(kebab(key), value === null || value === undefined ? null : String(value));
      return true;
    },
  });
}

/** `fooBar` ↔ `data-foo-bar`. */
export function datasetProxy(el: AttributeOwner): Record<string, string | undefined> {
  // HTML's rule: each capital letter is `-` and the letter in lower case (`cssFloat` is `data-css-float`; `float` is only CSS's).
  const attr = (key: string) => `data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
  return new Proxy({} as Record<string, string | undefined>, {
    get: (_, key) => (typeof key === "string" ? (el.getAttribute(attr(key)) ?? undefined) : undefined),
    set: (_, key, value) => {
      if (typeof key === "string") el.setAttribute(attr(key), String(value));
      return true;
    },
    deleteProperty: (_, key) => {
      if (typeof key === "string") el.removeAttribute(attr(key));
      return true;
    },
    has: (_, key) => typeof key === "string" && el.hasAttribute(attr(key)),
    ownKeys: () => el.getAttributeNames().filter((n) => n.startsWith("data-")).map((n) => n.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())),
    getOwnPropertyDescriptor: (_, key) => (typeof key === "string" && el.hasAttribute(attr(key)) ? { value: el.getAttribute(attr(key)), enumerable: true, configurable: true, writable: true } : undefined),
  });
}
