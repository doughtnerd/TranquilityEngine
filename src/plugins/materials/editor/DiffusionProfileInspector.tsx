import { Color } from "../../../engine/core/color";
import type { DiffusionProfileAsset } from "../../../engine/scene/diffusionProfile";
import { AssetDocumentFrame, ColorField, EmptyState, editor, openAssetDocument, takeNumber, takeValue } from "../../../editor/sdk";
import { DIFFUSION_ROWS, patchProfile, sameProfile, setThickness, type DiffusionRow } from "./diffusionProfileEditorLogic";

/**
 * A diffusion profile asset (`*.diffusion.json`, ADR 0785 §5.1), edited in place: one row per field of the profile. Each
 * change is one undo step through the asset document (one per colour drag) and writes the file, and every material that
 * names the profile draws with it straight away.
 */
export function DiffusionProfileInspector(props: { path: string }) {
  editor.project.version; // rewritten by this inspector, or on disk
  const { path } = props;
  const project = editor.project.current;
  if (!project) return <EmptyState compact title="Nothing selected" />;
  const doc = openAssetDocument<DiffusionProfileAsset>(project, path, "diffusion");
  const profile = doc.value.value;
  const readOnly = doc.readOnly;

  const apply = (next: DiffusionProfileAsset, drag = false) => {
    if (!sameProfile(next, doc.value.peek())) doc.edit(next, { label: "Edit diffusion profile", ...(drag ? { coalesce: true } : {}) });
    else if (!drag) void doc.flush();
  };
  const set = (patch: Partial<DiffusionProfileAsset>, drag = false) => apply(patchProfile(doc.value.peek(), patch), drag);

  const row = (r: DiffusionRow) => {
    let control;
    if (r.control === "color") {
      control = <ColorField label={r.label} showHex value={profile[r.key].toHex()} disabled={readOnly} onValue={(hex, drag) => set({ [r.key]: Color.from(hex) }, drag)} />;
    } else if (r.control === "number") {
      const value = profile[r.key];
      control = (
        <input
          type="number"
          step={r.step}
          min={r.min}
          aria-label={r.label}
          disabled={readOnly}
          value={value}
          onChange={(e) => {
            const v = takeNumber(e, value);
            if (Number.isFinite(v)) set({ [r.key]: v });
          }}
        />
      );
    } else if (r.control === "choice") {
      const value = profile[r.key];
      control = (
        <select aria-label={r.label} disabled={readOnly} value={value} onChange={(e) => set({ [r.key]: takeValue(e, value) })}>
          {r.options.map(([v, text]) => (
            <option key={v} value={v}>
              {text}
            </option>
          ))}
        </select>
      );
    } else {
      const range = profile.thicknessRange;
      const end = (which: 0 | 1, text: string) => (
        <input
          type="number"
          step={r.step}
          min={0}
          aria-label={`${r.label} ${text}`}
          disabled={readOnly}
          value={range[which]}
          onChange={(e) => {
            const v = takeNumber(e, range[which]);
            if (Number.isFinite(v)) apply(setThickness(doc.value.peek(), which, v));
          }}
        />
      );
      control = (
        <span class="material-pair">
          {end(0, "min")}
          {end(1, "max")}
        </span>
      );
    }
    return (
      <label class="import-row" key={r.key} title={r.hint}>
        <span>{r.label}</span>
        {control}
      </label>
    );
  };

  return (
    <AssetDocumentFrame doc={doc} kind="Diffusion Profile" class="inspector-body asset-inspector">
      <div class="component asset-import-card">
        <h3>Diffusion Profile</h3>
        {DIFFUSION_ROWS.map(row)}
      </div>
    </AssetDocumentFrame>
  );
}
