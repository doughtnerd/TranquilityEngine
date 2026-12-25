// ADR 0786 T16: the renderer draws in render space (world - O, O snapped to the render origin grid). A drawing
// module that reads a node's matrix with `world.worldMatrix(e)` puts it in world space, which is off by O once
// the camera is far from the world origin. Drawing code reads matrices through `renderSpace(world).matrix(world, e)`
// (render/renderOrigin.ts). The few readers that stay in world space on purpose are listed with the reason.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url)); // src/

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Drawing code: the Babylon backend, view visibility, and the plugins' renderers. */
const DRAWING = [
  ...sources(join(root, "engine/render/babylon")),
  ...sources(join(root, "engine/render/visibility")),
  ...sources(join(root, "plugins")).filter((f) => /runtime[\\/].*(Renderer|Feature|skinning[\\/]sync|skinnedSprites)\.ts$/.test(f)),
].map((f) => relative(root, f).split("\\").join("/"));

/** Files that read world-space matrices on purpose. */
const WORLD_SPACE: Record<string, string> = {
  // The particle host's own method name (`host.worldMatrix(c)`); particlesFeature answers it in render space.
  "engine/render/babylon/particles.ts": "host interface name, answered through render space",
  // The render core's rows take the World's doubles (`RowSource.worldMatrix`, task B7): the core's transform part subtracts the
  // frame's render origin in doubles and rounds once (`core/Transforms.ts`, the same maths as `toRenderMatrix`).
  "engine/render/babylon/coreMeshRows.ts": "world-space doubles for the render core, which subtracts the render origin itself",
};

describe("render space (ADR 0786 T16)", () => {
  it("drawing code reads node matrices through renderSpace(world).matrix", () => {
    const offenders = DRAWING.filter((file) => !(file in WORLD_SPACE) && /\.worldMatrix\(/.test(readFileSync(join(root, file), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("covers the renderers it means to", () => {
    expect(DRAWING).toContain("plugins/decals/runtime/decalRenderer.ts");
    expect(DRAWING).toContain("plugins/particles/runtime/particlesFeature.ts");
    expect(DRAWING).toContain("engine/render/babylon/meshes.ts");
  });
});
