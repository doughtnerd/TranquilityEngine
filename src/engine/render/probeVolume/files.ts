/**
 * Loading baked light probe files (`.lpv`, ADR 0687 §1): fetched and decoded once per URL and shared by every volume
 * and World that names the same file. The editor's bake hands over what it just wrote (`primeProbeVolumeFile`), so a
 * volume pointed at the new file takes it at once instead of fetching it back. Never rejects: a failure resolves null
 * with the reason, for the caller to warn about once.
 */
import { fetchAssetBytes, normalizeAssetPath } from "../../scene/Assets";
import { decodeProbeVolume, type ProbeVolumeData } from "./lpvFile";

type Loaded = { data: ProbeVolumeData; error: null } | { data: null; error: string };

const decoded = new Map<string, Loaded>();
const loads = new Map<string, Promise<Loaded>>();

/** The file at `url`, decoded (once per URL). */
export function loadProbeVolumeFile(url: string): Promise<Loaded> {
  const known = decoded.get(url);
  if (known) return Promise.resolve(known);
  let loading = loads.get(url);
  if (!loading) {
    loading = fetchAssetBytes(url)
      .then((bytes): Loaded => ({ data: decodeProbeVolume(bytes), error: null }))
      .catch((err: unknown): Loaded => ({ data: null, error: err instanceof Error ? err.message : String(err) }))
      .then((loaded) => {
        decoded.set(url, loaded);
        loads.delete(url);
        return loaded;
      });
    loads.set(url, loading);
  }
  return loading;
}

/** `data` is what the file at `url` holds (the editor just wrote it): later loads of `url` take it without fetching. */
export function primeProbeVolumeFile(url: string, data: ProbeVolumeData): void {
  decoded.set(url, { data, error: null });
}

/** A file-name-safe version of a node id or name. */
const safeName = (s: string) => s.replace(/[\\/:*?"<>|#]+/g, "-").trim() || "probes";

/** A scene path without its `.scene.json` / `.prefab.json` (or other) ending: `scenes/hall.scene.json` → `scenes/hall`. */
const sceneStem = (scenePath: string) => scenePath.replace(/\.(scene|prefab)\.json$/i, "").replace(/\.[^./]*$/, "");

/**
 * Where a volume's bake goes (the cube-capture bake of ADR 0687 and the lightmap tracer's of ADR 0690 §4): the `.lpv`
 * file its `bakedData` already names (overwritten), else `<scene>.probes/<node id or name>.lpv`.
 */
export function probeVolumeBakePath(scenePath: string, node: { readonly id: string; readonly name: string }, current: unknown): string {
  const named = typeof current === "string" ? normalizeAssetPath(current).split("#")[0]! : "";
  if (/\.lpv$/i.test(named)) return named;
  return `${sceneStem(scenePath)}.probes/${safeName(node.id || node.name)}.lpv`;
}
