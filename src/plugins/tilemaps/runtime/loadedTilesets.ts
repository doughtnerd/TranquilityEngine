/**
 * Tileset assets as Tilemaps read them (ADR 0103, 0556): parsed once per version of their JSON, warned about once when
 * missing or bad, and numbered so caches notice a reloaded tileset.
 */
import { Assets } from "../../../engine/scene/Assets";
import { Tileset, parseTileset } from "./tileset";

const warned = new Set<string>();

/** Log `message` the first time `key` is seen (per session). */
export function warnOnce(key: string, message: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[myco] ${message}`);
}

const parsedTilesets = new WeakMap<object, Tileset>();

/** The tileset asset at `path`, parsed once per version of its JSON, or null (warning once) if missing or bad. */
export function loadTileset(path: string): Tileset | null {
  if (!path) return null;
  if (!Assets.has(path)) {
    warnOnce(`missing|${path}`, `tileset "${path}" not found.`);
    return null;
  }
  const raw = Assets.json<object>(path);
  let ts = parsedTilesets.get(raw);
  if (!ts) {
    try {
      const { tileset, problems } = parseTileset(raw, path);
      for (const p of problems) warnOnce(p, p);
      ts = new Tileset(tileset);
    } catch (err) {
      warnOnce(`bad|${path}`, (err as Error).message);
      return null;
    }
    parsedTilesets.set(raw, ts);
  }
  return ts;
}

const tilesetTokens = new WeakMap<Tileset, number>();
let nextTilesetToken = 1;

/** A Tileset's number, so caches keyed by it notice a reloaded tileset (a new Tileset object). */
export function tilesetToken(ts: Tileset): number {
  let t = tilesetTokens.get(ts);
  if (t === undefined) tilesetTokens.set(ts, (t = nextTilesetToken++));
  return t;
}
