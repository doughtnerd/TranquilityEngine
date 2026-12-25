// ADR 0827 §2.5 (task A9): what a renderer draws on is an opaque `SurfaceHandle`; the browser's canvas types belong to the web
// host (`render/webSurface.ts`), the Babylon backend where it hands Babylon a canvas, and web entry points. This guard reads
// the renderer-facing interface and fails when a canvas type comes back into it: `RenderSurface.ts` and everything under
// `render/feature/`. (The web host's conversion itself is tested in `webSurface.test.ts`.)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const renderDir = fileURLToPath(new URL("../render/", import.meta.url));
const featureDir = join(renderDir, "feature");

const CANVAS_TYPE = /\b(HTMLCanvasElement|OffscreenCanvas|OffscreenCanvasRenderingContext2D|CanvasRenderingContext2D)\b/;

/** The code of a source file: comments blanked out (a doc comment may say "canvas"; a type may not). */
function code(file: string): string {
  return readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function sourcesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourcesUnder(path);
    return /\.tsx?$/.test(name) && !/\.(test|stories)\.tsx?$/.test(name) ? [path] : [];
  });
}

/**
 * Files of the interface that still name a canvas type because another task owns them (A1's `feature/services.ts`:
 * `TextureSource { kind: "canvas" }`). The coordinator's merge changes the line to `SurfaceHandle` and deletes the entry:
 * the last test below fails when an entry is no longer needed, so the list can only shrink.
 */
const OWNED_ELSEWHERE = new Set(["feature/services.ts"]);

describe("the renderer-facing interface names no canvas type", () => {
  const files = [join(renderDir, "RenderSurface.ts"), ...sourcesUnder(featureDir)];
  const nameOf = (file: string) => file.slice(renderDir.length).replace(/\\/g, "/");

  it("scans the interface's files", () => {
    expect(files.map(nameOf)).toEqual(expect.arrayContaining(["RenderSurface.ts", "feature/surfaceHandle.ts", "feature/services.ts"]));
  });

  it("keeps canvas types out of RenderSurface.ts and render/feature/", () => {
    const offenders = files.filter((f) => !OWNED_ELSEWHERE.has(nameOf(f)) && CANVAS_TYPE.test(code(f))).map(nameOf);
    expect(offenders).toEqual([]);
  });

  it("lists in OWNED_ELSEWHERE only files that still need it", () => {
    const stale = [...OWNED_ELSEWHERE].filter((name) => !CANVAS_TYPE.test(code(join(renderDir, name))));
    expect(stale).toEqual([]);
  });

  it("gives RenderSurface a SurfaceHandle, not a canvas", () => {
    const text = code(join(renderDir, "RenderSurface.ts"));
    expect(text).toMatch(/readonly surface: SurfaceHandle;/);
    expect(text).not.toMatch(/readonly canvas\b/);
  });
});
