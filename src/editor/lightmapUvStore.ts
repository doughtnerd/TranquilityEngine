// Where the editor keeps what a model's import decided about lightmap UVs (ADR 0695): `<model>.lightmapuv` beside the
// model, a project file committed with it, so games, the export and headless tools read the layout instead of running
// xatlas. Model loading (`models/parse.ts`) decides when the file is missing or stale and hands its bytes here; this
// writes them into the open project when it can be saved (a read-only sample keeps them in the import cache only), and
// skips a write that wouldn't change the file, so loading a model twice doesn't touch the disk.
import type { LightmapUvHost } from "../engine/models/lightmapUv/cache";
import { joinPath } from "./projectPaths";
import type { EditorProject } from "./projects";
import { currentProject } from "./state";

/** What the store needs of a project. */
export type LightmapUvStoreProject = Pick<EditorProject, "canSave" | "root" | "fileSystem" | "sizeOf" | "writeBinary" | "deleteFile">;

/** True when `a` and `b` hold the same bytes. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * A host's `store` writing into `project()` (asked on every call, so it follows the open project). `what` names the
 * stored data in the one warning a failed write gives (the mesh fields' `.sdf` companion uses this store too, ADR 0784 §1).
 */
export function lightmapUvStore(project: () => LightmapUvStoreProject | null, what = "lightmap UVs"): NonNullable<LightmapUvHost["store"]> {
  let warned = false;
  return async (path, bytes) => {
    const p = project();
    if (!p?.canSave) return;
    try {
      const size = p.sizeOf(path);
      if (!bytes) {
        if (size !== undefined) await p.deleteFile(path);
        return;
      }
      if (size === bytes.length && p.fileSystem && p.root && sameBytes(await p.fileSystem.readBinary(joinPath(p.root, path)), bytes)) return;
      await p.writeBinary(path, bytes);
    } catch (err) {
      if (warned) return;
      warned = true;
      console.warn(`[myco] couldn't store ${what} in ${path}:`, err);
    }
  };
}

/** The editor's store: the open project. */
export const projectLightmapUvStore = (): NonNullable<LightmapUvHost["store"]> => lightmapUvStore(() => currentProject.peek());

/** The editor's store of mesh fields (`<model>.sdf`, ADR 0784 §1): the open project. */
export const projectDistanceFieldStore = (): NonNullable<LightmapUvHost["store"]> => lightmapUvStore(() => currentProject.peek(), "mesh distance fields");
