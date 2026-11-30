// ADR 0554 (over ADR 0341): every Studio move, rename and delete goes through `studioAssetOps.ts`, which asks whether
// the editor holds the project before rewriting scenes, prefabs or project.json. No other Studio module calls the
// editor's own asset moves, deletes or reference removal, which rewrite those files whoever has the project open.
// Tests and stories are exempt (a harness may build its project with them).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const studio = fileURLToPath(new URL("../", import.meta.url)); // src/studio/

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.(test|stories)\.tsx?$/.test(name) ? [path] : [];
  });
}

/** The editor's operations that rewrite files the editor owns without asking about its lock. */
const LOCK_BLIND = new Set(["moveAssets", "moveAssetsTo", "renameAsset", "deleteAssets", "removeReferences"]);

describe("the Studio's file operations (ADR 0554)", () => {
  it("call the editor's moves, renames, deletes and reference removal only from studioAssetOps.ts", () => {
    const uses = sources(studio).flatMap((file) => {
      const from = relative(studio, file).split("\\").join("/");
      if (from === "boot/studioAssetOps.ts") return [];
      const text = readFileSync(file, "utf8");
      return [...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']([^"']*\/editor\/[^"']+)["']/g)].flatMap((m) =>
        m[1]!
          .split(",")
          .map((n) => n.trim().split(/\s+as\s+/)[0]!.replace(/^type\s+/, ""))
          .filter((n) => LOCK_BLIND.has(n))
          .map((n) => `${from}: ${n}`),
      );
    });
    expect(uses).toEqual([]);
  });
});
