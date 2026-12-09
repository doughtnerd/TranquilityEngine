// A context in a system (ADR 0060): a coloured header carrying the context's settings inline
// (Spawn's cycle; the system's capacity and space on Initialize, as in VFX Graph; Output's type,
// material or texture and blending), then its stack of blocks and a "+" to add one.
import { Fragment } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { ContextKind, OutputContext, OutputCutout, OutputLighting, OutputResolution, OutputSettings, OutputSort, ParticleGraphSystem, SimulationChoice } from "../../../../../engine/scene/particleGraph";
import { DEFAULT_CUTOUT_THRESHOLD, DEFAULT_CUTOUT_VERTICES, DEFAULT_FOG_DENSITY, DEFAULT_FOG_FALLOFF, OUTPUT_TYPES, outputDraws } from "../../../../../engine/scene/particleGraph";
import {
  contextOf,
  outputCount,
  removeOutput,
  setOutputCameraFade,
  setOutputCutout,
  setOutputCutoutThreshold,
  setOutputCutoutVertices,
  setOutputFogDensity,
  setOutputFogFalloff,
  setOutputMaxScreenSize,
  setOutputResolution,
  setOutputLighting,
  setOutputIntensity,
  setOutputSettings,
  setOutputSoftness,
  setOutputSort,
  setOutputType,
  setSeed,
  setSimulation,
  setSpawnSettings,
  setSystemBounds,
  setSystemSettings,
} from "../../particleGraph/graphEdit";
import { NumField } from "../particles/valueInputs";
import { BlockView, Port } from "./BlockView";
import { useGraphEditor } from "./editorContext";
import { CONTEXT_TITLES, OUTPUT_LABELS } from "./layout";
import { BoolValue, ChoiceValue, VectorValue } from "./valueFields";
import { AssetPicker, NO_DRAG, NO_WHEEL } from "../../../../../editor/sdk";

const PICKER = `pg-select ${NO_DRAG} ${NO_WHEEL}`;

const SORTS: OutputSort[] = ["auto", "on", "off"];
const SORT_LABELS: Record<string, string> = { auto: "Auto", on: "On", off: "Off" };
const BLENDINGS: OutputSettings["blending"][] = ["additive", "alpha", "premultiplied"];
const CUTOUTS: OutputCutout[] = ["auto", "off"];
const CUTOUT_LABELS: Record<string, string> = { auto: "Auto", off: "Off" };
const RESOLUTIONS: OutputResolution[] = ["full", "half"];
const RESOLUTION_LABELS: Record<string, string> = { full: "Full", half: "Half" };
const LIGHTINGS: OutputLighting[] = ["unlit", "lit"];
const LIGHTING_LABELS: Record<string, string> = { unlit: "Unlit", lit: "Lit" };
const BOUNDS_LABELS: Record<string, string> = { auto: "Auto", fixed: "Fixed" };
/** What a newly fixed box, and a newly switched-on camera fade, start at. */
const NEW_BOUNDS = { center: [0, 0, 0] as [number, number, number], size: [10, 10, 10] as [number, number, number] };
const NEW_FADE: [number, number] = [0.5, 2];

function Setting(props: { label: string; title?: string; children: preact.ComponentChildren }) {
  return (
    <label class="pg-setting" title={props.title}>
      <span>{props.label}</span>
      {props.children}
    </label>
  );
}

function SpawnSettings(props: { system: ParticleGraphSystem }) {
  const { graph, readOnly, commit, eventTargets } = useGraphEditor();
  const s = props.system.spawn.settings;
  const id = props.system.id;
  const set = (patch: Partial<typeof s>) => commit(setSpawnSettings(graph, id, patch));
  return (
    <>
      <div class="pg-events">
        <span class="pg-event-in">
          <Port owner={id} port="start" side="input" type="event" label="Start" filled={eventTargets.has(`${id}.start`)} title="Start: an event wired here starts this system (a Trigger Event spawns it from each particle)" />
          Start
        </span>
        <span class="pg-event-in">
          <Port owner={id} port="stop" side="input" type="event" label="Stop" filled={eventTargets.has(`${id}.stop`)} title="Stop: an event wired here stops this system spawning" />
          Stop
        </span>
      </div>
      <div class="pg-settings">
        <Setting label="Duration" title="Seconds per spawn cycle">
          <NumField label="Duration" value={s.duration} min={0} disabled={readOnly} onCommit={(n) => set({ duration: n })} />
        </Setting>
        <Setting label="Looping">
          <BoolValue label="Looping" value={s.looping} readOnly={readOnly} onChange={(v) => set({ looping: v })} />
        </Setting>
        <Setting label="Start delay" title="Seconds before spawning starts">
          <NumField label="Start delay" value={s.startDelay} min={0} disabled={readOnly} onCommit={(n) => set({ startDelay: n })} />
        </Setting>
        <Setting label="Prewarm" title="Start as if a full cycle had already run">
          <BoolValue label="Prewarm" value={s.prewarm} readOnly={readOnly} onChange={(v) => set({ prewarm: v })} />
        </Setting>
      </div>
    </>
  );
}

const SIMULATIONS: SimulationChoice[] = ["auto", "cpu", "gpu"];
const SIMULATION_LABELS: Record<string, string> = { auto: "Auto", cpu: "CPU", gpu: "GPU" };

/** An integer seed; empty means the component's seed. */
function SeedField(props: { value: number | null | undefined; disabled: boolean; onCommit: (seed: number | null) => void }) {
  const shown = props.value === null || props.value === undefined ? "" : String(props.value);
  const [draft, setDraft] = useState(shown);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(shown);
  }, [shown]);
  return (
    <input
      type="text"
      inputMode="numeric"
      class="num-input pe-num"
      aria-label="Seed"
      placeholder="Component's"
      disabled={props.disabled}
      value={draft}
      onFocus={() => (focused.current = true)}
      onInput={(e) => {
        const text = (e.currentTarget as HTMLInputElement).value;
        setDraft(text);
        if (text.trim() === "") props.onCommit(null);
        else if (/^-?\d+$/.test(text.trim())) props.onCommit(Number(text.trim()));
      }}
      onBlur={() => {
        focused.current = false;
        setDraft(shown);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" || e.key === "Escape") (e.currentTarget as HTMLInputElement).blur();
      }}
    />
  );
}

function InitializeSettings(props: { system: ParticleGraphSystem }) {
  const { graph, readOnly, commit } = useGraphEditor();
  const s = props.system.settings;
  return (
    <div class="pg-settings">
      <Setting label="Capacity" title="The most particles alive at once">
        <NumField label="Capacity" value={s.capacity} min={1} integer disabled={readOnly} onCommit={(n) => commit(setSystemSettings(graph, props.system.id, { capacity: n }))} />
      </Setting>
      <Setting label="Space" title="World: particles stay where they were born as the node moves. Local: they move with it.">
        <ChoiceValue label="Space" value={s.space} choices={["world", "local"]} readOnly={readOnly} onChange={(v) => commit(setSystemSettings(graph, props.system.id, { space: v as "world" | "local" }))} />
      </Setting>
      <Setting label="Simulation" title="Auto runs on the GPU when the system needs it (per-particle operators, Set Attribute, several outputs, GPU events, depth collision) or has 4096+ particles, else on the CPU (the JavaScript executor). CPU and GPU force one.">
        <ChoiceValue label="Simulation" value={s.simulation ?? "auto"} choices={SIMULATIONS} labels={SIMULATION_LABELS} readOnly={readOnly} onChange={(v) => commit(setSimulation(graph, props.system.id, v === "auto" ? undefined : (v as SimulationChoice)))} />
      </Setting>
      <Setting label="Seed" title="This system's random seed (an integer). Empty uses the component's seed.">
        <SeedField value={s.seed} disabled={readOnly} onCommit={(n) => commit(setSeed(graph, props.system.id, n))} />
      </Setting>
      <Setting label="Bounds" title="The box the camera culls the system by. Auto: the live particles' box on the CPU; GPU systems aren't culled. Fixed: this box, in the system's space.">
        <ChoiceValue label="Bounds" value={s.bounds ? "fixed" : "auto"} choices={["auto", "fixed"]} labels={BOUNDS_LABELS} readOnly={readOnly} onChange={(v) => commit(setSystemBounds(graph, props.system.id, v === "fixed" ? (s.bounds ?? NEW_BOUNDS) : null))} />
      </Setting>
      {s.bounds && (
        <>
          <Setting label="Bounds centre" title="The box's centre, in the system's space (metres)">
            <VectorValue label="Bounds centre" size={3} value={s.bounds.center} unit="m" readOnly={readOnly} onChange={(v) => commit(setSystemBounds(graph, props.system.id, { center: [v[0], v[1], v[2]], size: s.bounds!.size }))} />
          </Setting>
          <Setting label="Bounds size" title="The box's full size on each axis (metres)">
            <VectorValue label="Bounds size" size={3} value={s.bounds.size} min={0} unit="m" readOnly={readOnly} onChange={(v) => commit(setSystemBounds(graph, props.system.id, { center: s.bounds!.center, size: [v[0], v[1], v[2]] }))} />
          </Setting>
        </>
      )}
    </div>
  );
}

function OutputSettingsView(props: { system: ParticleGraphSystem; output: number }) {
  const { graph, readOnly, commit } = useGraphEditor();
  const out = contextOf(props.system, "output", props.output) as OutputContext;
  const s = out.settings;
  const id = props.system.id;
  const o = props.output;
  const set = (patch: Partial<OutputSettings>) => commit(setOutputSettings(graph, id, patch, o));
  const typeSetting = (
    <Setting label="Type">
      <ChoiceValue label="Output type" value={out.type} choices={OUTPUT_TYPES} labels={OUTPUT_LABELS} readOnly={readOnly} onChange={(v) => commit(setOutputType(graph, id, v as typeof out.type, o))} />
    </Setting>
  );
  if (!outputDraws(out.type)) {
    // Volumetric Fog (ADR 0675): no draw, so none of the drawing settings apply.
    return (
      <div class="pg-settings">
        {typeSetting}
        <Setting label="Density" title="Fog density (extinction per metre) at a particle's centre, times its colour's alpha">
          <NumField label="Density" value={s.density ?? DEFAULT_FOG_DENSITY} min={0} disabled={readOnly} onCommit={(n) => commit(setOutputFogDensity(graph, id, n, o))} />
        </Setting>
        <Setting label="Falloff" title="How the density thins toward the sphere's edge: (1 − (r/R)²) to this power; 0 is even throughout">
          <NumField label="Falloff" value={s.falloff ?? DEFAULT_FOG_FALLOFF} min={0} disabled={readOnly} onCommit={(n) => commit(setOutputFogFalloff(graph, id, n, o))} />
        </Setting>
        <p class="pg-hint">Each particle adds a sphere of fog (its size is the diameter, its colour tints the fog) to the scene's volumetric fog: a Fog with Volumetric on, on a quality tier that has it. It draws nothing itself, so this preview doesn't show it.</p>
      </div>
    );
  }
  return (
    <div class="pg-settings">
      {typeSetting}
      <Setting label="Material" title="A material asset; with none, an unlit material using the texture and blending">
        <AssetPicker class={PICKER} label="Material" value={s.material} kinds={["material"]} none="(none)" disabled={readOnly} onCommit={(v) => set({ material: v })} />
      </Setting>
      {!s.material && (
        <>
          <Setting label="Texture">
            <AssetPicker class={PICKER} label="Texture" value={s.texture} kinds={["texture"]} none="Soft dot" disabled={readOnly} onCommit={(v) => set({ texture: v })} />
          </Setting>
          <Setting label="Blending">
            <ChoiceValue label="Blending" value={s.blending} choices={BLENDINGS} readOnly={readOnly} onChange={(v) => set({ blending: v as OutputSettings["blending"] })} />
          </Setting>
        </>
      )}
      <Setting label="Softness" title="Soft particles fade near surfaces (metres, 0 = off).">
        <NumField label="Softness" value={s.softness ?? 0} min={0} disabled={readOnly} onCommit={(n) => commit(setOutputSoftness(graph, id, n, o))} />
      </Setting>
      <Setting label="Sort" title="Draw back to front by distance from the camera. Auto sorts alpha-blended outputs and leaves additive and premultiplied ones unsorted.">
        <ChoiceValue label="Sort" value={s.sort ?? "auto"} choices={SORTS} labels={SORT_LABELS} readOnly={readOnly} onChange={(v) => commit(setOutputSort(graph, id, v as OutputSort, o))} />
      </Setting>
      {!s.material && out.type !== "mesh" && out.type !== "trail" && (
        <>
          <Setting label="Cutout" title="Draw each particle as a polygon fitted to its texture's visible area, so the transparent corners cost nothing. Off draws the full quad.">
            <ChoiceValue label="Cutout" value={s.cutout ?? "auto"} choices={CUTOUTS} labels={CUTOUT_LABELS} readOnly={readOnly} onChange={(v) => commit(setOutputCutout(graph, id, v as OutputCutout, o))} />
          </Setting>
          {(s.cutout ?? "auto") === "auto" && (
            <>
              <Setting label="Cutout vertices" title="The polygon's most corners: 8 fits tighter, 4 draws fewer vertices">
                <ChoiceValue label="Cutout vertices" value={String(s.cutoutVertices ?? DEFAULT_CUTOUT_VERTICES)} choices={["4", "8"]} readOnly={readOnly} onChange={(v) => commit(setOutputCutoutVertices(graph, id, v === "4" ? 4 : 8, o))} />
              </Setting>
              <Setting label="Cutout threshold" title="The alpha (0–1) a texel must exceed to be inside the polygon">
                <NumField label="Cutout threshold" value={s.cutoutThreshold ?? DEFAULT_CUTOUT_THRESHOLD} min={0} max={1} disabled={readOnly} onCommit={(n) => commit(setOutputCutoutThreshold(graph, id, n, o))} />
              </Setting>
            </>
          )}
        </>
      )}
      <Setting label="Camera fade" title="Fade particles out as they near the camera, so a camera inside the effect isn't covered">
        <BoolValue label="Camera fade" value={!!s.cameraFade} readOnly={readOnly} onChange={(v) => commit(setOutputCameraFade(graph, id, v ? (s.cameraFade ?? NEW_FADE) : null, o))} />
      </Setting>
      {s.cameraFade && (
        <>
          <Setting label="Fade near" title="Metres from the camera where particles are fully faded out">
            <NumField label="Fade near" value={s.cameraFade[0]} min={0} disabled={readOnly} onCommit={(n) => commit(setOutputCameraFade(graph, id, [n, Math.max(s.cameraFade![1], n + 0.01)], o))} />
          </Setting>
          <Setting label="Fade far" title="Metres from the camera from where particles are fully shown">
            <NumField label="Fade far" value={s.cameraFade[1]} min={0} disabled={readOnly} onCommit={(n) => commit(setOutputCameraFade(graph, id, [Math.min(s.cameraFade![0], Math.max(0, n - 0.01)), n], o))} />
          </Setting>
        </>
      )}
      <Setting label="Max screen size" title="The most of the screen's height one particle may cover (0–1, 0 = no limit): limits the cost of huge particles near the camera.">
        <NumField label="Max screen size" value={s.maxScreenSize ?? 0} min={0} disabled={readOnly} onCommit={(n) => commit(setOutputMaxScreenSize(graph, id, n, o))} />
      </Setting>
      {!s.material && (out.type === "quad" || out.type === "stretched") && (
        <Setting label="Resolution" title="Half draws these particles at half the screen's resolution (a quarter of the pixels), for large soft smoke and fog; they show over other transparent objects. Quality tiers without half-res particles draw them full.">
          <ChoiceValue label="Resolution" value={s.resolution ?? "full"} choices={RESOLUTIONS} labels={RESOLUTION_LABELS} readOnly={readOnly} onChange={(v) => commit(setOutputResolution(graph, id, v as OutputResolution, o))} />
        </Setting>
      )}
      {!s.material && out.type !== "volumetricFog" && (
        <>
          <Setting label="Lighting" title="Lit multiplies the colour by the light reaching the particles (the sky and the sun), for smoke, spray and mist; unlit draws the colour as given, for flames and sparks.">
            <ChoiceValue label="Lighting" value={s.lighting ?? "unlit"} choices={LIGHTINGS} labels={LIGHTING_LABELS} readOnly={readOnly} onChange={(v) => commit(setOutputLighting(graph, id, v as OutputLighting, o))} />
          </Setting>
          <Setting label="Intensity" title="Multiplies the colour: an unlit flame's brightness (in nits in a scene lit in lux).">
            <NumField label="Intensity" value={s.intensity ?? 1} min={0} disabled={readOnly} onCommit={(n) => commit(setOutputIntensity(graph, id, n, o))} />
          </Setting>
        </>
      )}
      <Setting label="Render order" title="Higher draws later">
        <NumField label="Render order" value={s.renderOrder} integer disabled={readOnly} onCommit={(n) => set({ renderOrder: n })} />
      </Setting>
      {out.type === "mesh" && (
        <Setting label="Mesh">
          <AssetPicker class={PICKER} label="Mesh" value={s.mesh} kinds={["mesh"]} none="(none)" disabled={readOnly} onCommit={(v) => set({ mesh: v })} />
        </Setting>
      )}
      {out.type === "stretched" && (
        <>
          <Setting label="Speed scale" title="Stretch by speed">
            <NumField label="Speed scale" value={s.speedScale} disabled={readOnly} onCommit={(n) => set({ speedScale: n })} />
          </Setting>
          <Setting label="Length scale" title="Stretch by size">
            <NumField label="Length scale" value={s.lengthScale} disabled={readOnly} onCommit={(n) => set({ lengthScale: n })} />
          </Setting>
        </>
      )}
      {out.type === "trail" && (
        <Setting label="Trail length" title="Length in points">
          <NumField label="Trail length" value={s.trailLength} min={2} integer disabled={readOnly} onCommit={(n) => set({ trailLength: n })} />
        </Setting>
      )}
    </div>
  );
}

const DropLine = () => <div class="pg-drop-line" aria-hidden="true" />;

/** A context of a system. `output` picks the Output context (0 = the main one, 1 and up = extra outputs). */
export function ContextView(props: { system: ParticleGraphSystem; kind: ContextKind; output?: number }) {
  const api = useGraphEditor();
  const { system, kind } = props;
  const output = kind === "output" ? (props.output ?? 0) : 0;
  const extra = kind === "output" && output > 0;
  const blocks = contextOf(system, kind, output)!.blocks;
  const base = CONTEXT_TITLES[kind];
  const title = kind === "output" && outputCount(system) > 1 ? `${base} ${output + 1}` : base;
  const drop = api.blockDrop && api.blockDrop.system === system.id && api.blockDrop.kind === kind && api.blockDrop.output === output ? api.blockDrop.index : -1;
  return (
    <section class={`pg-context k-${kind}`} data-context={kind === "output" ? `${system.id}:output:${output}` : `${system.id}:${kind}`} aria-label={title}>
      <header class="pg-context-head">
        <div class="pg-context-title" title={kind === "update" ? "Blocks apply in order, top first." : undefined}>
          {title}
          {kind === "output" && <span class="pg-context-sub"> {OUTPUT_LABELS[(contextOf(system, "output", output) as OutputContext).type]}</span>}
          {extra && (
            <button type="button" class={`pg-x pg-output-x ${NO_DRAG}`} aria-label={`Remove ${title}`} title="Remove this output" disabled={api.readOnly} onClick={() => api.commit(removeOutput(api.graph, system.id, output))}>
              ×
            </button>
          )}
        </div>
        {kind === "spawn" && <SpawnSettings system={system} />}
        {kind === "initialize" && <InitializeSettings system={system} />}
        {kind === "output" && <OutputSettingsView system={system} output={output} />}
      </header>
      <div class={`pg-blocks ${NO_DRAG}`}>
        {blocks.map((b, i) => (
          <Fragment key={b.id}>
            {drop === i && <DropLine />}
            <BlockView system={system} kind={kind} block={b} />
          </Fragment>
        ))}
        {drop === blocks.length && <DropLine />}
        {blocks.length === 0 && drop < 0 && <p class="pg-blocks-empty">No blocks</p>}
        <button
          type="button"
          class="pg-add-block"
          aria-label={`Add block to ${title}`}
          title={`Add a block to ${title} (or press Space over it)`}
          disabled={api.readOnly}
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            api.openBlockSearch(system.id, kind, output, { x: r.left, y: r.bottom });
          }}
        >
          +
        </button>
      </div>
    </section>
  );
}
