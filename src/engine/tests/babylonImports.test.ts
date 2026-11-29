// ADR 0075: Babylon.js is imported module by module (never the "@babylonjs/core" barrel, which
// bundles the whole library), and only inside the Babylon backend, so it stays out of the public
// API (ADR 0010) and a page loads it only when it draws. The audio fallback (ADR 0157 BB1) is the one
// other place: the fallback's `babylonBackend.ts`, `babylonVoice.ts` and `babylonLive.ts` (ADR 0508 split it) import
// AudioV2 modules. Tests may import them to drive the backend headless.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url)); // src/

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx|mts)$/.test(name) ? [path] : [];
  });
}

/** The audio fallback's files that talk to Babylon (ADR 0157 BB1, 0508). */
const AUDIO_FALLBACK = new Set(["plugins/audio/runtime/babylonBackend.ts", "plugins/audio/runtime/babylonVoice.ts", "plugins/audio/runtime/babylonLive.ts"]);

const imports = sources(root).flatMap((file) => {
  const text = readFileSync(file, "utf8");
  const rel = relative(root, file).split("\\").join("/");
  return [...text.matchAll(/(?:from|import)\s*\(?\s*["'](@babylonjs\/[^"']*)["']/g)].map((m) => ({ file: rel, specifier: m[1] }));
});

describe("Babylon.js imports (ADR 0075)", () => {
  it("never imports a package barrel", () => {
    const barrels = imports.filter((i) => /^@babylonjs\/[^/]+$/.test(i.specifier));
    expect(barrels).toEqual([]);
  });

  it("imports Babylon only inside the Babylon backend (and its tests)", () => {
    const allowed = (file: string) =>
      file.startsWith("engine/render/babylon/") || file.startsWith("engine/tests/") || AUDIO_FALLBACK.has(file) || (file.startsWith("plugins/audio/") && file.endsWith(".test.ts"));
    const outside = imports.filter((i) => !allowed(i.file));
    expect(outside).toEqual([]);
  });

  it("keeps the audio fallback to the AudioV2 modules", () => {
    const audio = imports.filter((i) => AUDIO_FALLBACK.has(i.file));
    expect(audio.length).toBeGreaterThan(0);
    expect(audio.filter((i) => !i.specifier.startsWith("@babylonjs/core/AudioV2/"))).toEqual([]);
  });

  it("finds the backend's imports (the scan works)", () => {
    expect(imports.some((i) => i.file === "engine/render/babylon/BabylonRenderer.ts")).toBe(true);
  });
});
