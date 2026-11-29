// The project's audio cache store (ADR 0351 §5): converted sounds kept in the project folder (`.myco/cache/audio/`, by
// content hash), so the editor's export and the Studio's conversions reuse each other's work. A project without a folder
// has none.
import { NO_AUDIO_CACHE, type AudioCacheStore } from "../export/audio";
import { joinPath } from "./projectPaths";
import type { EditorProject } from "./projects";

/** The project's audio cache folder (paths relative to the project); none without a folder. */
export function projectAudioCache(project: EditorProject): AudioCacheStore {
  const fs = project.fileSystem, root = project.root;
  if (!fs || !root) return NO_AUDIO_CACHE;
  return {
    read: (path) => fs.readBinary(joinPath(root, path)).catch(() => null),
    write: async (path, bytes) => {
      const dir = path.split("/").slice(0, -1);
      for (let i = 1; i <= dir.length; i++) {
        const at = joinPath(root, dir.slice(0, i).join("/"));
        if (!(await fs.exists(at))) await fs.mkdir(at);
      }
      await fs.writeBinary(joinPath(root, path), bytes);
    },
  };
}
