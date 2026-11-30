// Node and mesh names as the model import pipeline keeps them (ADR 0088, 0118).
import type { Object3D } from "three";
import { UNDERSCORED, uniqueName } from "../core/uniqueName";

/** A node name as the engine keeps it in paths (no `#`, `/`, `\` or quotes). */
export const safeName = (name: string) => name.replace(/[#/\\"']/g, "_");

/** The names of the nodes between the root and `o` (both left out), outermost first; unnamed ones skipped. */
export function ancestry(o: Object3D, root: Object3D): string[] {
  const out: string[] = [];
  for (let p = o.parent; p && p !== root; p = p.parent) if (p.name) out.unshift(safeName(p.name));
  return out;
}

/**
 * Give siblings that share a name distinct ones (`Arm`, `Arm_2`…), so each stays its own model node: node paths are
 * names (ADR 0118), and FBXLoader, unlike glTF's loader, leaves duplicates. The first keeps its name, so animation
 * tracks that bind by name (the first node with it) still reach it; a new name is one no node in the file has.
 */
export function separateSiblingNames(root: Object3D): void {
  const taken = new Set<string>();
  root.traverse((o) => {
    if (o.name) taken.add(o.name).add(safeName(o.name));
  });
  root.traverse((o) => {
    const seen = new Set<string>();
    for (const child of o.children) {
      if (!child.name) continue;
      const name = safeName(child.name);
      if (!seen.has(name)) {
        seen.add(name);
        continue;
      }
      child.name = uniqueName(name, taken, UNDERSCORED);
      taken.add(child.name);
      seen.add(child.name);
    }
  });
}

/** A mesh name not in `used` (which it joins): `raw` made safe, else with `_2`, `_3`… */
export function meshName(raw: string, used: Set<string>): string {
  const name = uniqueName(raw.replace(/[#/\\"']/g, "_").trim() || "mesh", used, { format: (stem, n) => `${stem}_${n}`, first: 2 });
  used.add(name);
  return name;
}

