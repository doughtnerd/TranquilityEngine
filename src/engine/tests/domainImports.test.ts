// ADR 0511: the engine's domains don't import each other both ways, and none imports the composition root.
// - `engine/boot/` builds the Engine from the domains; a domain that imports it (even a type) closes a cycle through
//   everything boot wires. Pass in what it needs instead (a port such as `TakeEngine`, `WorldOwner`). Only the
//   engine's own apps over the Engine import it: the editor API and the debug link (nothing in the engine imports them).
// - Each listed one-way edge was a cycle once; its reverse is the direction kept (the reason beside it).
// Static, dynamic and type-only imports all count. Tests and stories aside.
import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcDir = fileURLToPath(new URL("../../", import.meta.url));

/** Every source file under `dir` (src-relative), tests and stories aside. */
function sources(dir: string): string[] {
  return readdirSync(join(srcDir, dir), { withFileTypes: true }).flatMap((e) => {
    const path = posix.join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return /\.(ts|tsx|svelte)$/.test(e.name) && !/\.(test|stories)\.tsx?$/.test(e.name) && !e.name.endsWith(".d.ts") ? [path] : [];
  });
}

/** The src-relative modules `file` imports (relative specifiers only). */
function importsOf(file: string): string[] {
  const text = readFileSync(join(srcDir, file), "utf8");
  const specifiers = [
    ...[...text.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/gm)].map((m) => m[1]!),
    ...[...text.matchAll(/^\s*import\s*["']([^"']+)["']/gm)].map((m) => m[1]!),
    ...[...text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]!),
  ];
  return specifiers.filter((s) => s.startsWith(".")).map((s) => posix.normalize(posix.join(posix.dirname(file), s)));
}

const engineFiles = sources("engine");
const domainOf = (path: string): string => path.split("/").slice(0, 2).join("/");

/** Engine folders that may import the composition root: the root itself and the apps over the Engine. */
const OVER_BOOT = new Set(["engine/boot", "engine/editor", "engine/debugLink", "engine/tests"]);

/** Edges that must not exist: [from prefix, to prefix, why the other direction is the one kept]. */
const ONE_WAY: readonly (readonly [string, string, string])[] = [
  ["engine/sky/", "engine/render/", "render draws the sky from its format and math; the Environment lookup is render's (worldSky.ts)"],
  ["engine/scene/", "engine/localisation/", "localisation installs Assets' language variant resolver (setAssetVariantResolver)"],
  ["plugins/", "projectCode/", "projectCode links project code against the plugins' runtime modules"],
];

/**
 * ADR 0784: the distance field and GI are renderer-neutral (no Babylon backend: it drives them through their ports),
 * and the field is the lower layer: GI and 0783's many lights read it, it reads neither.
 */
const FOLDER_RULES: readonly (readonly [string, readonly string[]])[] = [
  ["engine/render/distanceField/", ["engine/render/babylon/", "engine/render/gi/", "engine/render/manyLights/"]],
  ["engine/render/gi/", ["engine/render/babylon/", "engine/render/manyLights/"]],
];

describe("engine domain imports (ADR 0511)", () => {
  it("finds the engine's files and their imports (the scan works)", () => {
    expect(engineFiles).toContain("engine/boot/Engine.ts");
    expect(importsOf("engine/debugLink/host.ts")).toContain("engine/boot/Engine");
  });

  it("no engine domain imports the composition root (engine/boot) but the apps over the Engine", () => {
    const stray = engineFiles
      .filter((f) => f.split("/").length > 2 && !OVER_BOOT.has(domainOf(f)))
      .flatMap((f) => importsOf(f).filter((t) => t.startsWith("engine/boot/")).map((t) => `${f} -> ${t}`));
    expect(stray).toEqual([]);
  });

  it("keeps the distance field below GI and many lights, and both off the Babylon backend (ADR 0784)", () => {
    const stray = FOLDER_RULES.flatMap(([from, banned]) =>
      sources(from.replace(/\/$/, "")).flatMap((f) => importsOf(f).filter((t) => banned.some((b) => t.startsWith(b))).map((t) => `${f} -> ${t}`)),
    );
    expect(stray).toEqual([]);
    expect(sources("engine/render/distanceField").length).toBeGreaterThan(5); // the scan sees the folders
    expect(sources("engine/render/gi").length).toBeGreaterThan(3);
  });

  it("keeps the former cycles one way", () => {
    const stray = ONE_WAY.flatMap(([from, to]) =>
      sources(from.replace(/\/$/, "")).flatMap((f) => importsOf(f).filter((t) => t.startsWith(to)).map((t) => `${f} -> ${t}`)),
    );
    expect(stray).toEqual([]);
  });
});
