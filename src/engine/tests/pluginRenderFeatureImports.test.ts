// ADR 0827 stage (a), tasks A4 to A7: the render features of the Decals, Lines and Tilemaps plugins (A4), the Lights 2D, Environment and Meshes plugins and the Animation plugin's skinned sprites (A5), the Sprites, Particles and Terrain plugins (A6), and the Sky, Water and UI plugins (A7), are written against the
// plugin-facing render interface (`render/feature`) and name no backend. No file of the three plugin folders (sources,
// editor code and tests alike, plan finding G4) imports Babylon or anything under `render/babylon/`, and neither do the
// modules a render feature imports, however far the chain goes. Each feature's factory is marked `defineRenderFeature`,
// so the backend hands it a `RenderHost`.
import { existsSync, readdirSync, readFileSync, statSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isRenderFeatureFactory, type RenderFeatureFactory, type RenderHost } from "../render/feature";
import { memoryQuadHost } from "./memoryQuadHost";

const srcDir = fileURLToPath(new URL("../../", import.meta.url));
const babylonDir = fileURLToPath(new URL("../render/babylon/", import.meta.url));

/** A plugin and the modules of its runtime that make up its render feature (the factory's module and what it draws with). */
const PLUGINS = [
  { name: "decals", feature: "decalRenderer.ts", factory: async () => (await import("../../plugins/decals/runtime/decalRenderer")).createDecalsFeature },
  { name: "lines", feature: "linesRenderer.ts", factory: async () => (await import("../../plugins/lines/runtime/linesRenderer")).createLinesFeature },
  { name: "tilemaps", feature: "tilemapRenderer.ts", factory: async () => (await import("../../plugins/tilemaps/runtime/tilemapRenderer")).createTilemapsFeature },
  // A5: lights2d, the animation plugin's sprites2d feature (the rest of the animation plugin is A8's: only its `scan` folder is
  // checked), environment's probe volumes, meshes. `builtin`: the feature asks its host for an engine drawer, not for services.
  { name: "lights2d", feature: "volumeRenderer.ts", factory: async () => (await import("../../plugins/lights2d/runtime/volumeRenderer")).createLights2DFeature },
  { name: "environment", feature: "probeVolumeFeature.ts", builtin: true, factory: async () => (await import("../../plugins/environment/runtime/probeVolumeFeature")).createProbeVolumeFeature },
  { name: "meshes", feature: "meshesFeature.ts", builtin: true, factory: async () => (await import("../../plugins/meshes/runtime/meshesFeature")).createMeshesFeature },
  {
    name: "animation",
    scan: "runtime/features/sprites2d",
    feature: "features/sprites2d/renderFeature.ts",
    factory: async () => (await import("../../plugins/animation/runtime/features/sprites2d/renderFeature")).createSkinnedSpritesFeature,
  },
] as const;

/**
 * Task A6's and A7's plugins: sprites, particles, terrain, sky, water and ui draw with the engine's own drawers, asked of the host by key
 * (`makeBuiltin`), so the features are built from a host that serves them (`skyWaterUiFeatures.test.ts` builds them
 * through the Babylon adapter). `exempt` names the files of a plugin that stay on the Babylon host for now, and why.
 */
const BUILTIN_PLUGINS = [
  { name: "sprites", feature: "spritesFeature.ts", factory: async () => (await import("../../plugins/sprites/runtime/spritesFeature")).createSpritesFeature, exempt: [] as string[] },
  { name: "particles", feature: "particlesFeature.ts", factory: async () => (await import("../../plugins/particles/runtime/particlesFeature")).createParticlesFeature, exempt: [] as string[] },
  { name: "terrain", feature: "terrainFeature.ts", factory: async () => (await import("../../plugins/terrain/runtime/terrainFeature")).createTerrainFeature, exempt: [] as string[] },
  { name: "sky", feature: "skyFeature.ts", factory: async () => (await import("../../plugins/sky/runtime/skyFeature")).createSkyFeature, exempt: [] as string[] },
  { name: "water", feature: "waterFeature.ts", factory: async () => (await import("../../plugins/water/runtime/waterFeature")).createWaterFeature, exempt: [] as string[] },
  {
    name: "ui",
    feature: "uiFeature.ts",
    factory: async () => (await (await import("../../plugins/ui/runtime/uiFeature")).loadUIFeature()) as RenderFeatureFactory,
    // The light warm-up of world-space canvases (`loadWarm`): it needs `worldCanvasWarm(scene, content)`, which has no
    // render-interface form (a `uiWorldCanvas` drawer kind, or a warm drawer on the `ui` key that doesn't load the whole
    // UI feature). It stays on the Babylon host until one exists (A7's report).
    exempt: ["plugins/ui/runtime/uiWarm.ts"],
  },
] as const;

const pluginDir = (name: string, scan = "") => fileURLToPath(new URL(`../../plugins/${name}/${scan}`, import.meta.url));
/** The feature's file inside its plugin's runtime folder. */
const featureFile = (name: string, feature: string) => join(pluginDir(name), "runtime", feature);

/** `src`-relative path with forward slashes, for messages. */
const rel = (file: string) => relative(srcDir, file).split(sep).join("/");

/**
 * Every module specifier a source file names: static and type imports, re-exports, side-effect and dynamic imports.
 * `valuesOnly` leaves out `import type` and `export type` statements: erased at build, they pull in no module of their own.
 */
function specifiers(text: string, valuesOnly = false): string[] {
  const statements = [...text.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/gm)].filter((m) => !valuesOnly || !/^\s*(?:import|export)\s+type\b/.test(m[0]));
  return [
    ...statements.map((m) => m[1]!),
    ...[...text.matchAll(/^\s*import\s*["']([^"']+)["']/gm)].map((m) => m[1]!),
    ...[...text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]!),
  ];
}

/** The file a relative specifier names (`.ts`, `.tsx`, `.js` written for `.ts`, or a folder's `index.ts`), or null. */
function resolve(from: string, specifier: string): string | null {
  const base = join(dirname(from), specifier);
  for (const candidate of [base, base.replace(/\.js$/, ".ts"), `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** Every TypeScript file under `dir`, tests included. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

/** The way out to a backend a file's own imports name, or none: `@babylonjs/*`, or a module under `render/babylon/`. */
function backendImports(file: string): string[] {
  const text = readFileSync(file, "utf8");
  return specifiers(text).filter((s) => s.startsWith("@babylonjs/") || (s.startsWith(".") && resolve(file, s)?.startsWith(babylonDir)));
}

/** From `entries`, every module reached through source imports that leads to a backend, with the chain. */
function walk(entries: string[]): { found: string[]; reached: Set<string> } {
  const found: string[] = [];
  const seen = new Set<string>();
  const queue = entries.map((file) => ({ file, chain: [rel(file)] }));
  while (queue.length) {
    const { file, chain } = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    // The entry's own imports all count; further on, a type-only import (erased at build) leads nowhere.
    for (const s of specifiers(readFileSync(file, "utf8"), chain.length > 1)) {
      if (s.startsWith("@babylonjs/")) {
        found.push(`${chain.join(" -> ")} -> ${s}`);
        continue;
      }
      if (!s.startsWith(".")) continue;
      const target = resolve(file, s);
      if (!target) continue;
      if (target.startsWith(babylonDir)) found.push(`${chain.join(" -> ")} -> ${rel(target)}`);
      else if (/\.tsx?$/.test(target)) queue.push({ file: target, chain: [...chain, rel(target)] });
    }
  }
  return { found, reached: new Set([...seen].map(rel)) };
}

describe("the Decals, Lines, Tilemaps, Lights 2D, Skinned sprites, Environment and Meshes render features use the render interface only (ADR 0827 stage (a), A4)", () => {
  it("finds each plugin's files, tests among them (the scan works)", () => {
    for (const { name, feature, ...rest } of PLUGINS) {
      const files = sources(pluginDir(name, "scan" in rest ? rest.scan : "")).map(rel);
      expect(files).toContain(`plugins/${name}/runtime/${feature}`);
      if (["decals", "lines", "tilemaps", "lights2d"].includes(name)) expect(files.some((f) => /\.test\.ts$/.test(f))).toBe(true);
    }
    expect(specifiers(readFileSync(join(pluginDir("lines"), "runtime", "linesRenderer.ts"), "utf8"))).toContain("../../../engine/render/feature");
  });

  for (const { name, feature, factory, ...rest } of PLUGINS) {
    it(`no file of the ${name} plugin, tests included, imports Babylon or render/babylon`, () => {
      const offenders = sources(pluginDir(name, "scan" in rest ? rest.scan : "")).flatMap((file) => backendImports(file).map((s) => `${rel(file)} -> ${s}`));
      expect(offenders).toEqual([]);
    });

    it(`the ${name} render feature reaches no backend through what it imports`, () => {
      const { found, reached } = walk([featureFile(name, feature)]);
      expect(reached).toContain("engine/render/feature/index.ts"); // it takes its types from the interface
      expect(found).toEqual([]);
    });

    it(`the ${name} render feature's factory is marked for the interface`, async () => {
      expect(isRenderFeatureFactory(await factory())).toBe(true);
    });
  }

  // What the three features ask of the host, and nothing else: the services the Babylon adapter already serves (quad batches,
  // decal volumes, dynamic meshes, settings, the view camera). A host that throws on any other member is the proof that none
  // of A3's services (drawables, meshes, materials, textures, passes, built-in drawers) is needed to build them.
  it("each feature is built from the quads, decals, dynamic meshes, settings and view camera of a host, and no other service", async () => {
    const served = new Set<string | symbol>(["quads", "decals", "dynamicMeshes", "settings", "viewCamera"]);
    const host = new Proxy(
      { quads: memoryQuadHost().host, decals: {}, dynamicMeshes: {}, settings: { render: { pixelsPerUnit: 100 } }, viewCamera: () => null },
      {
        get(target, key) {
          if (!served.has(key)) throw new Error(`a render feature asked its host for ${String(key)}`);
          return target[key as keyof typeof target];
        },
      },
    ) as unknown as RenderHost;
    for (const { factory, ...rest } of PLUGINS) {
      if ("builtin" in rest) continue; // asks for an engine drawer, not for services (the adapter test builds it)
      const feature = ((await factory()) as RenderFeatureFactory)(host);
      expect(typeof feature.sync).toBe("function");
      feature.dispose();
    }
  });

  for (const { name, feature, factory, exempt } of BUILTIN_PLUGINS) {
    it(`no file of the ${name} plugin, tests included, imports Babylon or render/babylon${exempt.length ? " (but its named exemption)" : ""}`, () => {
      const offenders = sources(pluginDir(name)).filter((file) => !(exempt as readonly string[]).includes(rel(file))).flatMap((file) => backendImports(file).map((s) => `${rel(file)} -> ${s}`));
      expect(offenders).toEqual([]);
    });

    it(`the ${name} render feature reaches no backend through what it imports`, () => {
      const { found, reached } = walk([join(pluginDir(name), "runtime", feature)]);
      expect(reached).toContain("engine/render/feature/index.ts");
      expect(found).toEqual([]);
    });

    it(`the ${name} render feature's factory is marked for the interface and asks its host for the ${name} drawer`, async () => {
      const make = await factory();
      expect(isRenderFeatureFactory(make)).toBe(true);
      const asked: string[] = [];
      const made = { sync: () => {}, dispose: () => {} };
      const host = new Proxy({}, { get: (_t, key) => (key === "makeBuiltin" ? (k: string) => (asked.push(k), made) : (() => { throw new Error(`a render feature asked its host for ${String(key)}`); })()) }) as unknown as RenderHost;
      expect((make as RenderFeatureFactory)(host)).toBe(made);
      expect(asked).toEqual([name]);
    });
  }

  it("the scan reports a Babylon import and an import of render/babylon (the guard bites)", () => {
    const dir = mkdtempSync(join(tmpdir(), "a7-guard-"));
    try {
      const probe = join(dir, "probe.ts");
      writeFileSync(probe, 'import type { Scene } from "@babylonjs/core/scene.js";\n');
      expect(backendImports(probe)).toEqual(["@babylonjs/core/scene.js"]);
      expect(walk([probe]).found).toEqual([`${rel(probe)} -> @babylonjs/core/scene.js`]);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

// Task A8: the Animation plugin's skinning feature (its folder only: the plugin's other features are other tasks'). Its
// drawer is the engine's (`makeBuiltin("skinning")`), driven through the interface's `SkinHost`.
describe("the skinning render feature uses the render interface only (ADR 0827 stage (a), A8)", () => {
  const skinningDir = fileURLToPath(new URL("../../plugins/animation/runtime/features/skinning/", import.meta.url));
  // The factory as the plugin's registration loads it: over the plugin's side of skinned drawing (`scene.ts`).
  const factory = async () => {
    const [m, s] = await Promise.all([import("../../plugins/animation/runtime/features/skinning/renderFeature"), import("../../plugins/animation/runtime/features/skinning/scene")]);
    return m.createSkinningFeature(s.SKINNED_SCENE);
  };

  it("no file of the skinning folder, tests included, imports Babylon or render/babylon", () => {
    const files = sources(skinningDir);
    expect(files.map(rel)).toContain("plugins/animation/runtime/features/skinning/renderFeature.ts");
    expect(files.some((f) => /\.test\.ts$/.test(f))).toBe(true);
    expect(files.flatMap((file) => backendImports(file).map((s) => `${rel(file)} -> ${s}`))).toEqual([]);
  });

  it("the skinning render feature reaches no backend through what it imports", () => {
    const { found, reached } = walk([join(skinningDir, "renderFeature.ts")]);
    expect(reached).toContain("engine/render/feature/index.ts");
    expect(found).toEqual([]);
  });

  it("its factory is marked for the interface, and builds the feature from the skinning drawer and no other service", async () => {
    const f = await factory();
    expect(isRenderFeatureFactory(f)).toBe(true);
    const asked: string[] = [];
    const host = new Proxy({} as RenderHost, {
      get(_target, key) {
        if (key !== "makeBuiltin") throw new Error(`the skinning feature asked its host for ${String(key)}`);
        return (builtin: string, options: { feature: (skin: never) => { dispose(): void } }) => (asked.push(builtin), options.feature({} as never));
      },
    });
    (f as RenderFeatureFactory)(host).dispose();
    expect(asked).toEqual(["skinning"]);
  });
});
