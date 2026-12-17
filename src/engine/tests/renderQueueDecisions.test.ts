// ADR 0779 §1: one module answers which render queue a draw is in. Nothing outside `render/babylon/queues.ts` decides
// behaviour by asking Babylon whether a material blends or tests alpha, or by comparing its `transparencyMode`: ask
// `queues.ts` (`queueOfDraw`, `drawTakesPart`, `drawBlends`, `materialTakesPart`…) or, away from Babylon,
// `renderQueue.ts`. Tests and stories aside.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcDir = fileURLToPath(new URL("../../", import.meta.url));

/** Every source file under `dir` (src-relative), tests and stories aside. */
function sources(dir: string): string[] {
  return readdirSync(join(srcDir, dir), { withFileTypes: true }).flatMap((e) => {
    const path = posix.join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(e.name) && !/\.(test|stories)\.tsx?$/.test(e.name) && !e.name.endsWith(".d.ts") ? [path] : [];
  });
}

/** Asking Babylon whether a material blends or alpha-tests, or comparing its transparency mode. */
const DECIDES = /\bneedAlpha(?:Blending|Testing)(?:ForMesh)?\s*\(|\btransparencyMode\s*[!=]==/;

/** The module that answers. */
const QUEUES = "engine/render/babylon/queues.ts";

/**
 * Material setup modules (ADR 0779 §3: they map an authored surface onto Babylon's state and stamp it). They may set a
 * transparency mode, compare one to write only on a change, or override Babylon's `needAlphaBlending` in a material
 * class; they don't decide anything else by it. Each moves onto the stamped surface with the surface mapping.
 */
const SETUP = new Set([
  "engine/render/babylon/builtinMaterials.ts",
  "engine/render/babylon/graphMaterial.ts",
  "engine/render/babylon/modelMaterials.ts",
  "engine/render/babylon/materialOverrides.ts",
  "engine/render/babylon/scriptMaterials.ts",
  "engine/render/babylon/glass.ts",
  "engine/render/babylon/water.ts",
  "engine/render/babylon/decals.ts",
  "engine/render/babylon/gpuParticles.ts",
  "engine/render/babylon/particleDraw.ts",
  "engine/render/babylon/materials2D.ts",
  "engine/render/babylon/layeredQuads.ts",
  "engine/render/babylon/uiWorldCanvas.ts",
  "engine/render/babylon/spriteGraphMaterial.ts",
  "engine/render/babylon/dynamicMeshes.ts",
  "engine/render/babylon/cutout.ts",
  // Replayed draws key their state on the material's (ADR 0737): a copy of Babylon's, not a decision.
  "engine/render/babylon/steadyMaterials.ts",
  "engine/render/babylon/drawStamps.ts",
  // A caster's shadow readiness kept while what Babylon's `isReady` reads holds (CPU pass 3): the same questions, no decision.
  "engine/render/babylon/shadowReadiness.ts",
  // Virtual shadow pages draw casters as Babylon's shadow generator does (ADR 0782): its `isTransparent` argument, from
  // the same `needAlphaBlendingForMesh` its render lists split on, not a queue decision.
  "engine/render/babylon/virtualShadowPageDraws.ts",
  // Fixes to Babylon's own shaders and materials, which implement its blending rules.
  "engine/render/babylon/babylonShaderFixes.ts",
]);

describe("render queue decisions (ADR 0779 §1)", () => {
  it("finds the source files (the scan works)", () => {
    const files = sources("engine");
    expect(files).toContain(QUEUES);
    expect(DECIDES.test(readFileSync(join(srcDir, QUEUES), "utf8"))).toBe(true);
  });

  it("lists only setup modules that exist", () => {
    expect([...SETUP].filter((f) => !existsSync(join(srcDir, f)))).toEqual([]);
  });

  it("decides by transparency only in render/babylon/queues.ts", () => {
    const stray = sources("")
      .filter((f) => f !== QUEUES && !SETUP.has(f))
      .flatMap((f) =>
        readFileSync(join(srcDir, f), "utf8")
          .split("\n")
          .flatMap((line, i) => (DECIDES.test(line) ? [`${f}:${i + 1}: ${line.trim()}`] : [])),
      );
    expect(stray).toEqual([]);
  });
});
