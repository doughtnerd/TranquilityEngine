// Node and mesh names as the model import pipeline keeps them (ADR 0088, 0118).
import type { Object3D } from "three";
import { uniqueName } from "../core/uniqueName";

/** A node name as the engine keeps it in paths (no `#`, `/`, `\` or quotes). */
export const safeName = (name: string) => name.replace(/[#/\\"']/g, "_");

/** The names of the nodes between the root and `o` (both left out), outermost first; unnamed ones skipped. */
export function ancestry(o: Object3D, root: Object3D): string[] {
  const out: string[] = [];
  for (let p = o.parent; p && p !== root; p = p.parent) if (p.name) out.unshift(safeName(p.name));
  return out;
}

/** A mesh name not in `used` (which it joins): `raw` made safe, else with `_2`, `_3`… */
export function meshName(raw: string, used: Set<string>): string {
  const name = uniqueName(raw.replace(/[#/\\"']/g, "_").trim() || "mesh", used, { format: (stem, n) => `${stem}_${n}`, first: 2 });
  used.add(name);
  return name;
}

