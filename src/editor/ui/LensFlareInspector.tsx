import { Color } from "../../engine/core/color";
import { LENS_FLARE_ELEMENT_TYPES, type LensFlareAsset, type LensFlareElement } from "../../engine/scene/lensFlare";
import { AssetPicker } from "../assetPicker";
import { AssetDocumentFrame } from "../assetDocumentFrame";
import { openAssetDocument } from "../assetDocuments";
import { addElement, duplicateElement, elementSummary, moveElement, patchElement, removeElement, sameLensFlare, TYPE_LABELS, visibleRows, type LensFlareRow } from "../lensFlareEditorLogic";
import { currentProject, docVersion } from "../state";
import { EmptyState } from "../widgets/EmptyState";
import { takeChecked, takeNumber, takeValue } from "../widgets/controlledInput";
import { ColorField, SliderField } from "../widgets/valueControls";
import "./lensFlareInspector.css";

/**
 * A lens flare asset (`*.lensflare.json`, ADR 0785 §4.2), edited in place: its elements in drawing order, each a card
 * of the rows its shape shows (`lensFlareEditorLogic.ts`). Each change is one undo step through the asset document
 * (one per slider or colour drag) and writes the file, and every `LensFlare` using it shows it straight away.
 */
export function LensFlareInspector(props: { path: string }) {
  docVersion.value; // rewritten by this inspector, or on disk
  const { path } = props;
  const project = currentProject.value;
  if (!project) return <EmptyState compact title="Nothing selected" />;
  const doc = openAssetDocument<LensFlareAsset>(project, path, "lensflare");
  const flare = doc.value.value;
  const readOnly = doc.readOnly;

  const apply = (next: LensFlareAsset, label: string, drag = false) => {
    if (!sameLensFlare(next, doc.value.peek())) doc.edit(next, { label, ...(drag ? { coalesce: true } : {}) });
    else if (!drag) void doc.flush();
  };
  const set = (index: number, patch: Partial<LensFlareElement>, drag = false) => apply(patchElement(doc.value.peek(), index, patch), "Edit lens flare element", drag);

  const row = (e: LensFlareElement, index: number, r: LensFlareRow) => {
    const id = r.key;
    const shown = e[r.key as keyof LensFlareElement];
    let control;
    if (r.control === "number") {
      const value = shown as number;
      control = r.slider ? (
        <SliderField label={r.label} min={r.min ?? 0} max={r.max ?? 1} step={r.step} clamp value={value} disabled={readOnly} onValue={(v, drag) => set(index, { [id]: v }, drag)} />
      ) : (
        <input
          type="number"
          step={r.step}
          min={r.min}
          max={r.max}
          aria-label={r.label}
          disabled={readOnly}
          value={value}
          onChange={(ev) => {
            const v = takeNumber(ev, value);
            if (Number.isFinite(v)) set(index, { [id]: v });
          }}
        />
      );
    } else if (r.control === "choice") {
      control = (
        <select aria-label={r.label} disabled={readOnly} value={shown as string} onChange={(ev) => set(index, { [id]: takeValue(ev, shown as string) })}>
          {r.options.map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
      );
    } else if (r.control === "checkbox") {
      control = <input type="checkbox" aria-label={r.label} disabled={readOnly} checked={shown as boolean} onChange={(ev) => set(index, { [id]: takeChecked(ev) })} />;
    } else if (r.control === "color") {
      control = <ColorField label={r.label} alpha showHex value={e.tint.toHex()} disabled={readOnly} onValue={(hex, drag) => set(index, { tint: Color.from(hex) }, drag)} />;
    } else if (r.control === "texture") {
      control = <AssetPicker label={r.label} kinds={["texture", "sprite"]} value={shown as string} stored="path" disabled={readOnly} onCommit={(v) => set(index, { texture: v })} />;
    } else {
      const pair = shown as [number, number];
      const end = (which: 0 | 1, text: string) => (
        <input
          type="number"
          step={r.step}
          min={r.min}
          max={r.max}
          aria-label={`${r.label} ${text}`}
          disabled={readOnly}
          value={pair[which]}
          onChange={(ev) => {
            const v = takeNumber(ev, pair[which]);
            if (Number.isFinite(v)) set(index, { [id]: which === 0 ? [v, pair[1]] : [pair[0], v] });
          }}
        />
      );
      control = (
        <span class="lensflare-pair">
          {end(0, "start")}
          {end(1, "end")}
        </span>
      );
    }
    return (
      <label class="import-row" key={id} title={r.hint}>
        <span>{r.label}</span>
        {control}
      </label>
    );
  };

  const last = flare.elements.length - 1;
  return (
    <AssetDocumentFrame doc={doc} kind="Lens Flare" class="inspector-body asset-inspector">
      {flare.elements.length === 0 && <p class="asset-inspector-note">This flare has no elements: nothing is drawn. Add one below.</p>}
      {flare.elements.map((e, i) => (
        <section class="component asset-import-card lensflare-element" role="group" aria-label={`Element ${i + 1}`} key={i}>
          <header class="lensflare-element-head">
            <h3 title={elementSummary(e)}>
              {i + 1}. {elementSummary(e)}
            </h3>
            <span class="lensflare-element-actions">
              <button title="Draw earlier" aria-label={`Move element ${i + 1} up`} disabled={readOnly || i === 0} onClick={() => apply(moveElement(doc.value.peek(), i, -1), "Move lens flare element")}>
                Up
              </button>
              <button title="Draw later" aria-label={`Move element ${i + 1} down`} disabled={readOnly || i === last} onClick={() => apply(moveElement(doc.value.peek(), i, 1), "Move lens flare element")}>
                Down
              </button>
              <button title="Add a copy of this element after it" aria-label={`Duplicate element ${i + 1}`} disabled={readOnly} onClick={() => apply(duplicateElement(doc.value.peek(), i), "Duplicate lens flare element")}>
                Duplicate
              </button>
              <button title="Remove this element" aria-label={`Remove element ${i + 1}`} disabled={readOnly} onClick={() => apply(removeElement(doc.value.peek(), i), "Remove lens flare element")}>
                Remove
              </button>
            </span>
          </header>
          {visibleRows(e).map((r) => row(e, i, r))}
        </section>
      ))}
      <div class="lensflare-add" role="group" aria-label="Add element">
        {LENS_FLARE_ELEMENT_TYPES.map((type) => (
          <button key={type} title={`Add a ${TYPE_LABELS[type].toLowerCase()} element after the last`} disabled={readOnly} onClick={() => apply(addElement(doc.value.peek(), type), "Add lens flare element")}>
            Add {TYPE_LABELS[type]}
          </button>
        ))}
      </div>
    </AssetDocumentFrame>
  );
}
