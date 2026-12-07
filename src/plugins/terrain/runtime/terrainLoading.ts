/**
 * Loading terrain assets (ADR 0689 §2): each `Terrain` whose `terrain` field names a `*.terrain.json` gets its
 * `TerrainData` (`Terrain._data`). On every World with a Terrain: clients, the dedicated server (colliders and
 * `heightAt` need the heights there too), headless Worlds and the editor's World.
 *
 * - **A World service** (`myco.terrain.data`), started by a scene with a Terrain or a Terrain attaching. Its
 *   `prepareScene` loads the assets a scene's Terrains name before the scene is instantiated, so its first frame has
 *   them (and its colliders their heights).
 * - **Keeping Terrains in step** (`sync`): each frame before the fixed steps (an engine system) and after each
 *   transform propagation (the editor's World, which redraws without stepping).
 * - **Sharing**: one `TerrainData` per file, shared by every Terrain and World naming it. An edit of the JSON alone
 *   (layers, size) updates the shared data's settings in place; new png files (another heightmap) load it again. The
 *   editor, which edits the shared data and then writes the pngs from it, says so (`adoptTerrainFiles`), so its own
 *   save doesn't load back what it holds.
 */
import { type EngineSystem, InitializationSystemGroup, type SystemState } from "../../../engine/core/systems";
import type { World } from "../../../engine/core/World";
import type { WorldServiceDef } from "../../../engine/core/worldServices";
import { Assets, normalizeAssetPath } from "../../../engine/scene/Assets";
import { resolvedComponents } from "../../../engine/scene/resolvedScene";
import { parseTerrain } from "./format";
import { Terrain } from "./Terrain";
import { loadTerrainData, type TerrainData } from "./terrainData";

/** The World service's id (ADR 0135). */
export const TERRAIN_DATA = "myco.terrain.data";

interface Entry {
  /** What the data was loaded from: the JSON value and the URLs of the pngs it names. */
  json: unknown;
  files: string;
  data: TerrainData | null;
  loading: Promise<TerrainData> | null;
}

const entries = new Map<string, Entry>();
const warned = new Set<string>();

/** The JSON value at `path`, or undefined when there's none. */
function jsonAt(path: string): unknown {
  try {
    return Assets.has(path) ? Assets.get(path) : undefined;
  } catch {
    return undefined;
  }
}

/** The URLs of the pngs a terrain's JSON names, joined (what tells another heightmap from the same one). */
function filesOf(path: string, json: unknown): string {
  const { settings } = parseTerrain(json, path);
  const url = (ref: string): string => {
    if (!ref) return "";
    try {
      const p = normalizeAssetPath(ref);
      return Assets.has(p) ? Assets.url(p) : `missing:${p}`;
    } catch {
      return `bad:${ref}`;
    }
  };
  return [url(settings.heightmap), ...settings.splat.map(url)].join("|");
}

function report(data: TerrainData): void {
  for (const p of data.problems) {
    if (warned.has(p.message)) continue;
    warned.add(p.message);
    console.warn(`[myco] terrain: ${p.message}`);
  }
}

/** Start loading `path` (again, when its files changed). The entry, which holds its data once loaded. */
function ensure(path: string): Entry {
  const json = jsonAt(path);
  let e = entries.get(path);
  if (e && e.json === json) return e;
  const files = filesOf(path, json);
  if (e && e.files === files && e.data) {
    // The JSON alone changed (layers, size, height): the loaded heights and weights stay.
    e.json = json;
    e.data.setSettings(parseTerrain(json, path).settings);
    return e;
  }
  const entry: Entry = { json, files, data: e?.data ?? null, loading: null };
  entries.set(path, entry);
  entry.loading = loadTerrainData(path).then((data) => {
    if (entries.get(path) === entry) {
      entry.data = data;
      entry.loading = null;
      report(data);
    }
    return data;
  });
  return entry;
}

/** @internal The loaded data of the terrain at `path`, starting its load when needed (null until loaded). */
export function terrainDataOf(path: string): TerrainData | null {
  return ensure(normalizeAssetPath(path)).data;
}

/** @internal The data of the terrain at `path` once loaded. */
export function whenTerrainLoaded(path: string): Promise<TerrainData> {
  const e = ensure(normalizeAssetPath(path));
  return e.data && !e.loading ? Promise.resolve(e.data) : (e.loading ?? Promise.resolve(e.data!));
}

/**
 * @internal The editor wrote the terrain at `path`'s files from its loaded data (or `data`, to hold from now on): keep
 * that data, now matching the files at their new URLs, instead of loading them back.
 */
export function adoptTerrainFiles(path: string, data?: TerrainData): void {
  const p = normalizeAssetPath(path);
  const json = jsonAt(p);
  const e = entries.get(p);
  const held = data ?? e?.data ?? null;
  if (!held) return;
  if (json !== undefined) held.setSettings(parseTerrain(json, p).settings);
  entries.set(p, { json, files: filesOf(p, json), data: held, loading: null });
}

/** Scene loading: load the terrains the scene's Terrains (and the prefabs it instances) name before it is instantiated. */
async function preloadSceneTerrains(path: string): Promise<void> {
  const refs = new Set<string>();
  for (const c of resolvedComponents(path)) {
    if (c.type !== "engine.Terrain") continue;
    const ref = (c.data as { terrain?: unknown } | undefined)?.terrain;
    if (typeof ref === "string" && ref !== "") refs.add(normalizeAssetPath(ref));
  }
  await Promise.all([...refs].map((r) => whenTerrainLoaded(r)));
}

/** One World's Terrains, kept in step with the data their fields name. */
class TerrainLoader {
  private readonly removeHook: () => void;

  constructor(private readonly world: World) {
    this.removeHook = world._afterPropagation(() => this.sync());
  }

  sync(): void {
    for (const t of this.world._componentsOfType(Terrain)) {
      const ref = typeof t.terrain === "string" ? t.terrain : "";
      t._data = ref ? terrainDataOf(ref) : null;
    }
  }

  dispose(): void {
    this.removeHook();
  }
}

const loaderOf = (world: World): TerrainLoader | null => world.service<TerrainLoader>(TERRAIN_DATA);

/** @internal The World service (ADR 0135) that gives Terrains their data, in every kind of World. */
export const TERRAIN_DATA_SERVICE: WorldServiceDef<null, TerrainLoader> = {
  id: TERRAIN_DATA,
  load: () => Promise.resolve(null),
  create: (world) => new TerrainLoader(world),
  dispose: (loader) => loader.dispose(),
  neededBy: { components: ["engine.Terrain"] },
  runsIn: () => true,
  prepareScene: (_world, path) => preloadSceneTerrains(path),
};

/** @internal Before `start()` and the fixed steps, so a Terrain instantiated by a scene load has its (preloaded) data. */
export const TERRAIN_DATA_SYSTEM: EngineSystem = {
  name: "terrain.Data",
  group: InitializationSystemGroup,
  onUpdate({ world }: SystemState): void {
    loaderOf(world)?.sync();
  },
};
