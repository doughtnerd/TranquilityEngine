// ADR 0785 guards: cookies come from the one cookie atlas, never Babylon's per-light `projectionTexture` (one sampler per
// light, spot only, and it keeps the light out of the clustered container, §2.4); planar reflections clip with an
// oblique near plane, never a `clipPlane` (a scene or material clip plane adds a define to every material it draws,
// §1.2). Nothing in the engine or its plugins sets either. Reading them (draw stamps, steady-draw keys) is fine.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url)); // src/

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx|mts)$/.test(name) && !/\.(test|stories)\.tsx?$/.test(name) ? [path] : [];
  });
}

/** An assignment to a projection texture or a clip plane (`=`, not `==`, `===` or `=>`). */
const SETS = /\.(projectionTexture|clipPlane[2-6]?)\s*=(?![=>])/g;

const files = [...sources(join(root, "engine")), ...sources(join(root, "plugins"))].map((file) => ({ file: relative(root, file).split("\\").join("/"), text: readFileSync(file, "utf8") }));

describe("cookies and planar reflections use no Babylon projector or clip plane (ADR 0785)", () => {
  it("nothing sets projectionTexture or clipPlane", () => {
    const found = files.flatMap(({ file, text }) => [...text.matchAll(SETS)].map((m) => `${file}: ${m[0]}`));
    expect(found).toEqual([]);
  });

  it("finds reads of them (the scan works) and tells a read from a write", () => {
    expect(files.some(({ file, text }) => file === "engine/render/babylon/drawStamps.ts" && text.includes("material.clipPlane"))).toBe(true);
    expect("light.projectionTexture = t".match(SETS)).not.toBeNull();
    expect("scene.clipPlane2 =t".match(SETS)).not.toBeNull();
    expect("if (m.clipPlane === null)".match(SETS)).toBeNull();
  });
});
