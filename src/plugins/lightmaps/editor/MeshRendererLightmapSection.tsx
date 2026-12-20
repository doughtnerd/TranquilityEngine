// Under a Mesh Renderer's fields (ADR 0695 as amended): when it contributes to the bake, its model is lightmapped, so its
// lightmap UVs are generated (in the import worker) and stored beside it as soon as Contribute GI is on or its mesh
// changes, and the line here says how that went. Models no lightmapped renderer uses get none; the bake also stores them
// for every model it bakes, which covers renderers turned on elsewhere (prefabs, several nodes at once).
import { useEffect, useState } from "preact/hooks";
import { Assets } from "../../../engine/scene/Assets";
import { LIGHTMAP_UV_SUFFIX } from "../../../engine/scene/importSettings";
import { BUILTIN_PREFIX, storeLightmapUvs } from "../../../engine/scene/models";
import { assetRefPath, editor, sectionField, type InspectorSectionProps } from "../../../editor/sdk";
import "./lightingPanel.css";

/** Per model, the model file's URL when its lightmap UVs were last made current this session (no need to look again). */
const current = new Map<string, string>();

type State = "idle" | "working" | "done" | { error: string };

export function MeshRendererLightmapSection({ info }: InspectorSectionProps) {
  void editor.project.version; // follows file writes (the stored file appearing)
  const project = editor.project.current;
  const lightmapped = sectionField(info, "contributeGI") === true && sectionField(info, "receiveGI") !== "lightProbes";
  const mesh = String(sectionField(info, "mesh") ?? "");
  const path = mesh && !mesh.startsWith(BUILTIN_PREFIX) ? assetRefPath(mesh) : "";
  const known = path !== "" && Assets.has(path);
  const setting = known ? Assets.importSettings(path).lightmapUVs : null;
  const canStore = lightmapped && known && setting === "auto" && project?.canSave === true;
  const [state, setState] = useState<State>("idle");

  useEffect(() => {
    if (!canStore) return;
    const url = Assets.url(path);
    if (current.get(path) === url) return setState("done");
    let live = true;
    setState("working");
    storeLightmapUvs(path).then(
      () => {
        current.set(path, url);
        if (live) setState("done");
      },
      (err: unknown) => live && setState({ error: err instanceof Error ? err.message : String(err) }),
    );
    return () => void (live = false);
  }, [canStore, path, project]);

  if (!lightmapped || !known) return null;
  if (setting === "off") return <p class="lighting-status warning" role="status">This model's Lightmap UVs import setting is Off, so it can't be lightmapped.</p>;
  if (setting === "keep") return <p class="lighting-status muted">Lightmapped with the model's own second UV set (its Lightmap UVs import setting).</p>;
  if (!project?.canSave) return <p class="lighting-status muted">Lightmap UVs are generated and stored when the project can be saved.</p>;
  if (state === "working" || state === "idle") return <p class="lighting-status muted" role="status">Generating this model's lightmap UVs…</p>;
  if (typeof state === "object") return <p class="lighting-status warning" role="status">Couldn't generate this model's lightmap UVs: {state.error}</p>;
  return <p class="lighting-status muted">{Assets.has(path + LIGHTMAP_UV_SUFFIX) ? `Lightmap UVs stored in ${path}${LIGHTMAP_UV_SUFFIX}.` : "No lightmap UVs: this model's meshes are skinned or morphed."}</p>;
}
