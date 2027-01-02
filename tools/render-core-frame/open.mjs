// An export opened in a browser as its game runs, for the tools that look at a moving picture (flicker.mjs, record.mjs): the
// renderer, the tier and the levels asked for, driven through the public API alone.
//
// A LEVEL IS THE TIER'S. `Graphics.globalIllumination` and its like only switch what the tier has on and off (a level given
// to one is just "on"), so the levels asked for are written into the project.json the page is served, and opening fails
// when the tier in use does not say them.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { launchBrowser, serve } from "../nightcity-bench/run.mjs";
import { installFrameSwitch, installPipelineLog, pipelinesQuiet } from "./page.mjs";

export const QUALITIES = Object.freeze(["off", "low", "medium", "high"]);
/** The options that change a level, by the tier's field. */
const FIELDS = { globalIllumination: "gi", tracedReflections: "reflections", manyLights: "manyLights", virtualShadows: "virtualShadows" };

/** The tier fields `o` asks for: `{ globalIllumination: "high" }`. */
const asked = (o) => Object.fromEntries(Object.entries(FIELDS).filter(([, option]) => (o[option] ?? null) !== null).map(([field, option]) => [field, o[option]]));

/**
 * `project` (project.json's value) as the page is served it: it starts on the tier `o.tier` (null: its own default) with the
 * levels `o` asks for in it. Throws when the project has no such tier of its own. The value given is not changed.
 */
export function servedProject(project, o) {
  const out = structuredClone(project), g = (out.graphics ??= {}), name = o.tier ?? g.defaultTier, levels = asked(o);
  if ((o.tier ?? null) === null && !Object.keys(levels).length) return out;
  const tier = g.tiers?.find((t) => t.name === name);
  if (!tier) throw new Error(`the project has no tier "${name}" of its own; it has ${(g.tiers ?? []).map((t) => t.name).join(", ") || "none"}`);
  Object.assign(tier, levels);
  g.defaultTier = name;
  g.autoDetect = false;
  delete g.platformDefaults; // it would win over defaultTier
  return out;
}

/** In the page: puts what was asked for in place, and returns what holds. */
function prepare({ environment, fields }) {
  const M = globalThis.__myco, G = M.Graphics;
  const all = (type) => {
    const of = M.getComponentClass(type);
    return of ? M.GameObject.findObjectsOfType(of) : [];
  };
  if (environment !== null) for (const e of all("engine.Environment")) e.intensity = environment;
  return { quality: G.quality, core: G.renderCore.frame, ...Object.fromEntries(fields.map((f) => [f, G.tier[f]])) };
}

/**
 * Opens the export `o.build` with the renderer `o.frame` ("core" or "babylon") and `o`'s tier, levels and environment
 * intensity (each null or left out for the scene's own), and waits until it draws with no pipeline to make. Returns
 * `{ page, holds, errors, warnings, close }`: what the page says it runs with, and its errors and warnings as they come. `size` in pixels;
 * `o.args` more of the browser's own switches.
 */
export async function openExport(o, { width, height }) {
  const build = resolve(o.build), project = JSON.stringify(servedProject(JSON.parse(readFileSync(join(build, "project", "project.json"), "utf8")), o));
  const browser = await launchBrowser({ browser: o.browser, headless: false, software: false }, ["--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", ...(o.args ?? [])]);
  const server = await serve(build, 0, null);
  const errors = [], warnings = new Set(), timeout = o.timeout * 1000;
  const close = async () => {
    await browser.close();
    await server.close();
  };
  try {
    const page = await (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 })).newPage();
    page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 300)));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text().slice(0, 300));
      // The browser's own warnings are where it says that it refused the GPU some work: a frame then lacks what that work drew.
      else if (m.type() === "warning") warnings.add(m.text().slice(0, 900));
    });
    await page.addInitScript({ content: `(${installFrameSwitch})(globalThis, ${o.frame === "core"});(${installPipelineLog})(globalThis);` });
    await page.route("**/project/project.json", (route) => route.fulfill({ contentType: "application/json", body: project }));
    await page.goto(server.url, { timeout });
    const ready = async () => {
      await page.waitForFunction(() => globalThis.__myco?.Graphics.frameStats.drawCalls > 0, null, { timeout });
      await page.waitForFunction(pipelinesQuiet, 30, { timeout });
    };
    await ready();
    const holds = await page.evaluate(prepare, { environment: o.environment ?? null, fields: Object.keys(FIELDS) });
    if (holds.core !== (o.frame === "core")) throw new Error(`the page did not take the ${o.frame} renderer`);
    const wanted = { ...((o.tier ?? null) === null ? null : { quality: o.tier }), ...asked(o) };
    for (const [k, v] of Object.entries(wanted)) if (holds[k] !== v) throw new Error(`${k} is "${holds[k]}" in the page, not "${v}"`);
    await page.waitForTimeout(500);
    await ready();
    return { page, holds, errors, warnings, close };
  } catch (err) {
    await close();
    throw err;
  }
}
