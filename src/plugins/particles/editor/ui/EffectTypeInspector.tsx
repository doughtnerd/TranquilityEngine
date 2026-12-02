// Effect type assets in the Inspector (ADR 0671): a `*.effecttype.json` selected in the Assets panel shows its settings
// per particle quality (Low, Medium, High): max distance, max instances, spawn scale, off-screen time and the cull
// reaction. A level the file leaves out reads the next higher one present; "Own settings" copies those in to edit, and
// "Use higher level" removes a level again. Every edit writes the file through its asset document and can be undone
// (the asset document frame's Undo / Redo, ADR 0265).
import { PARTICLE_QUALITIES, type ParticleQuality } from "../../../../engine/core/graphics";
import { CULL_REACTIONS, effectTypeLevel, withEffectTypeLevel, type CullReaction, type EffectType, type EffectTypeLevel } from "../../../../engine/scene/effectType";
import { AssetDocumentFrame, editor, openAssetDocument } from "../../../../editor/sdk";
import { NumField } from "./particles/valueInputs";

const QUALITY_LABELS: Record<ParticleQuality, string> = { low: "Low", medium: "Medium", high: "High" };
const REACTION_LABELS: Record<CullReaction, string> = { pause: "Pause (resume where it was)", stop: "Stop (let particles finish)", kill: "Kill (clear at once)" };

/** The selected effect type asset (see the file comment). */
export function EffectTypeInspector(props: { path: string }) {
  editor.project.version; // rewritten on disk
  const project = editor.project.current;
  if (!project) return <p class="empty">Nothing selected</p>;
  const doc = openAssetDocument<EffectType>(project, props.path, "effecttype");
  const type = doc.value.value;
  const readOnly = doc.readOnly;
  const edit = (quality: ParticleQuality, patch: Partial<EffectTypeLevel> | null) => {
    if (!readOnly) doc.edit(withEffectTypeLevel(type, quality, patch));
  };
  return (
    <AssetDocumentFrame doc={doc} kind="Effect type" class="inspector-body asset-inspector effect-type-inspector">
      <p class="hint">Particle effects of this type (named in the Particle Graph's Blackboard, or a Particle System's Effect Type) are culled and scaled by the level of the quality tier's particle setting.</p>
      <div class="component asset-import-card">
        <h3>Significance</h3>
        <label class="import-row" title="How instances are ranked when there are more than Max instances: the least significant are culled first.">
          <span>Rank by</span>
          <select aria-label="Significance" disabled value={type.significance}>
            <option value="distance">Distance (closer first)</option>
          </select>
        </label>
      </div>
      {PARTICLE_QUALITIES.map((q) => (
        <LevelCard key={q} quality={q} own={type.levels[q]} readOnly={readOnly} edit={(patch) => edit(q, patch)} />
      ))}
    </AssetDocumentFrame>
  );
}

/** One quality level's settings, or a note that it reads the next higher one. */
function LevelCard(props: { quality: ParticleQuality; own: EffectTypeLevel | undefined; readOnly: boolean; edit(patch: Partial<EffectTypeLevel> | null): void }) {
  const { quality, own, readOnly } = props;
  const name = QUALITY_LABELS[quality];
  if (!own) {
    return (
      <div class="component asset-import-card" aria-label={`${name} level`}>
        <h3>{name}</h3>
        <p class="hint">Uses the next higher level's settings{quality === "high" ? " (there is none: no culling)" : ""}.</p>
        <button type="button" disabled={readOnly} onClick={() => props.edit({})}>
          Own settings
        </button>
      </div>
    );
  }
  return (
    <div class="component asset-import-card" aria-label={`${name} level`}>
      <h3>{name}</h3>
      <label class="import-row" title="Metres from the camera beyond which the effect is culled. 0: no limit.">
        <span>Max distance</span>
        <NumField label={`${name} max distance`} value={own.maxDistance} min={0} disabled={readOnly} onCommit={(v) => props.edit({ maxDistance: v })} />
      </label>
      <label class="import-row" title="Most effects of this type playing at once; the furthest are culled. 0: no limit.">
        <span>Max instances</span>
        <NumField label={`${name} max instances`} value={own.maxInstances} min={0} integer disabled={readOnly} onCommit={(v) => props.edit({ maxInstances: v })} />
      </label>
      <label class="import-row" title="Multiplies emission, on top of the tier's particle budget and the Particle System's Emission Scale.">
        <span>Spawn scale</span>
        <NumField label={`${name} spawn scale`} value={own.spawnScale} min={0} disabled={readOnly} onCommit={(v) => props.edit({ spawnScale: v })} />
      </label>
      <label class="import-row" title="Seconds outside every view before the effect is culled. 0: never. Effects without known bounds are never culled this way.">
        <span>Cull off-screen after</span>
        <NumField label={`${name} cull off-screen after`} value={own.cullOffscreenAfter} min={0} disabled={readOnly} onCommit={(v) => props.edit({ cullOffscreenAfter: v })} />
      </label>
      <label class="import-row" title="What culling does to the effect. A one-shot effect culled with Stop or Kill stays finished.">
        <span>Cull reaction</span>
        <select aria-label={`${name} cull reaction`} disabled={readOnly} value={own.cullReaction} onChange={(e) => props.edit({ cullReaction: (e.currentTarget as HTMLSelectElement).value as CullReaction })}>
          {CULL_REACTIONS.map((r) => (
            <option key={r} value={r}>
              {REACTION_LABELS[r]}
            </option>
          ))}
        </select>
      </label>
      {quality !== "high" && (
        <button type="button" disabled={readOnly} title="Remove this level: it then uses the next higher level's settings" onClick={() => props.edit(null)}>
          Use higher level
        </button>
      )}
    </div>
  );
}
