/**
 * Node references written by element id (ADR 0340, 0519): `nav-up`, `nav-down`, `nav-left`, `nav-right` and
 * `first-selected` set their field to the node of the element in the same tree with that id (`"play"` or `"#play"`),
 * or null. A tree notes which elements have them as attributes change, and resolves them all again (once the tree or
 * an id changed) before its restyle is done.
 */
import type { MarkupAttribute } from "../document/types";
import { requireCascade } from "./hostCascade";
import { walk, type UIHostElement } from "./hostElement";
import type { ComponentClass } from "./hostValues";
import { warnOnce } from "./hostWarnings";

/** Whether attributes name another element by id: a cheap name test first ("n…", "f…"), as attributes change often. */
function hasReferenceAttribute(attributes: ReadonlyMap<string, string>): boolean {
  for (const name of attributes.keys()) {
    const n = name.charCodeAt(0);
    if ((n === 110 || n === 102) && requireCascade().referenceField({ name } as MarkupAttribute) !== null) return true;
  }
  return false;
}

/** One tree's node references. */
export class UIHostReferences {
  /** Elements with reference attributes, with the fields they set. */
  private readonly referencing = new Map<UIHostElement, Set<string>>();
  private dirty = false;

  /** `el`'s attributes are about to become `attributes` (call before its id changes): note what that changes. */
  attributesChanging(el: UIHostElement, attributes: ReadonlyMap<string, string>): void {
    if (this.referencing.has(el) || hasReferenceAttribute(attributes)) {
      if (!this.referencing.has(el)) this.referencing.set(el, new Set());
      this.dirty = true;
    } else if (this.referencing.size && (attributes.get("id") || null) !== el._target.id) this.dirty = true; // an id others name
  }

  /** `el` was removed. */
  forget(el: UIHostElement): void {
    this.referencing.delete(el);
  }

  /** A subtree was removed: an id something named may be gone. */
  removed(): void {
    if (this.referencing.size) this.dirty = true;
  }

  /** Set every reference field again from the ids in the tree under `root`, when something changed since the last time. */
  resolve(root: UIHostElement): void {
    if (!this.dirty) return;
    this.dirty = false;
    if (!this.referencing.size) return;
    const P = requireCascade();
    const byId = new Map<string, UIHostElement>();
    walk(root, (e) => {
      if (e._alive && e._target.id && !byId.has(e._target.id)) byId.set(e._target.id, e);
    });
    for (const [el, set] of [...this.referencing]) {
      if (!el._alive) {
        this.referencing.delete(el);
        continue;
      }
      const comp = el._comp as unknown as Record<string, unknown>;
      const fields = P.fieldsOf(el._comp.constructor as ComponentClass);
      const now = new Set<string>();
      for (const [name, value] of el._attributes) {
        const field = P.referenceField({ name } as MarkupAttribute);
        if (!field) continue;
        if (!fields.has(field)) {
          warnOnce(`<${el.tag} ${name}>: <${el.tag}> has no field "${name}".`);
          continue;
        }
        const id = value.trim().replace(/^#/, "");
        const target = id ? byId.get(id) : undefined;
        if (id && !target) warnOnce(`<${el.tag} ${name}="${value}">: there's no element with id "${id}".`);
        comp[field] = target?._node ?? null;
        now.add(field);
      }
      for (const field of set) if (!now.has(field)) comp[field] = null; // the attribute went
      if (now.size) this.referencing.set(el, now);
      else this.referencing.delete(el);
    }
  }
}
