// Under a LightProbeVolume's fields in the Inspector (ADR 0687 §1): "Bake light probes". It bakes the selected volume
// in the editor's World (`lightProbeBake.ts`) with its progress, writes `<scene>.probes/<node-id>.lpv` and points the
// volume at it as one undo step.
import { useState } from "preact/hooks";
import { LightProbeVolume, type LightProbeBakeProgress } from "../../../engine/render/probeVolume/LightProbeVolume";
import { probeGrid } from "../../../engine/render/probeVolume/grid";
import { editor, type InspectorSectionProps } from "../../../editor/sdk";
import { bakeLightProbes } from "./lightProbeBake";
import "../../../editor/ui/bake.css";

const LIGHT_PROBE_VOLUME = "engine.LightProbeVolume";

/** The status line: what the bake is doing, or what the volume uses now. */
function statusText(volume: LightProbeVolume, progress: LightProbeBakeProgress | null): string {
  if (progress) {
    const percent = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
    return `Baking bounce ${progress.bounce} of ${progress.bounces}: ${percent}%`;
  }
  const g = probeGrid([volume.size.x, volume.size.y, volume.size.z], volume.spacing);
  const grid = `${g.counts.join(" × ")} probes`;
  if (volume.refresh === "onLoad") return `Bakes when the scene loads (${grid}).`;
  return volume.bakedData ? `Uses its baked file (${grid}).` : `Not baked yet: bakes when the scene loads (${grid}).`;
}

export function LightProbeBakeSection({ scene, paths }: InspectorSectionProps) {
  const path = paths[0]!;
  const project = editor.project.current;
  void editor.project.version; // the status line follows field edits
  const [progress, setProgress] = useState<LightProbeBakeProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const node = scene.sync.nodeFor(path);
  const volume = node?.getBehavior(LightProbeVolume) ?? null;
  if (!project || !node || !volume) return null;
  const readOnly = project.canSave ? null : "Read-only: open a project folder to bake.";
  const run = async () => {
    setError(null);
    setProgress({ done: 0, total: 1, bounce: 1, bounces: 1 });
    try {
      const file = await bakeLightProbes({
        project, scenePath: scene.path, node, onProgress: setProgress,
        useBake: (ref) => {
          let why: string | null = null;
          editor.scene.edit("Bake light probes", () => {
            why = editor.scene.writeField({ scene, path, type: LIGHT_PROBE_VOLUME }, "bakedData", ref) ?? editor.scene.writeField({ scene, path, type: LIGHT_PROBE_VOLUME }, "refresh", "baked");
          }, scene);
          return why;
        },
      });
      editor.messages.info(`Baked ${node.name}'s light probes: ${file}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      editor.messages.failed(`Couldn't bake ${node.name}'s light probes`, err);
    } finally {
      setProgress(null);
    }
  };
  const baking = progress !== null;
  return (
    <div class="nav-chunk-bake" aria-label="Light probe bake">
      <div class="nav-chunk-bake-row">
        <button disabled={readOnly !== null || baking} title={readOnly ?? "Bake the probes from the scene as it is drawn and save them beside the scene"} onClick={() => void run()}>
          {baking ? "Baking…" : "Bake light probes"}
        </button>
      </div>
      <span class="nav-chunk-bake-status" aria-live="polite">{readOnly ?? statusText(volume, progress)}</span>
      {error && <p class="nav-chunk-error" role="alert">{error}</p>}
    </div>
  );
}
