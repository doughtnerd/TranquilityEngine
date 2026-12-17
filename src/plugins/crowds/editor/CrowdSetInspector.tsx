// The crowd-set Inspector (ADR 0786 §4.1, T27): a `*.crowdset.json` selected in the Assets panel shows its archetypes,
// each with its model, weight and radius, its tint variants (one swatch per slot), its clips (name, the model's clip and
// in-place speed; the measured length once baked) and where its tiers start; and Bake crowd, which bakes every
// archetype's model (palettes, vertex animation, impostor) and writes the measured clip lengths and speeds back. Every
// edit goes through the asset document (undoable, ADR 0265).
import { useState } from "preact/hooks";
import { AssetDocumentFrame, AssetPicker, ColorField, editor, openAssetDocument } from "../../../editor/sdk";
import type { CrowdArchetype, CrowdSet } from "../runtime/types";
import { bakeCrowd } from "./bakeCrowd";
import { editorBakePorts } from "./bakePorts";
import * as edits from "./crowdSetEdits";
import "./crowds.css";

const TIER_LABELS = ["Skinned from", "Skinned far from", "Vertex-animated from", "Impostor from"] as const;

function Num(props: { label: string; value: number; disabled: boolean; step?: number; onCommit(v: number): void }) {
  return (
    <input
      type="number"
      aria-label={props.label}
      value={props.value}
      step={props.step ?? 0.1}
      disabled={props.disabled}
      onChange={(e) => {
        const v = Number((e.currentTarget as HTMLInputElement).value);
        if (Number.isFinite(v)) props.onCommit(v);
      }}
    />
  );
}

/** The selected crowd set (see the file comment). */
export function CrowdSetInspector(props: { path: string }) {
  editor.project.version; // rewritten on disk
  const project = editor.project.current;
  const [baking, setBaking] = useState<string | null>(null);
  if (!project) return <p class="empty">Nothing selected</p>;
  const doc = openAssetDocument<CrowdSet>(project, props.path, "crowdset");
  const set = doc.value.value;
  const readOnly = doc.readOnly;
  const edit = (next: CrowdSet, label: string) => {
    if (!readOnly && next !== set) doc.edit(next, { label });
  };
  const bake = async () => {
    setBaking("Starting…");
    try {
      const result = await bakeCrowd(doc.value.peek(), editorBakePorts(project, (done, total, model) => setBaking(`${done} of ${total} models (${model})`)));
      edit(result.set, "Bake crowd");
      for (const p of result.problems) editor.messages.info(`Bake crowd: ${p}`);
      editor.messages.info(`Baked the crowd: ${result.files.length} file${result.files.length === 1 ? "" : "s"} written.`);
    } catch (err) {
      editor.messages.failed("Couldn't bake the crowd", err);
    } finally {
      setBaking(null);
    }
  };
  return (
    <AssetDocumentFrame doc={doc} kind="Crowd set" class="inspector-body asset-inspector crowd-set-inspector">
      <p class="hint">The people a Crowd spawns along its lanes. Bake after changing a model or its clips: the far tiers draw from the bake.</p>
      {set.archetypes.length === 0 && <p class="hint">No archetypes yet.</p>}
      {set.archetypes.map((a, i) => (
        <ArchetypeCard key={i} index={i} arch={a} readOnly={readOnly} set={set} edit={edit} />
      ))}
      <div class="crowd-actions">
        <button type="button" disabled={readOnly} onClick={() => edit(edits.addArchetype(set), "Add archetype")}>
          Add archetype
        </button>
        <button type="button" class="primary" disabled={readOnly || baking !== null || set.archetypes.length === 0} onClick={() => void bake()} title="Bake each archetype's clips, vertex animation and impostor beside its model">
          {baking === null ? "Bake crowd" : "Baking…"}
        </button>
      </div>
      {baking !== null && (
        <p class="hint" role="status">
          {baking}
        </p>
      )}
    </AssetDocumentFrame>
  );
}

function ArchetypeCard(props: { index: number; arch: CrowdArchetype; set: CrowdSet; readOnly: boolean; edit(next: CrowdSet, label: string): void }) {
  const { index: a, arch, set, readOnly, edit } = props;
  const name = `Archetype ${a + 1}`;
  return (
    <div class="component asset-import-card crowd-archetype" aria-label={name}>
      <h3>
        {name}
        <button type="button" class="crowd-remove" aria-label={`Remove ${name}`} disabled={readOnly} onClick={() => edit(edits.removeArchetype(set, a), "Remove archetype")}>
          ×
        </button>
      </h3>
      <label class="import-row">
        <span>Model</span>
        <AssetPicker label={`${name} model`} value={arch.model} kinds={["model"]} disabled={readOnly} onCommit={(v) => edit(edits.patchArchetype(set, a, { model: v }), "Change model")} />
      </label>
      <label class="import-row" title="How often it appears, relative to the set's other archetypes">
        <span>Weight</span>
        <Num label={`${name} weight`} value={arch.weight} disabled={readOnly} onCommit={(v) => edit(edits.patchArchetype(set, a, { weight: v }), "Change weight")} />
      </label>
      <label class="import-row" title="The capsule radius avoidance and gameplay queries use, metres">
        <span>Radius</span>
        <Num label={`${name} radius`} value={arch.radius} step={0.05} disabled={readOnly} onCommit={(v) => edit(edits.patchArchetype(set, a, { radius: v }), "Change radius")} />
      </label>

      <h4>Variants</h4>
      {arch.variants.map((v, vi) => (
        <div class="crowd-variant" key={vi} aria-label={`${name} variant ${vi + 1}`}>
          {v.map((c, s) => (
            <ColorField key={s} label={`${name} variant ${vi + 1} slot ${s + 1}`} value={c} disabled={readOnly} onValue={(color: string, drag: boolean) => {
                if (!drag) edit(edits.setVariantColor(set, a, vi, s, color.slice(0, 7)), "Change tint");
              }} />
          ))}
          <button type="button" class="crowd-remove" aria-label={`Remove ${name} variant ${vi + 1}`} disabled={readOnly || arch.variants.length < 2} onClick={() => edit(edits.removeVariant(set, a, vi), "Remove variant")}>
            ×
          </button>
        </div>
      ))}
      <div class="crowd-actions">
        <button type="button" disabled={readOnly} onClick={() => edit(edits.addVariant(set, a), "Add variant")}>
          Add variant
        </button>
        <button type="button" disabled={readOnly} onClick={() => edit(edits.addSlot(set, a), "Add tint slot")} title="Another tint slot in every variant (the mesh's vertex colours pick the slot)">
          Add slot
        </button>
      </div>

      <h4>Clips</h4>
      {arch.clips.map((c, ci) => (
        <div class="crowd-clip" key={ci} aria-label={`${name} clip ${c.name}`}>
          <input type="text" aria-label={`${name} clip ${ci + 1} name`} value={c.name} disabled={readOnly} onChange={(e) => edit(edits.patchClip(set, a, ci, { name: (e.currentTarget as HTMLInputElement).value }), "Rename clip")} />
          <AssetPicker label={`${name} clip ${c.name}`} value={c.clip} kinds={["animclip"]} stored="path" disabled={readOnly} onCommit={(v) => edit(edits.patchClip(set, a, ci, { clip: v }), "Change clip")} />
          <Num label={`${name} clip ${c.name} speed`} value={c.speed} disabled={readOnly} onCommit={(v) => edit(edits.patchClip(set, a, ci, { speed: v }), "Change clip speed")} />
          <span class="crowd-baked" title="The clip's length, measured by Bake crowd">
            {c.duration !== undefined ? `${c.duration.toFixed(2)} s` : "not baked"}
          </span>
          <button type="button" class="crowd-remove" aria-label={`Remove ${name} clip ${c.name}`} disabled={readOnly || arch.clips.length < 2} onClick={() => edit(edits.removeClip(set, a, ci), "Remove clip")}>
            ×
          </button>
        </div>
      ))}
      <div class="crowd-actions">
        <button type="button" disabled={readOnly} onClick={() => edit(edits.addClip(set, a), "Add clip")}>
          Add clip
        </button>
      </div>

      <h4>Tiers</h4>
      {TIER_LABELS.map((label, t) => (
        <label class="import-row" key={t} title="Metres from the nearest camera or streaming source, at the High tier (the quality tier scales it)">
          <span>{label}</span>
          <Num label={`${name} ${label.toLowerCase()}`} value={arch.tierDistances[t]!} step={1} disabled={readOnly} onCommit={(v) => edit(edits.setTierDistance(set, a, t, v), "Change tier distance")} />
        </label>
      ))}
    </div>
  );
}
