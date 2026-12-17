// ADR 0786 §1.5: the partition's core is renderer-free and backend-free: it reaches the renderer, physics and the
// cell loader worker's host only through ports, so nothing here imports render code, a plugin, Babylon or Rapier.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const dir = fileURLToPath(new URL(".", import.meta.url));
const BANNED = [/^(\.\.\/)+render\//, /^(\.\.\/)+.*plugins\//, /@babylonjs\//, /@dimforge\//, /^three/];

describe("the partition's imports (ADR 0786 §1.5)", () => {
  it("imports no render code, plugin, Babylon or Rapier", () => {
    const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
    expect(files).toContain("activation.ts");
    const stray = files.flatMap((f) =>
      [...readFileSync(dir + f, "utf8").matchAll(/\bfrom\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)|^\s*import\s*["']([^"']+)["']/gm)]
        .map((m) => m[1] ?? m[2] ?? m[3]!)
        .filter((s) => BANNED.some((b) => b.test(s)))
        .map((s) => `${f} -> ${s}`),
    );
    expect(stray).toEqual([]);
  });
});
