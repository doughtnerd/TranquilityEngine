// The Terrain card's Details (ADR 0761 §7): under each layer, what grows on it (as Unreal's grass types on a landscape
// layer). Edits go to the terrain asset through its asset document (one undo step each, the file written a moment later),
// and the scene view's details follow the file. No paint tool of their own: paint the layer.
import { AssetPicker, ColorField, SliderField, editor, openAssetDocument, type AssetDocument, type EditOptions } from "../../../editor/sdk";
import { BUILTIN_GRASS, type TerrainLayerDetail, type TerrainSettings } from "../runtime/format";
import { addDetail, removeDetail, setDetail } from "./terrainDetailEdits";

/** A labelled control row. */
function Field(props: { label: string; title?: string; children: preact.ComponentChildren }) {
  return (
    <label class="terrain-detail-row" title={props.title}>
      <span class="terrain-brush-label">{props.label}</span>
      {props.children}
    </label>
  );
}

/** A number box that commits a finite value. */
function NumberBox(props: { value: number; label: string; min: number; max?: number; step: number; disabled?: boolean; onCommit: (v: number) => void }) {
  return (
    <input
      type="number"
      aria-label={props.label}
      min={props.min}
      max={props.max}
      step={props.step}
      value={props.value}
      disabled={props.disabled}
      onChange={(e) => {
        const n = (e.currentTarget as HTMLInputElement).valueAsNumber;
        if (Number.isFinite(n) && n >= props.min && (props.max === undefined || n <= props.max)) props.onCommit(n);
      }}
    />
  );
}

function DetailCard(props: { detail: TerrainLayerDetail; name: string; readOnly: boolean; set: (patch: Partial<TerrainLayerDetail>, label: string, drag?: boolean) => void; remove: () => void }) {
  const { detail: d, name, readOnly, set } = props;
  return (
    <div class="terrain-detail" role="group" aria-label={name}>
      <Field label="Mesh" title="Built-in grass (a generated clump of blades), or a model whose first level of detail is scattered">
        <AssetPicker value={d.mesh === BUILTIN_GRASS ? "" : d.mesh} kinds={["mesh"]} label={`${name} mesh`} none="Built-in grass" disabled={readOnly} onCommit={(v) => set({ mesh: v || BUILTIN_GRASS }, "Set detail mesh")} />
      </Field>
      <Field label="Material" title="A material asset; none draws the mesh's own (the built-in grass look for built-in grass)">
        <AssetPicker value={d.material} kinds={["material"]} label={`${name} material`} none="Its own" disabled={readOnly} onCommit={(v) => set({ material: v }, "Set detail material")} />
      </Field>
      <Field label="Density" title="Instances per square metre where the layer weighs 1, fewer where it weighs less">
        <NumberBox value={d.density} label={`${name} density`} min={0} max={1000} step={0.5} disabled={readOnly} onCommit={(density) => set({ density }, "Set detail density")} />
      </Field>
      <Field label="Min weight" title="Where the layer weighs less than this, nothing grows">
        <SliderField value={d.minWeight} min={0} max={1} step={0.01} label={`${name} min weight`} disabled={readOnly} onValue={(minWeight, drag) => set({ minWeight }, "Set detail min weight", drag)} />
      </Field>
      <Field label="Scale" title="Each instance's random size, between these">
        <span class="terrain-detail-pair">
          <NumberBox value={d.scale[0]} label={`${name} smallest scale`} min={0.01} step={0.05} disabled={readOnly} onCommit={(v) => set({ scale: [v, Math.max(v, d.scale[1])] }, "Set detail scale")} />
          <NumberBox value={d.scale[1]} label={`${name} largest scale`} min={0.01} step={0.05} disabled={readOnly} onCommit={(v) => set({ scale: [Math.min(v, d.scale[0]), v] }, "Set detail scale")} />
        </span>
      </Field>
      <Field label="Max slope" title="Degrees: steeper ground grows nothing">
        <SliderField value={d.maxSlope} min={0} max={90} step={1} label={`${name} max slope`} disabled={readOnly} onValue={(maxSlope, drag) => set({ maxSlope }, "Set detail max slope", drag)} />
      </Field>
      <Field label="Align" title="0 grows upright, 1 along the ground's slope">
        <SliderField value={d.alignToGround} min={0} max={1} step={0.05} label={`${name} align to ground`} disabled={readOnly} onValue={(alignToGround, drag) => set({ alignToGround }, "Set detail alignment", drag)} />
      </Field>
      <Field label="Distance" title="Metres from the camera where it ends, faded over the last fifth (scaled by the quality tier)">
        <NumberBox value={d.distance} label={`${name} distance`} min={1} step={5} disabled={readOnly} onCommit={(distance) => set({ distance }, "Set detail distance")} />
      </Field>
      <Field label="Colours" title="Healthy and dry tints, mixed across the terrain in large patches">
        <span class="terrain-detail-pair">
          <ColorField value={d.colors[0]} label={`${name} healthy colour`} disabled={readOnly} onValue={(c, drag) => set({ colors: [c.slice(0, 7), d.colors[1]] }, "Set detail colour", drag)} />
          <ColorField value={d.colors[1]} label={`${name} dry colour`} disabled={readOnly} onValue={(c, drag) => set({ colors: [d.colors[0], c.slice(0, 7)] }, "Set detail colour", drag)} />
        </span>
      </Field>
      <Field label="Wind" title="How much the scene's WindZone sways it, 0 to 1">
        <SliderField value={d.wind} min={0} max={1} step={0.05} label={`${name} wind`} disabled={readOnly} onValue={(wind, drag) => set({ wind }, "Set detail wind", drag)} />
      </Field>
      <Field label="Cast shadows">
        <input type="checkbox" aria-label={`${name} casts shadows`} checked={d.castShadows} disabled={readOnly} onChange={(e) => set({ castShadows: (e.currentTarget as HTMLInputElement).checked }, "Set detail shadows")} />
      </Field>
      <div class="terrain-editor-row">
        <button onClick={props.remove} disabled={readOnly} title={`Remove ${name}`}>
          Remove
        </button>
      </div>
    </div>
  );
}

/** The details of every layer of the terrain asset at `path`. */
export function TerrainDetailsList(props: { path: string }) {
  const project = editor.project.current;
  if (!project) return null;
  const doc: AssetDocument<TerrainSettings> = openAssetDocument<TerrainSettings>(project, props.path, "terrain");
  const settings = doc.value.value;
  const readOnly = doc.readOnly;
  const edit = (next: TerrainSettings, options: EditOptions) => {
    if (next !== settings) doc.edit(next, options);
  };
  return (
    <div class="terrain-details" data-asset-document={doc.path} tabIndex={-1} aria-label="Terrain details">
      <span class="terrain-details-head">Details</span>
      {settings.layers.map((layer, li) => (
        <section key={li} class="terrain-detail-layer" aria-label={`Layer ${li + 1} details`}>
          <div class="terrain-editor-row">
            <span class="terrain-layer-swatch" style={{ background: layer.tint }} />
            <span class="terrain-detail-layer-name">{`Layer ${li + 1}`}</span>
            <button onClick={() => edit(addDetail(settings, li), { label: "Add detail" })} disabled={readOnly} title="Grow grass or plants where this layer is painted">
              Add detail
            </button>
          </div>
          {layer.details.length === 0 && <p class="terrain-editor-note">Nothing grows on this layer.</p>}
          {layer.details.map((d, di) => (
            <DetailCard
              key={di}
              detail={d}
              name={`Layer ${li + 1} detail ${di + 1}`}
              readOnly={readOnly}
              set={(patch, label, drag = false) => edit(setDetail(settings, li, di, patch), { label, coalesce: drag })}
              remove={() => edit(removeDetail(settings, li, di), { label: "Remove detail" })}
            />
          ))}
        </section>
      ))}
    </div>
  );
}
