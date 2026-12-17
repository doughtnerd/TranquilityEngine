// ADR 0503, 0509: the core (`engine/core/`) is what every other engine domain builds on, so it depends on nothing
// outside itself. Its pure libraries are leaves (they import only each other), and the runtime kernel imports no other
// domain. A new import out of the core fails this test: invert it (a core-owned type or port, a registration like
// `_setPrefabLoader` or `registerSettingsSection`, a merged interface like `WorldSurface`) or wire it from the
// composition root (`engine/boot/`).
import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const coreDir = fileURLToPath(new URL("../core/", import.meta.url));

/** The core's source files (tests and stories aside) and the src-relative modules each imports. */
const imports = new Map(
  readdirSync(coreDir)
    .filter((name) => /\.ts$/.test(name) && !/\.(test|stories)\.ts$/.test(name))
    .map((name) => {
      const text = readFileSync(join(coreDir, name), "utf8");
      const specifiers = [
        ...[...text.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/gm)].map((m) => m[1]),
        ...[...text.matchAll(/^\s*import\s*["']([^"']+)["']/gm)].map((m) => m[1]),
        ...[...text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]),
      ];
      const targets = specifiers.map((s) => (s.startsWith(".") ? posix.normalize(posix.join("engine/core", s)) : s));
      return [name, [...new Set(targets)]] as const;
    }),
);

const inCore = (target: string) => target.startsWith("engine/core/");

/** The pure libraries: they import nothing but each other. */
const LEAVES = [
  "LocalToWorld.ts", "audioMarkers.ts", "byteSize.ts", "color.ts", "colorSpace.ts", "curve.ts", "deepEqual.ts", "gradient.ts", "graphics.ts", "hash.ts", "jsonText.ts",
  "formatHeader.ts", "geometry.ts", "lenientRead.ts", "lobbyOptions.ts", "mat4.ts", "math.ts", "mathf.ts", "mimeTypes.ts", "musicEvents.ts", "naturalOrder.ts", "networkTime.ts", "onceWarnings.ts", "png.ts", "projectPath.ts", "quatArray.ts", "quaternion.ts", "random.ts", "removeItem.ts", "renderOrigin.ts",
  "rulerStep.ts", "snap.ts", "sortedSearch.ts", "tidy.ts", "timeText.ts", "timeWindow.ts", "uniqueName.ts", "uuid.ts", "vector.ts", "waterEvents.ts",
];

describe("the core's imports (ADR 0503, 0509)", () => {
  it("finds the core's files and their imports (the scan works)", () => {
    expect(imports.get("World.ts")).toContain("engine/core/Component");
    expect(imports.get("settings.ts")).toContain("engine/core/graphics");
    expect(imports.get("Component.ts")).toContain("engine/core/musicEvents");
    for (const leaf of LEAVES) expect(imports.has(leaf), leaf).toBe(true);
  });

  it("imports no other domain", () => {
    const outside = [...imports].flatMap(([file, targets]) => targets.filter((t) => !inCore(t)).map((t) => `${file} -> ${t}`));
    expect(outside).toEqual([]);
  });

  it("keeps the pure libraries leaves: they import only each other", () => {
    const leafModules = new Set(LEAVES.map((name) => `engine/core/${name.replace(/\.ts$/, "")}`));
    const stray = LEAVES.flatMap((leaf) => imports.get(leaf)!.filter((t) => !leafModules.has(t)).map((t) => `${leaf} -> ${t}`));
    expect(stray).toEqual([]);
  });

  it("keeps the text and layout libraries pure (ADR 0680): text imports only the hash leaf, layout only text", () => {
    const scan = (folder: string) =>
      readdirSync(join(coreDir, folder))
        .filter((name) => /\.ts$/.test(name) && !/\.(test|stories)\.ts$/.test(name))
        .flatMap((name) => {
          const text = readFileSync(join(coreDir, folder, name), "utf8");
          return [...text.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/gm)].map((m) => `${folder}/${name} -> ${posix.normalize(posix.join(`engine/core/${folder}`, m[1]!))}`);
        });
    const text = scan("text");
    const layout = scan("layout");
    expect(text.length).toBeGreaterThan(0);
    expect(layout.length).toBeGreaterThan(0);
    expect(text.filter((edge) => !/-> engine\/core\/(text\/|hash$)/.test(edge))).toEqual([]);
    expect(layout.filter((edge) => !/-> engine\/core\/(text|layout\/)/.test(edge))).toEqual([]);
  });
});
