// Under a Terrain's fields in the Inspector (ADR 0689 §2): the brush the scene view's terrain tool uses (its card's
// Edit Terrain toggle turns the tool on), Import heightmap, and Undo / Redo of the terrain's strokes. The brush is the
// same for every terrain and kept between sessions; strokes are written to the asset's pngs a moment after each. Below
// them, what each layer grows (ADR 0761 §7, `TerrainDetailsList`).
import { useRef, useState } from "preact/hooks";
import { normalizeAssetPath } from "../../../engine/scene/Assets";
import { editor, usePanelHistory, type InspectorSectionProps } from "../../../editor/sdk";
import { Terrain } from "../runtime/Terrain";
import { whenTerrainLoaded } from "../runtime/terrainLoading";
import { importEdit, importHeightmap, TERRAIN_TOOLS } from "./terrainEditing";
import { editingTerrain, setBrush, terrainBrush, terrainHistory } from "./terrainSession";
import { TerrainDetailsList } from "./TerrainDetailsList";
import "./terrainEditor.css";

/** A labelled slider with its value. */
function Slider(props: { label: string; value: number; min: number; max: number; step: number; suffix?: string; onInput: (v: number) => void }) {
  return (
    <label class="terrain-brush-row">
      <span class="terrain-brush-label">{props.label}</span>
      <input type="range" min={props.min} max={props.max} step={props.step} value={props.value} onInput={(e) => props.onInput(Number((e.target as HTMLInputElement).value))} />
      <span class="terrain-brush-value">{`${Math.round(props.value * 100) / 100}${props.suffix ?? ""}`}</span>
    </label>
  );
}

export function TerrainSection({ scene, paths }: InspectorSectionProps) {
  const root = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  usePanelHistory(root, terrainHistory);
  const node = scene.sync.nodeFor(paths[0]!);
  const terrain = node?.getBehavior(Terrain) ?? null;
  const project = editor.project.current;
  const brush = terrainBrush.value;
  const editing = editingTerrain.value !== null;
  if (!node || !terrain) return null;
  const data = terrain._data;
  const ref = terrain.terrain;
  const layers = data?.settings.layers ?? [];
  const readOnly = !project?.canSave ? "Read-only: open a project folder to sculpt and paint." : null;

  const onImport = async (input: HTMLInputElement) => {
    const f = input.files?.[0];
    input.value = "";
    if (!f || !ref) return;
    setError(null);
    try {
      const path = normalizeAssetPath(ref);
      const loaded = await whenTerrainLoaded(path);
      const map = await importHeightmap(f.name, new Uint8Array(await f.arrayBuffer()));
      terrainHistory.push(importEdit(path, loaded, map));
      editor.messages.info(`Imported ${f.name} into ${path} (${map.resolution}×${map.resolution} samples).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      editor.messages.failed(`Couldn't import ${f.name}`, err);
    }
  };

  return (
    <div class="terrain-editor" ref={root} aria-label="Terrain tools" tabIndex={-1}>
      {!ref && <p class="terrain-editor-note">Choose a terrain asset (New… › Terrain in the Assets panel makes one) to sculpt and paint it.</p>}
      {ref && !data && <p class="terrain-editor-note">Loading the terrain…</p>}
      {ref && data && (
        <>
          <div class="terrain-tools" role="radiogroup" aria-label="Terrain tool">
            {TERRAIN_TOOLS.map((t) => (
              <button key={t.id} role="radio" aria-checked={brush.tool === t.id} class={brush.tool === t.id ? "active" : ""} title={t.hint} onClick={() => setBrush({ tool: t.id })}>
                {t.label}
              </button>
            ))}
          </div>
          <Slider label="Size" value={brush.radius} min={0.5} max={Math.max(50, Math.round(Math.max(...data.settings.size) / 8))} step={0.5} suffix=" m" onInput={(radius) => setBrush({ radius })} />
          <Slider label="Strength" value={brush.strength} min={0.01} max={1} step={0.01} onInput={(strength) => setBrush({ strength })} />
          <Slider label="Falloff" value={brush.falloff} min={0} max={1} step={0.01} onInput={(falloff) => setBrush({ falloff })} />
          {brush.tool === "setHeight" && (
            <Slider label="Height" value={Math.min(brush.target, data.settings.height)} min={0} max={data.settings.height} step={0.1} suffix=" m" onInput={(target) => setBrush({ target })} />
          )}
          {brush.tool === "paint" && (
            <div class="terrain-layers" role="radiogroup" aria-label="Layer to paint">
              {layers.map((l, i) => (
                <button key={i} role="radio" aria-checked={brush.layer === i} class={brush.layer === i ? "active" : ""} title={l.albedo ? normalizeAssetPath(l.albedo) : `Layer ${i + 1} (tint ${l.tint})`} onClick={() => setBrush({ layer: i })}>
                  <span class="terrain-layer-swatch" style={{ background: l.tint }} />
                  {`Layer ${i + 1}`}
                </button>
              ))}
            </div>
          )}
          <div class="terrain-editor-row">
            <button onClick={() => file.current?.click()} disabled={!!readOnly} title="Replace the heights with a 16-bit png or a .raw file of 16-bit samples">
              Import heightmap…
            </button>
            <input ref={file} type="file" accept=".png,.raw,.r16" hidden onChange={(e) => void onImport(e.target as HTMLInputElement)} />
            <button onClick={() => terrainHistory.undo()} disabled={!terrainHistory.canUndo} title={terrainHistory.undoLabel ? `Undo ${terrainHistory.undoLabel}` : "Nothing to undo"}>
              Undo
            </button>
            <button onClick={() => terrainHistory.redo()} disabled={!terrainHistory.canRedo} title={terrainHistory.redoLabel ? `Redo ${terrainHistory.redoLabel}` : "Nothing to redo"}>
              Redo
            </button>
          </div>
          <span class="terrain-editor-note" aria-live="polite">
            {readOnly ?? (editing ? "Drag on the terrain in the scene view. Shift+drag with Raise lowers." : "Turn on Edit Terrain in this card's header to sculpt and paint in the scene view.")}
          </span>
          <TerrainDetailsList path={normalizeAssetPath(ref)} />
          <span class="terrain-editor-note">{`${data.heights.resolution}×${data.heights.resolution} samples, ${data.settings.size[0]}×${data.settings.size[1]} m, ${data.settings.height} m high`}</span>
          {error && <p class="terrain-editor-error" role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}
