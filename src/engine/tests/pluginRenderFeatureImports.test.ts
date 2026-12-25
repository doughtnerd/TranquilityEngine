// ADR 0827 stage (a), tasks A4 and A6: the render features of the Decals, Lines, Tilemaps, Sprites, Particles and Terrain plugins are written against the
// plugin-facing render interface (`render/feature`) and name no backend. No file of the three plugin folders (sources,
// editor code and tests alike, plan finding G4) imports Babylon or anything under `render/babylon/`, and neither do the
// modules a render feature imports, however far the chain goes. Each feature's factory is marked `defineRenderFeature`,
// so the backend hands it a `RenderHost`.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isRenderFeatureFactory, type RenderFeatureFactory, type RenderHost, type TerrainBuiltinOptions } from "../render/feature";
import { memoryQuadHost } from "./memoryQuadHost";

const srcDir = fileURLToPath(new URL("../../", import.meta.url));
const babylonDir = fileURLToPath(new URL("../render/babylon/", import.meta.url));

/** A plugin and the modules of its runtime that make up its render feature (the factory's module and what it draws with). */
const PLUGINS = [
  { name: "decals", feature: "decalRenderer.ts", factory: async () => (await import("../../plugins/decals/runtime/decalRenderer")).createDecalsFeature },
  { name: "lines", feature: "linesRenderer.ts", factory: async () => (await import("../../plugins/lines/runtime/linesRenderer")).createLinesFeature },
  { name: "tilemaps", feature: "tilemapRenderer.ts", factory: async () => (await import("../../plugins/tilemaps/runtime/tilemapRenderer")).createTilemapsFeature },
  { name: "sprites", feature: "spritesFeature.ts", factory: async () => (await import("../../plugins/sprites/runtime/spritesFeature")).createSpritesFeature },
  { name: "particles", feature: "particlesFeature.ts", factory: async () => (await import("../../plugins/particles/runtime/particlesFeature")).createParticlesFeature },
  { name: "terrain", feature: "terrainFeature.ts", factory: async () => (await import("../../plugins/terrain/runtime/terrainFeature")).createTerrainFeature },
] as const;

/**
 * Files of a moved plugin that name a backend on purpose, with why. Terrain's registration stays on the Babylon host until
 * `hostBuiltins.ts` lists its drawer (`TERRAIN_ON_BUILTIN` in `terrain/runtime/index.ts`): this file is the only way it
 * builds the feature meanwhile, and goes with that switch.
 */
const EXEMPT: ReadonlyMap<string, string> = new Map([["plugins/terrain/runtime/terrainLegacyFeature.ts", "terrain's temporary path on the Babylon host (A6 switch point)"]]);

/** The plugins whose features draw with the services of the host itself (A4). */
const SERVICE_PLUGINS: ReadonlySet<string> = new Set(["decals", "lines", "tilemaps"]);

const pluginDir = (name: string) => fileURLToPath(new URL(`../../plugins/${name}/`, import.meta.url));

/** `src`-relative path with forward slashes, for messages. */
const rel = (file: string) => relative(srcDir, file).split(sep).join("/");

/** Every module specifier a source file names: static and type imports, re-exports, side-effect and dynamic imports. */
function specifiers(text: string): string[] {
  return [
    ...[...text.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/gm)].map((m) => m[1]!),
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
    for (const s of specifiers(readFileSync(file, "utf8"))) {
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

describe("the Decals, Lines, Tilemaps, Sprites, Particles and Terrain render features use the render interface only (ADR 0827 stage (a), A4, A6)", () => {
  it("finds each plugin's files, tests among them (the scan works)", () => {
    for (const { name, feature } of PLUGINS) {
      const files = sources(pluginDir(name)).map(rel);
      expect(files).toContain(`plugins/${name}/runtime/${feature}`);
      expect(files.some((f) => /\.test\.ts$/.test(f))).toBe(true);
    }
    expect(specifiers(readFileSync(join(pluginDir("lines"), "runtime", "linesRenderer.ts"), "utf8"))).toContain("../../../engine/render/feature");
  });

  for (const { name, feature, factory } of PLUGINS) {
    it(`no file of the ${name} plugin, tests included, imports Babylon or render/babylon`, () => {
      const offenders = sources(pluginDir(name)).filter((file) => !EXEMPT.has(rel(file))).flatMap((file) => backendImports(file).map((s) => `${rel(file)} -> ${s}`));
      expect(offenders).toEqual([]);
    });

    it(`the ${name} render feature reaches no backend through what it imports`, () => {
      const { found, reached } = walk([join(pluginDir(name), "runtime", feature)]);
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
    for (const { name, factory } of PLUGINS) {
      if (!SERVICE_PLUGINS.has(name)) continue;
      const feature = ((await factory()) as RenderFeatureFactory)(host);
      expect(typeof feature.sync).toBe("function");
      feature.dispose();
    }
  });

  // The three that draw with the engine's own drawers (A6) ask the host for one by key and for nothing else; the drawer
  // comes back as the feature they hand the renderer.
  it("sprites, particles and terrain ask the host for their built-in drawer, by key, and for no other service", async () => {
    const made: string[] = [];
    const options: Record<string, unknown> = {};
    const feature = { sync: () => undefined, dispose: () => undefined };
    const host = new Proxy(
      {
        makeBuiltin: (key: string, o: unknown) => {
          made.push(key);
          options[key] = o;
          return feature;
        },
      },
      {
        get(target, key) {
          if (key !== "makeBuiltin") throw new Error(`a render feature asked its host for ${String(key)}`);
          return target.makeBuiltin;
        },
      },
    ) as unknown as RenderHost;
    for (const { name, factory } of PLUGINS) {
      if (SERVICE_PLUGINS.has(name)) continue;
      expect(((await factory()) as RenderFeatureFactory)(host)).toBe(feature);
    }
    expect(made).toEqual(["sprites", "particles", "terrain"]);
    // Terrain hands its drawer the patch grid, the grass clump and its feature over the drawer's drawing.
    const terrain = options.terrain as TerrainBuiltinOptions;
    expect(terrain.geometry.positions.length).toBeGreaterThan(0);
    expect(terrain.geometry.indices(0).length).toBeGreaterThan(0);
    expect(terrain.grass.indices.length).toBeGreaterThan(0);
    const drawing = { create: () => { throw new Error("no terrain yet"); }, createDetails: () => { throw new Error("no terrain yet"); }, view: () => false };
    const built = terrain.feature(drawing);
    expect(typeof built.sync).toBe("function");
    expect(built.loaded!()).toBe(true); // nothing to wait for
    built.dispose();
  });
});
