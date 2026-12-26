// The project as the station serves it (task F9): the export's project.json with the run's tier made the default, so both
// Worlds start on it and no quality change (which makes a World wait while its surface builds the tier's shaders, ADR 0821
// gap 17) happens mid-run. Nothing else changes: the bootstrap stays the project's, and the station adds its second World
// at run time (page.mjs). Pure: a parsed project.json in, the patched value and what was done out. run.mjs serves it
// through a Playwright route, so neither the export nor the engine is changed (as render-core-frame/project.mjs does).

/** The engine's default tier names, for a project without a tier list of its own (src/engine/core/graphics.ts). */
export const DEFAULT_TIERS = Object.freeze(["Low", "Medium", "High", "Ultra"]);

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * `project` with `tier` the default and automatic detection off: `{ project, notes, refused }`. Refused (a sentence) when
 * the project has no tier of that name. The value given is not changed.
 */
export function timingProject(project, tier) {
  const out = structuredClone(isObject(project) ? project : {});
  const g = isObject(out.graphics) ? out.graphics : {};
  const names = Array.isArray(g.tiers) ? g.tiers.filter(isObject).map((t) => t.name) : [...DEFAULT_TIERS];
  if (!names.includes(tier)) return { project: out, notes: [], refused: `the project has no tier "${tier}" (it has ${names.join(", ")})` };
  out.graphics = { ...g, defaultTier: tier, autoDetect: false };
  const notes = [`the tier "${tier}" is the default and automatic detection is off`];
  if ("platformDefaults" in out.graphics) {
    delete out.graphics.platformDefaults; // a platform's default would win over defaultTier
    notes.push("the project's platform defaults are left out (one would win over the default tier)");
  }
  return { project: out, notes, refused: null };
}
