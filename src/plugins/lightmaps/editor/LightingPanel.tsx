// The Lighting panel (ADR 0690 §5, §8): the open scene's Lightmapping settings, Bake with its progress and Cancel, Clear,
// whether the bake still matches the scene ("Lighting is out of date"), a preview of each light atlas and how many
// renderers are lightmapped. The work is `bake.ts`'s; the settings are the scene file's `settings.lightmapping`,
// written through the edit gate as undo steps.
import { useEffect, useRef, useState } from "preact/hooks";
import { decodePng } from "../../../engine/core/png";
import { lightmapSettingsJson, LIGHTMAP_SETTING_LIMITS, sceneLightmapSettings, type LightmapSettings } from "../../../engine/render/lightmaps/settings";
import { lightmapsFolderOf } from "../../../engine/scene/scenePath";
import { assetRefPath, editor, EmptyState, Panel, type EditorProject, type OpenScene } from "../../../editor/sdk";
import { atlasPreviewPixels, bakeLightmaps, clearLightmaps, lightmapStatus, type LightmapBakeProgress, type LightmapStatus } from "./bake";
import { sceneInputs } from "./sceneInputs";
import "./lightingPanel.css";

const LIGHT_PROBE_VOLUME = "engine.LightProbeVolume";
const ATLAS_SIZES = [256, 512, 1024, 2048, 4096, 8192] as const;

/** "1.2 M rays/s", "850 k rays/s". */
function rate(rays: number, ms: number): string {
  if (ms <= 0 || rays <= 0) return "";
  const r = (rays / ms) * 1000;
  return r >= 1e6 ? `${(r / 1e6).toFixed(1)} M rays/s` : `${Math.round(r / 1e3)} k rays/s`;
}

/** "12 s", "2 min 5 s". */
function elapsed(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** The progress line: which model's lightmap UVs, or which atlas or volume, its tiles, the rate and the time so far. */
function progressText(p: LightmapBakeProgress): string {
  if (p.stage === "uvs") return [`Lightmap UVs: model ${p.item + 1} of ${p.items}`, elapsed(p.elapsedMs)].filter(Boolean).join(" · ");
  const what = p.stage === "atlas" ? `Atlas ${p.item + 1} of ${p.items}` : `Probe volume ${p.item + 1} of ${p.items}`;
  return [`${what}: ${p.done} / ${p.total} tiles`, rate(p.rays, p.elapsedMs), elapsed(p.elapsedMs)].filter(Boolean).join(" · ");
}

/** A light atlas drawn tone-mapped into a canvas, from its RGBD PNG. */
function AtlasPreview(props: { url: string; label: string; width: number; height: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const bytes = new Uint8Array(await (await fetch(props.url)).arrayBuffer());
        const png = await decodePng(bytes);
        const c = canvas.current;
        if (!live || !c || png.channels !== 4 || png.depth !== 8) return;
        c.width = png.width;
        c.height = png.height;
        c.getContext("2d")?.putImageData(new ImageData(atlasPreviewPixels(png), png.width, png.height), 0, 0);
      } catch (err) {
        if (live) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      live = false;
    };
  }, [props.url]);
  return (
    <figure class="lighting-atlas">
      {error ? <span class="lighting-atlas-error" role="alert">{error}</span> : <canvas ref={canvas} aria-label={props.label} />}
      <figcaption>
        {props.label} · {props.width} × {props.height}
      </figcaption>
    </figure>
  );
}

/** The settings form: each change is one undo step on the scene. */
function SettingsForm(props: { scene: OpenScene; settings: LightmapSettings; disabled: boolean }) {
  const { scene, settings, disabled } = props;
  const set = (patch: Partial<LightmapSettings>) => {
    const why = editor.scene.writeSetting("lightmapping", lightmapSettingsJson({ ...settings, ...patch }), "Change Lightmapping", scene);
    if (why) editor.messages.info(`Can't change the lightmapping settings: ${why}.`);
  };
  const number = (key: keyof typeof LIGHTMAP_SETTING_LIMITS, label: string, step: number, hint: string) => (
    <label class="lighting-row" title={hint}>
      <span>{label}</span>
      <input
        type="number"
        min={LIGHTMAP_SETTING_LIMITS[key][0]}
        max={LIGHTMAP_SETTING_LIMITS[key][1]}
        step={step}
        value={settings[key]}
        disabled={disabled}
        onChange={(e) => {
          const v = Number((e.currentTarget as HTMLInputElement).value);
          if (Number.isFinite(v)) set({ [key]: v });
        }}
      />
    </label>
  );
  const flag = (key: "directional" | "denoise", label: string, hint: string) => (
    <label class="lighting-row" title={hint}>
      <span>{label}</span>
      <input type="checkbox" checked={settings[key]} disabled={disabled} onChange={(e) => set({ [key]: (e.currentTarget as HTMLInputElement).checked })} />
    </label>
  );
  return (
    <fieldset class="lighting-settings" aria-label="Lightmapping settings">
      <legend>Lightmapping</legend>
      {number("texelsPerUnit", "Texels per unit", 1, "Lightmap texels per metre of surface, times each renderer's Lightmap Scale")}
      <label class="lighting-row" title="The largest atlas side, in texels">
        <span>Max atlas size</span>
        <select value={String(settings.maxAtlasSize)} disabled={disabled} onChange={(e) => set({ maxAtlasSize: Number((e.currentTarget as HTMLSelectElement).value) })}>
          {ATLAS_SIZES.map((s) => (
            <option key={s} value={String(s)}>
              {s}
            </option>
          ))}
        </select>
      </label>
      {number("samples", "Samples", 1, "Paths traced per texel: more is smoother and slower")}
      {number("bounces", "Bounces", 1, "How many times light reflects (0: direct light, emission and the sky only)")}
      {flag("directional", "Directional", "Also bake each texel's dominant light direction, so normal maps shade baked light")}
      {flag("denoise", "Denoise", "Smooth the noise of the traced light, keeping edges")}
      <label class="lighting-row" title="How the game samples the lightmaps">
        <span>Filtering</span>
        <select value={settings.filtering} disabled={disabled} onChange={(e) => set({ filtering: (e.currentTarget as HTMLSelectElement).value as LightmapSettings["filtering"] })}>
          <option value="bilinear">Bilinear</option>
          <option value="point">Point</option>
        </select>
      </label>
    </fieldset>
  );
}

/** The status line for the scene's bake. */
function statusLine(status: LightmapStatus, staticRenderers: number): { text: string; tone: "muted" | "warning" | "danger" } {
  switch (status.state) {
    case "none":
      return { text: staticRenderers ? `Not baked yet: ${staticRenderers} renderer${staticRenderers === 1 ? "" : "s"} with Contribute GI.` : "Nothing to bake: turn on Contribute GI for the static Mesh Renderers.", tone: "muted" };
    case "unreadable":
      return { text: `The bake can't be read: ${status.problems[0] ?? "unknown problem"}. Bake again.`, tone: "danger" };
    default: {
      const n = Object.keys(status.file.renderers).length;
      const what = `${n} lightmapped renderer${n === 1 ? "" : "s"} in ${status.file.atlases.length} atlas${status.file.atlases.length === 1 ? "" : "es"}`;
      return status.state === "outOfDate" ? { text: `Lighting is out of date (${what}): bake again.`, tone: "warning" } : { text: `Lighting is up to date: ${what}.`, tone: "muted" };
    }
  }
}

function LightingBody(props: { project: EditorProject; scene: OpenScene }) {
  const { project, scene } = props;
  void editor.project.version; // follows scene edits and file writes
  const [progress, setProgress] = useState<LightmapBakeProgress | null>(null);
  const [baking, setBaking] = useState<AbortController | null>(null);
  const [problems, setProblems] = useState<readonly string[]>([]);
  const settings = sceneLightmapSettings(scene.doc.settings);
  const sceneNode = scene.sync.sceneNode;
  if (!sceneNode) return <EmptyState compact title="The scene is loading" />;
  const inputs = sceneInputs(scene.sync.world, sceneNode, settings, (mesh) => String(project.sizeOf(assetRefPath(mesh)) ?? ""));
  const status = lightmapStatus(project.assets, scene.path, inputs.inputHash);
  const line = statusLine(status, inputs.renderers.length);
  const readOnly = project.canSave ? null : "Read-only: open a project folder to bake lighting.";
  const blocked = readOnly ?? editor.scene.whyNotEdit(scene);
  const folder = lightmapsFolderOf(scene.path);

  const bake = async () => {
    const controller = new AbortController();
    setBaking(controller);
    setProblems([]);
    setProgress(null);
    try {
      const result = await bakeLightmaps({
        world: scene.sync.world,
        sceneNode,
        scenePath: scene.path,
        settings,
        project,
        signal: controller.signal,
        onProgress: setProgress,
        meshVersion: (mesh) => String(project.sizeOf(assetRefPath(mesh)) ?? ""),
        useProbeBake: (volume, ref) => {
          const path = scene.sync.pathOf(volume.node);
          return path ? editor.scene.writeField({ scene, path, type: LIGHT_PROBE_VOLUME }, "bakedData", ref) : "the volume isn't in the scene file";
        },
      });
      setProblems(result.problems);
      editor.messages.info(`Baked the lighting: ${result.lightmapped} renderer${result.lightmapped === 1 ? "" : "s"}, ${result.file.atlases.length} atlas${result.file.atlases.length === 1 ? "" : "es"} in ${elapsed(result.elapsedMs)}${result.problems.length ? `, ${result.problems.length} note${result.problems.length === 1 ? "" : "s"}` : ""}.`);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") editor.messages.info("Bake cancelled: the lighting files weren't changed.");
      else editor.messages.failed("Couldn't bake the lighting", err);
    } finally {
      setBaking(null);
      setProgress(null);
      editor.project.changed();
    }
  };
  const clear = async () => {
    try {
      if (await clearLightmaps(project, scene.path)) editor.messages.info(`Cleared the baked lighting (${folder}).`);
    } catch (err) {
      editor.messages.failed("Couldn't clear the baked lighting", err);
    } finally {
      editor.project.changed();
    }
  };
  const atlases = status.state === "current" || status.state === "outOfDate" ? status.file.atlases : [];
  return (
    <div class="lighting-panel">
      <SettingsForm scene={scene} settings={settings} disabled={baking !== null || blocked !== null} />
      <div class="lighting-actions">
        {baking ? (
          <button onClick={() => baking.abort()}>Cancel</button>
        ) : (
          <button class="primary" disabled={blocked !== null} title={blocked ?? "Trace the static renderers' light into lightmaps and save them beside the scene"} onClick={() => void bake()}>
            Bake
          </button>
        )}
        <button disabled={baking !== null || blocked !== null || status.state === "none"} title={`Delete ${folder}`} onClick={() => void clear()}>
          Clear
        </button>
      </div>
      <p class={`lighting-status ${baking ? "muted" : line.tone}`} aria-live="polite">
        {baking ? (progress ? progressText(progress) : "Preparing the bake…") : (blocked ?? line.text)}
      </p>
      {problems.length > 0 && (
        <ul class="lighting-problems" aria-label="Bake notes">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {atlases.length > 0 && (
        <div class="lighting-atlases" aria-label="Light atlases">
          {atlases.map((a, i) => {
            const url = a.light ? project.assets.get(`${folder}/${a.light}`) : null;
            return typeof url === "string" ? <AtlasPreview key={`${i}:${url}`} url={url} label={`Atlas ${i + 1}`} width={a.width} height={a.height} /> : null;
          })}
        </div>
      )}
    </div>
  );
}

export function LightingPanel() {
  const project = editor.project.current;
  const scene = editor.scene.open;
  return (
    <Panel>
      {!project ? <EmptyState compact title="No project open" /> : !scene ? <EmptyState compact title="No scene open" body="Open a scene to bake its lighting." /> : <LightingBody project={project} scene={scene} />}
    </Panel>
  );
}
