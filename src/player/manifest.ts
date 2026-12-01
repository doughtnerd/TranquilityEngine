// Reading a build's `game.json` (ADR 0041, 0631): the player shows a failed read on its screen, so every refusal is a
// sentence that names the file and says what to do, not the browser's JSON parser message alone.
import { MANIFEST_FILE, MANIFEST_FORMAT, type GameManifest } from "../export/format";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The manifest in `text` (game.json's contents); throws an Error with a readable message when it can't be used. */
export function readManifest(text: string): GameManifest {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    // A server that answers a missing file with a page (a 404 or an index fallback) sends HTML.
    if (/^\s*</.test(text)) throw new Error(`${MANIFEST_FILE} came back as a web page, not the game's manifest: the server may not have the file. Check the build was copied whole.`);
    throw new Error(`${MANIFEST_FILE} isn't valid JSON (${(err as Error).message}). Export the game again.`);
  }
  if (!isRecord(value)) throw new Error(`${MANIFEST_FILE} doesn't hold a game manifest (an object). Export the game again.`);
  if (value.format !== MANIFEST_FORMAT) throw new Error(`This player reads ${MANIFEST_FILE} format ${MANIFEST_FORMAT}, but the game is format ${String(value.format)}. Export it again.`);
  return value as unknown as GameManifest;
}
