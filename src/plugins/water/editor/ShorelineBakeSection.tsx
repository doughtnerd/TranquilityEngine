// Under a WaterSurface's fields in the Inspector (ADR 0657 §2): "Bake shoreline". It bakes the selected surface from
// the editor's World through the scene view's viewport (`shorelineBake.ts`), a few thousand rays a frame with progress
// and Cancel, writes the file and sets `depthMap` as an undo step. The status line says whether the map is out of
// date: the inputs' hash is worked out a moment after each scene edit, not every frame.
import { useEffect, useRef, useState } from "preact/hooks";
import { viewport } from "../../../engine/editor";
import { surfaceDepthMap } from "../../../engine/render/water/depthMap";
import { WaterSurface } from "../../../engine/render/water/WaterSurface";
import { editor, pathKey, type InspectorSectionProps } from "../../../editor/sdk";
import { bakeShoreline, shorelineHash, type ShorelineProgress } from "./shorelineBake";
import { ShorelineBakeView, shorelineStatus } from "./ShorelineBakeView";

const WATER_SURFACE = "engine.WaterSurface";
/** How long after the last scene edit the stale check runs. */
const STALE_CHECK_DELAY_MS = 400;

export function ShorelineBakeSection({ scene, paths }: InspectorSectionProps) {
  const path = paths[0]!;
  const key = pathKey(path);
  const project = editor.project.current;
  const version = editor.project.version;
  const [progress, setProgress] = useState<ShorelineProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hash, setHash] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const node = scene.sync.nodeFor(path);
  const surface = node?.getBehavior(WaterSurface) ?? null;

  // The inputs' hash, a moment after each edit (and once the map has had a moment to load).
  useEffect(() => {
    const timer = setTimeout(() => {
      const n = scene.sync.nodeFor(path), s = n?.isValid ? n.getBehavior(WaterSurface) : null;
      setHash(s ? shorelineHash(scene.sync.world, s) : null);
    }, STALE_CHECK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [scene, key, version]);
  // Leaving the Inspector cancels a bake still running.
  useEffect(() => () => abort.current?.abort(), []);

  if (!project || !node || !surface) return null;
  const run = async () => {
    const controller = new AbortController();
    abort.current = controller;
    setError(null);
    setProgress({ done: 0, total: 1 });
    try {
      const world = scene.sync.world;
      const { path: file } = await bakeShoreline({
        project, scenePath: scene.path, world, node, viewport: viewport(world), signal: controller.signal, onProgress: setProgress,
        setDepthMap: (ref) => editor.scene.writeField({ scene, path, type: WATER_SURFACE }, "depthMap", ref),
      });
      if (surface.node.isValid) setHash(shorelineHash(world, surface));
      editor.messages.info(`Baked ${node.name}'s shoreline: ${file}.`);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") editor.messages.info(`Cancelled ${node.name}'s shoreline bake.`);
      else {
        setError(err instanceof Error ? err.message : String(err));
        editor.messages.failed(`Couldn't bake ${node.name}'s shoreline`, err);
      }
    } finally {
      if (abort.current === controller) abort.current = null;
      setProgress(null);
    }
  };
  return (
    <ShorelineBakeView
      status={shorelineStatus(surface.depthMap, surfaceDepthMap(surface), hash)}
      progress={progress}
      readOnly={project.canSave ? null : "Read-only: open a project folder to bake."}
      error={error}
      onBake={() => void run()}
      onCancel={() => abort.current?.abort()}
    />
  );
}
