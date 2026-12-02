// Under a WaterWake's fields in the Inspector (ADR 0665): "Bake footprint". It projects the meshes on the wake's node
// and under it into a grayscale PNG beside the scene (`wakeFootprintBake.ts`) and sets the wake's footprint, its size
// and offset, and its draft (the hull's depth below the node's origin) as one undo step. The PNG is the artist's to
// paint over afterwards; baking again overwrites it.
import { useState } from "preact/hooks";
import { WaterWake } from "../../../engine/render/water/WaterWake";
import { normalizeAssetPath } from "../../../engine/scene/assetPath";
import { editor, type InspectorSectionProps } from "../../../editor/sdk";
import { bakeWakeFootprint } from "./wakeFootprintBake";

const WATER_WAKE = "engine.WaterWake";

export function WakeFootprintSection({ scene, paths }: InspectorSectionProps) {
  const path = paths[0]!;
  const project = editor.project.current;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Baking over a footprint already set waits for a second click: it overwrites the image, painting and all. */
  const [confirming, setConfirming] = useState(false);
  const node = scene.sync.nodeFor(path);
  const wake = node?.getBehavior(WaterWake) ?? null;
  if (!project || !node || !wake) return null;
  const run = async () => {
    setConfirming(false);
    setBusy(true);
    setError(null);
    try {
      const { path: file, ref, image } = await bakeWakeFootprint({ project, scenePath: scene.path, world: scene.sync.world, node, current: wake.footprint });
      const place = { scene, path, type: WATER_WAKE };
      let why: string | null = null;
      editor.scene.edit(`Bake ${node.name}'s footprint`, () => {
        why = editor.scene.writeField(place, "footprint", ref)
          ?? editor.scene.writeField(place, "footprintSize", [round(image.sizeX), round(image.sizeZ)])
          ?? editor.scene.writeField(place, "footprintOffset", [round(image.offsetX), round(image.offsetZ)])
          ?? editor.scene.writeField(place, "draft", round(image.depth));
      }, scene);
      if (why) throw new Error(`Baked ${file}, but couldn't set the wake's fields: ${why}`);
      editor.messages.info(`Baked ${node.name}'s footprint: ${file} (${image.width} × ${image.height}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      editor.messages.failed(`Couldn't bake ${node.name}'s footprint`, err);
    } finally {
      setBusy(false);
    }
  };
  const readOnly = project.canSave ? null : "Read-only: open a project folder to bake.";
  return (
    <div class="nav-chunk-bake" aria-label="Footprint bake">
      <div class="nav-chunk-bake-row">
        {confirming ? (
          <>
            <button onClick={() => void run()}>Overwrite</button>
            <button onClick={() => setConfirming(false)}>Cancel</button>
          </>
        ) : (
          <button
            disabled={readOnly !== null || busy}
            title={readOnly ?? "Project the meshes under this node straight down into a grayscale image beside the scene, and use it as the wake's footprint"}
            onClick={() => (wake.footprint ? setConfirming(true) : void run())}
          >
            {busy ? "Baking…" : "Bake footprint"}
          </button>
        )}
      </div>
      <span class="nav-chunk-bake-status" role="status">
        {confirming
          ? `Overwrite ${normalizeAssetPath(wake.footprint)}, including any painting on it?`
          : readOnly ?? (wake.footprint ? `Footprint: ${normalizeAssetPath(wake.footprint)}` : "No footprint: the hull presses an ellipse.")}
      </span>
      {error && <p class="nav-chunk-error" role="alert">{error}</p>}
    </div>
  );
}

/** Millimetres are plenty in the scene file. */
const round = (v: number) => Math.round(v * 1000) / 1000;
