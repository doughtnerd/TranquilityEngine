/**
 * Loading the baked shore maps (ADR 0663 §2): each `WaterSurface` whose `depthMap` names a `.waterdepth` file gets the
 * decoded map (`setSurfaceDepthMap`), so its waves shoal on the CPU (`sampleSurface`, buoyancy) as the shader shoals
 * them. On every World that has a surface: clients, the dedicated server and headless Worlds (buoyancy samples the
 * shoaled waves there too), and the editor's World (its scene view shows the surf).
 *
 * - **A World service** (`myco.water.depthMaps`), started by a scene with a `WaterSurface` or a surface attaching.
 *   Its `prepareScene` fetches and decodes the maps a scene's surfaces name before the scene is instantiated, so a
 *   scene load waits for them (ADR 0616 readiness: they are loaded with the scene's other assets).
 * - **Keeping surfaces in step** (`sync`): each frame before the fixed steps (the `water.DepthMaps` engine system, so
 *   the first fixed step's buoyancy already shoals) and after each transform propagation (the editor's World, which
 *   redraws without stepping). A surface gets its map when its field names one, a new one when the field or the
 *   file changes (a rebake gives the file a new URL), and none when the field is emptied or the surface goes.
 * - **Failures**: a missing file, a failed fetch or a file that doesn't decode logs one warning (per file and URL)
 *   and leaves the surface without a map: open water, as without a bake.
 *
 * Decoded maps are shared by every surface and World that names the same file at the same URL; they're read-only.
 */
import { type EngineSystem, InitializationSystemGroup, type SystemState } from "../../../engine/core/systems";
import type { World } from "../../../engine/core/World";
import type { WorldServiceDef } from "../../../engine/core/worldServices";
import { decodeWaterDepthMap, setSurfaceDepthMap, type WaterDepthMap } from "../../../engine/render/water/depthMap";
import { WaterSurface } from "../../../engine/render/water/WaterSurface";
import { Assets, fetchAssetBytes, normalizeAssetPath } from "../../../engine/scene/Assets";
import { resolvedComponents } from "../../../engine/scene/resolvedScene";

/** The World service's id (ADR 0135). */
export const WATER_DEPTH_MAPS = "myco.water.depthMaps";

// ------------------------------------------------------------------------------------------- the files

/** Each file's decoded map by URL (null: it failed, already reported), and the loads in flight. */
const decoded = new Map<string, WaterDepthMap | null>();
const loads = new Map<string, Promise<WaterDepthMap | null>>();
/** Warnings already given, so each failure is reported once. */
const warned = new Set<string>();

function warnOnce(key: string, message: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[myco] water: ${message} The surface has no shore map: its waves don't shoal there.`);
}

/** The URL a reference's file is served at, or null (warned) when the project has no such file. */
function urlOf(ref: string): string | null {
  const path = normalizeAssetPath(ref);
  try {
    if (Assets.has(path)) return Assets.url(path);
  } catch {
    // fall through: not a file with a URL
  }
  warnOnce(`missing:${path}`, `the shore map "${path}" isn't in the project (bake the shoreline again, or clear the surface's Depth Map).`);
  return null;
}

/** Fetch and decode a file (once per URL). Never rejects: a failure is warned about and gives null. */
function load(ref: string, url: string): Promise<WaterDepthMap | null> {
  if (decoded.has(url)) return Promise.resolve(decoded.get(url)!);
  let loading = loads.get(url);
  if (!loading) {
    const path = normalizeAssetPath(ref);
    loading = fetchAssetBytes(url)
      .then((bytes) => decodeWaterDepthMap(bytes))
      .catch((err: unknown) => {
        warnOnce(`load:${url}`, `couldn't load the shore map "${path}": ${err instanceof Error ? err.message : String(err)}.`);
        return null;
      })
      .then((map) => {
        decoded.set(url, map);
        loads.delete(url);
        return map;
      });
    loads.set(url, loading);
  }
  return loading;
}

/**
 * @internal The map a file at `url` holds, known without fetching it: the editor's bake hands over the map it just
 * wrote, so surfaces naming the file get it at once instead of fetching and decoding it back.
 */
export function primeWaterDepthMap(url: string, map: WaterDepthMap): void {
  decoded.set(url, map);
}

/** The shore maps the `WaterSurface`s of a scene (and the prefabs it instances) name. */
function sceneDepthMapRefs(path: string): string[] {
  const refs = new Set<string>();
  for (const c of resolvedComponents(path)) {
    if (c.type !== "engine.WaterSurface") continue;
    const ref = (c.data as { depthMap?: unknown } | undefined)?.depthMap;
    if (typeof ref === "string" && ref !== "") refs.add(ref);
  }
  return [...refs];
}

/** Scene loading: fetch and decode the scene's shore maps before it is instantiated. */
async function preloadSceneDepthMaps(path: string): Promise<void> {
  await Promise.all(sceneDepthMapRefs(path).map((ref) => {
    const url = urlOf(ref);
    return url === null ? null : load(ref, url);
  }));
}

// ------------------------------------------------------------------------------------------- one World's surfaces

/** What a surface was last given: the field's value and the URL it resolved to. */
interface Tracked {
  ref: string;
  url: string | null;
  /** The sync pass that last saw the surface. */
  seen: number;
}

/** One World's shore maps: which file each surface has. */
class WaterDepthMaps {
  private readonly tracked = new Map<WaterSurface, Tracked>();
  private pass = 0;
  private readonly removeHook: () => void;

  constructor(private readonly world: World) {
    this.removeHook = world._afterPropagation(() => this.sync());
  }

  /** Give each surface the map its field names now; take maps from surfaces that went. */
  sync(): void {
    const pass = ++this.pass;
    for (const surface of this.world._componentsOfType(WaterSurface)) {
      const ref = typeof surface.depthMap === "string" ? surface.depthMap : "";
      let t = this.tracked.get(surface);
      if (t && t.ref === ref && (ref === "" || t.url === this.currentUrl(ref))) {
        t.seen = pass;
        continue;
      }
      const url = ref === "" ? null : urlOf(ref);
      // Only take back a map this service gave: a surface first seen with no file keeps whatever it has.
      const gaveOne = t !== undefined && t.ref !== "";
      if (!t) this.tracked.set(surface, (t = { ref, url, seen: pass }));
      else Object.assign(t, { ref, url, seen: pass });
      if (url === null) {
        if (gaveOne || ref !== "") setSurfaceDepthMap(surface, null);
        continue;
      }
      if (decoded.has(url)) {
        setSurfaceDepthMap(surface, decoded.get(url)!);
        continue;
      }
      setSurfaceDepthMap(surface, null); // until it loads
      void load(ref, url).then((map) => {
        // Still wanted: the surface is here, its field and the file's URL unchanged.
        if (this.tracked.get(surface) === t && t.ref === ref && t.url === url) setSurfaceDepthMap(surface, map);
      });
    }
    if (this.tracked.size === 0) return;
    for (const [surface, t] of this.tracked) {
      if (t.seen === pass) continue;
      setSurfaceDepthMap(surface, null);
      this.tracked.delete(surface);
    }
  }

  /** The URL `ref`'s file is served at now, without warning (null: none). */
  private currentUrl(ref: string): string | null {
    try {
      const path = normalizeAssetPath(ref);
      return Assets.has(path) ? Assets.url(path) : null;
    } catch {
      return null;
    }
  }

  dispose(): void {
    this.removeHook();
    for (const surface of this.tracked.keys()) setSurfaceDepthMap(surface, null);
    this.tracked.clear();
  }
}

const mapsOf = (world: World): WaterDepthMaps | null => world.service<WaterDepthMaps>(WATER_DEPTH_MAPS);

/** @internal The World service (ADR 0135) that loads surfaces' shore maps, in every kind of World. */
export const WATER_DEPTH_MAPS_SERVICE: WorldServiceDef<null, WaterDepthMaps> = {
  id: WATER_DEPTH_MAPS,
  load: () => Promise.resolve(null),
  create: (world) => new WaterDepthMaps(world),
  dispose: (maps) => maps.dispose(),
  neededBy: { components: ["engine.WaterSurface"] },
  // The editor's World too: its scene view shoals the waves it draws.
  runsIn: () => true,
  prepareScene: (_world, path) => preloadSceneDepthMaps(path),
};

/**
 * @internal Before `start()` and the fixed steps, so a surface instantiated by a scene load has its (preloaded) map
 * when buoyancy first samples it. Cheap: a few string compares per surface.
 */
export const WATER_DEPTH_MAPS_SYSTEM: EngineSystem = {
  name: "water.DepthMaps",
  group: InitializationSystemGroup,
  onUpdate({ world }: SystemState): void {
    mapsOf(world)?.sync();
  },
};
