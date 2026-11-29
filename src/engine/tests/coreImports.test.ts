// ADR 0503: the core (`engine/core/`) is what every other engine domain builds on, so it depends on almost nothing
// outside itself. Its pure libraries are leaves (they import only each other), and the runtime kernel imports another
// domain only through the few edges listed here, each with its reason. A new import out of the core fails this test:
// invert it (a core-owned type, a registration like `_setPrefabLoader`) or wire it from the composition root
// (`engine/boot/`). A listed edge that's gone must be struck from the list.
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

/** The core's imports of other domains that remain, and why. */
const OUTSIDE: Readonly<Record<string, readonly string[]>> = {
  // A behavior's hooks and `input` name the audio and input domains' event and facade types (type-only; the input
  // facade's value is registered through `_setInputFacade`).
  "Component.ts": ["engine/audio/markerTypes", "engine/audio/musicTypes", "engine/input/facade"],
  // The World holds and redraws through the renderer's port (type-only).
  "World.ts": ["engine/render/RenderSurface"],
  // `project.json`'s schema (ADR 0272, 0446): each runtime section is parsed by its domain's own module.
  "settings.ts": ["engine/render/lights2D/settings", "engine/nav/settings", "engine/audio/settings", "engine/localisation/languages", "engine/localisation/subtitleSettings"],
};

/** The pure libraries: they import nothing but each other. */
const LEAVES = [
  "LocalToWorld.ts", "byteSize.ts", "colorSpace.ts", "curve.ts", "deepEqual.ts", "gradient.ts", "graphics.ts", "hash.ts", "jsonText.ts",
  "formatHeader.ts", "lenientRead.ts", "lobbyOptions.ts", "math.ts", "mimeTypes.ts", "naturalOrder.ts", "networkTime.ts", "projectPath.ts", "random.ts",
  "rulerStep.ts", "snap.ts", "sortedSearch.ts", "tidy.ts", "timeText.ts", "timeWindow.ts", "uniqueName.ts", "uuid.ts",
];

describe("the core's imports (ADR 0503)", () => {
  it("finds the core's files and their imports (the scan works)", () => {
    expect(imports.get("World.ts")).toContain("engine/core/Component");
    expect(imports.get("settings.ts")).toContain("engine/audio/settings");
    for (const leaf of LEAVES) expect(imports.has(leaf), leaf).toBe(true);
  });

  it("imports other domains only through the listed edges", () => {
    const outside = Object.fromEntries([...imports].map(([file, targets]) => [file, targets.filter((t) => !inCore(t))]).filter(([, targets]) => targets.length > 0));
    expect(outside).toEqual(OUTSIDE);
  });

  it("keeps the pure libraries leaves: they import only each other", () => {
    const leafModules = new Set(LEAVES.map((name) => `engine/core/${name.replace(/\.ts$/, "")}`));
    const stray = LEAVES.flatMap((leaf) => imports.get(leaf)!.filter((t) => !leafModules.has(t)).map((t) => `${leaf} -> ${t}`));
    expect(stray).toEqual([]);
  });
});
