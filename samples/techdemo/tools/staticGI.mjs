// Static geometry bakes into the lightmaps, as Unreal's Static mobility does (ADR 0690 as amended 2026-12-19): every
// Mesh Renderer of a prefab that nothing moves contributes GI, unless its data says otherwise. The prefab writers
// (scenekit's `Tool.prefab`, `village.mjs`) run it on the nodes they write. Run by hand, it applies the rule to the
// prefabs already written, so they read as a fresh run of their tools would write them:
//
//   node samples/techdemo/tools/staticGI.mjs
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { SAMPLE } from "./lib.mjs";

/**
 * Components that move their node at runtime (Unreal's Movable): a dynamic or kinematic body, a joint, buoyancy, an
 * animator or skinned mesh, a trail, a nav agent, and the demo's scripts that pose or turn their node.
 */
const MOVERS = new Set([
  "engine.Animator", "engine.SkinnedMeshRenderer", "engine.Buoyancy", "engine.TrailRenderer", "engine.NavAgent",
  "engine.HingeJoint", "engine.BallJoint", "engine.RopeJoint", "engine.SliderJoint", "engine.SpringJoint", "engine.FixedJoint",
  "techdemo.Glide", "techdemo.PathSailer", "techdemo.LighthouseLens", "techdemo.Townsfolk", "techdemo.ArcadeGull", "techdemo.HarbourRunner",
]);
const moves = (c) => MOVERS.has(c.type) || (c.type === "engine.RigidBody" && c.data?.bodyType !== "static");

/** Shaders the baker reads as a surface (others draw something it can't know: a CRT, skin, hair). */
const BAKED_SHADERS = new Set([undefined, "lit", "physical", "unlit"]);

/** The material asset a renderer names, from `materialOf` (this run's) or the sample's files; undefined when neither has it. */
function materialFile(ref, materialOf) {
  const path = ref?.startsWith("asset:") ? ref.slice(6) : null;
  if (!path) return undefined;
  const name = path.replace(/^materials\//, "").replace(/\.material\.json$/, "");
  const own = materialOf?.(name);
  if (own) return own;
  const file = join(SAMPLE, path);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
}

/** An opaque or cut-out surface the baker reads (transparent and transmissive surfaces don't bake: Unreal's Translucent). */
function bakes(m) {
  if (!m) return true; // the default material
  if (!BAKED_SHADERS.has(m.shader)) return false;
  if ((m.transmission ?? 0) > 0) return false;
  if (m.alphaMode === "transparent" || (m.opacity ?? 1) < 1) return false;
  const alpha = typeof m.color === "string" && m.color.length === 9 ? parseInt(m.color.slice(7), 16) / 255 : 1;
  return alpha >= 1 || m.alphaMode === "cutout";
}

/**
 * Turns `contributeGI` on for every Mesh Renderer in `nodes` that stays put and draws a surface the baker reads, where
 * its data doesn't set it already. `materialOf(name)`: a material this run defines and hasn't written yet. Returns `nodes`.
 */
export function staticGI(nodes, materialOf) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const moving = (n) => {
    for (let p = n; p; p = p.parent ? byId.get(p.parent) : undefined) if (p.components?.some(moves)) return true;
    return false;
  };
  for (const n of nodes) {
    if (moving(n)) continue;
    for (const c of n.components ?? []) {
      if (c.type !== "engine.MeshRenderer" || "contributeGI" in c.data) continue;
      const mats = [c.data.material, ...(c.data.materials ?? [])].filter(Boolean);
      if (mats.length === 0 ? bakes(undefined) : mats.every((ref) => bakes(materialFile(ref, materialOf)))) c.data.contributeGI = true;
    }
  }
  return nodes;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.name.endsWith(".prefab.json") ? [join(dir, e.name)] : []));
  for (const file of walk(join(SAMPLE, "prefabs"))) {
    const text = readFileSync(file, "utf8");
    const prefab = JSON.parse(text);
    const before = JSON.stringify(prefab);
    staticGI(prefab.nodes);
    if (JSON.stringify(prefab) === before) continue;
    writeFileSync(file, JSON.stringify(prefab, null, 2) + "\n");
    console.log(relative(SAMPLE, file));
  }
}
