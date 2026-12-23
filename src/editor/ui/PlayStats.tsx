// The play bar's own tools (Gizmos toggle with its kinds menu, Stats toggle) and the Stats overlay
// in the game view's corner. Mounted into the game view's play bar and overlay layer for each play
// session (`mountPlayTools`, handed to the session by main.tsx), with the Input debugger's input overlay (`InputOverlay.tsx`) beside Stats.
import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { setEngineTiming } from "../../engine/editor";
import { PLAY_GIZMO_KINDS, cleanPlayGizmos, playGizmos, updatePlayGizmos } from "../playGizmos";
import type { PlaySession } from "../playMode";
import { formatBytes } from "../../engine/core/byteSize";
import { Graphics } from "../../engine/render/Graphics";
import type { FrameStats } from "../../engine/render/frameStats";
import { passList, type PassList } from "../passStats";
import { StatsCollector, clusterStatsRow, fieldStatsRow, lightRaysRow, sampledLightsRow, shadowPagesRow, takeSnapshot, type SlowStep, type StatsSnapshot, type WorldStats } from "../playStats";
import { GcWatch } from "../gcWatch";
import { persisted } from "../preferences";
import { InputOverlay } from "./InputOverlay";
import { usePopover } from "../widgets/popover";
import "./playstats.css";

/** Whether the Stats overlay shows while playing, remembered per user. */
const playStatsShown = persisted("myco.editor.playStats", false);

/** How often the Stats overlay refreshes (about 4 Hz). */
const REFRESH_MS = 250;

/** Render the play bar's tools and the Stats overlay into `session`'s game view. Returns a function that removes them. */
export function mountPlayTools(session: PlaySession): () => void {
  const view = session.view;
  if (!view) return () => {};
  render(<PlayBarTools />, view.tools);
  render(
    <>
      <PlayStatsOverlay session={session} />
      <InputOverlay />
    </>,
    view.hud,
  );
  return () => {
    render(null, view.tools);
    render(null, view.hud);
  };
}

function PlayBarTools() {
  const s = cleanPlayGizmos(playGizmos.value);
  const stats = playStatsShown.value;
  return (
    <div class="play-tools-group" role="group" aria-label="Play view">
      <span class="gizmos-split">
        <button
          class="gizmos-toggle"
          aria-pressed={s.enabled}
          title={s.enabled ? "Hide every gizmo and debug drawing in the play view" : "Show gizmos and debug drawing in the play view"}
          onClick={() => updatePlayGizmos({ enabled: !s.enabled })}
        >
          Gizmos
        </button>
        <GizmoMenu />
      </span>
      <button class="stats-toggle" aria-pressed={stats} title="Show frame rate, timings and render counters over the play view" onClick={() => (playStatsShown.value = !stats)}>
        Stats
      </button>
    </div>
  );
}

/** The ▾ beside Gizmos: a checkbox per kind, applying while Gizmos is on. Opens above the bar. */
function GizmoMenu() {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // Above the bar, right-aligned with its button, in the window the game view is in (ADR 0174).
  usePopover(panel, open, { anchor: button.current, side: "above", align: "end", margin: 8, inside: [button], onDismiss: () => setOpen(false) });
  const s = cleanPlayGizmos(playGizmos.value);
  return (
    <>
      <button ref={button} class="gizmos-menu-button" aria-label="Gizmo kinds" aria-expanded={open} aria-haspopup="dialog" title="Choose which gizmos show while Gizmos is on" onClick={() => setOpen(!open)}>
        ▾
      </button>
      {open && (
        <div ref={panel} class="scene-popover gizmos-menu" role="dialog" aria-label="Gizmo kinds">
          {PLAY_GIZMO_KINDS.map((k) => (
            <label key={k.key} class={`gizmos-kind${s.enabled ? "" : " off"}`} title={k.title}>
              <input type="checkbox" checked={s[k.key]} onChange={(e) => updatePlayGizmos({ [k.key]: (e.currentTarget as HTMLInputElement).checked })} />
              {k.label}
            </label>
          ))}
          {!s.enabled && <p class="gizmos-note">Gizmos is off: nothing shows.</p>}
        </div>
      )}
    </>
  );
}

function PlayStatsOverlay(props: { session: PlaySession }) {
  const shown = playStatsShown.value;
  const [snapshot, setSnapshot] = useState<StatsSnapshot | null>(null);
  // ADR 0780 §3.3: the game renderer's last frame, copied at each refresh (the engine's object changes in place).
  const [frame, setFrame] = useState<FrameStats | null>(null);
  // ADR 0825: each pass's GPU time, ordered at each refresh (the renderer's record changes in place).
  const [passes, setPasses] = useState<PassList | null>(null);
  useEffect(() => {
    if (!shown) return;
    const engine = props.session.engine;
    // The renderer's account of a frame is read inside the Engine's own frame, when its step is the slowest so far.
    const collector = new StatsCollector(undefined, undefined, () => (Graphics.frameStats.backend === "none" ? null : Graphics.frameStats), new GcWatch());
    setEngineTiming(engine, collector);
    const tick = () => {
      try {
        setSnapshot(takeSnapshot(engine, collector));
        const stats = Graphics.frameStats;
        setFrame(stats.backend === "none" ? null : { ...stats });
        setPasses(stats.backend === "none" ? null : passList(stats.passMs));
      } catch (err) {
        console.warn("[myco] Couldn't read the play stats:", err); // a World torn down meanwhile
      }
    };
    tick();
    const timer = setInterval(tick, REFRESH_MS);
    return () => {
      clearInterval(timer);
      setEngineTiming(engine, null);
      setSnapshot(null);
      setFrame(null);
      setPasses(null);
    };
  }, [shown, props.session]);
  if (!shown) return null;
  const f = snapshot?.frame ?? null;
  const ms = (v: number | null | undefined) => (v === null || v === undefined ? "–" : v.toFixed(2));
  return (
    <div class="play-stats" role="region" aria-label="Stats">
      <button class="play-stats-close" aria-label="Close stats" title="Hide Stats" onClick={() => (playStatsShown.value = false)}>
        ×
      </button>
      <table>
        <tbody>
          <tr>
            <th>FPS</th>
            <td data-stat="fps">{f ? f.fps.toFixed(0) : "–"}</td>
            <td class="sub" data-stat="fps-range">{f ? `min ${f.minFps.toFixed(0)} · avg ${f.avgFps.toFixed(0)}` : snapshot ? "paused" : ""}</td>
          </tr>
          <tr>
            <th>Frame</th>
            <td data-stat="frame-ms">{f ? `${f.frameMs.toFixed(1)} ms` : "–"}</td>
            <td class="sub">step {ms(snapshot?.stepMs)} ms</td>
          </tr>
          <tr>
            <th>JS heap</th>
            <td colSpan={2} data-stat="heap">{snapshot?.heap ? `${formatBytes(snapshot.heap.used)} / ${formatBytes(snapshot.heap.limit)}` : "n/a"}</td>
          </tr>
          {frame && <RendererRows s={frame} passes={passes} />}
          {snapshot?.slowest && <SlowStepRows s={snapshot.slowest} outsideMs={snapshot.outsideMs} long={snapshot.long} />}
        </tbody>
        {snapshot?.worlds.map((w) => <WorldRows key={w.name} w={w} ms={ms} />)}
      </table>
    </div>
  );
}

/** The game renderer's last frame (`Graphics.frameStats`, ADR 0780 §3.3): its CPU and GPU time and the sizes it drew at. */
function RendererRows(props: { s: FrameStats; passes: PassList | null }) {
  const { s, passes } = props;
  const backend = s.backend === "webgpu" ? "WebGPU" : "WebGL2";
  const scaled = s.internalWidth !== s.outputWidth || s.internalHeight !== s.outputHeight;
  return (
    <>
      <tr>
        <th>Renderer</th>
        <td data-stat="renderer-cpu" title="The renderer's own work this frame, on the CPU: its sync, its passes and the submit">
          {s.cpuMs.toFixed(2)} ms
        </td>
        <td class="sub" data-stat="renderer-gpu" title="GPU time of the frame's render passes, a few frames late; n/a where the GPU can't be timed">
          GPU {Number.isFinite(s.gpuMs) ? `${s.gpuMs.toFixed(2)} ms` : "n/a"} · {backend}
        </td>
      </tr>
      {passes && <PassRows list={passes} />}
      <tr>
        <th>Resolution</th>
        <td colSpan={2} data-stat="resolution">
          {s.internalWidth}×{s.internalHeight}
          {scaled ? ` → ${s.outputWidth}×${s.outputHeight} (${Math.round(s.scale * 100)}%)` : ""}
        </td>
      </tr>
    </>
  );
}

/** Each GPU pass's time, largest first (ADR 0825, as Unreal's `stat gpu`): the passes of the latest frame timed, a few frames late. */
function PassRows(props: { list: PassList }) {
  const { list } = props;
  return (
    <>
      {list.rows.map((p, i) => (
        <tr key={p.name} class="gpu-pass" data-stat="gpu-pass">
          <th title="GPU passes, largest first (a frame graph task's name, then the pass's or kernel's own)">{i === 0 ? "GPU passes" : ""}</th>
          <td class="gpu-pass-ms">{p.ms.toFixed(2)} ms</td>
          <td class="sub gpu-pass-name" title={p.name}>
            {p.name}
          </td>
        </tr>
      ))}
      {list.more && (
        <tr class="gpu-pass" data-stat="gpu-pass-more">
          <th />
          <td class="gpu-pass-ms">{list.more.ms.toFixed(2)} ms</td>
          <td class="sub">{list.more.count} more</td>
        </tr>
      )}
    </>
  );
}

/**
 * The slowest step of the last few seconds (ADR 0821, gap 20): its time, each World's render phase in it, and where the
 * renderer's frame went. Shown beside the averages because the panel refreshes between frames, after a quick one.
 */
function SlowStepRows(props: { s: SlowStep; outsideMs: number | null; long: StatsSnapshot["long"] }) {
  const { s, outsideMs, long } = props;
  const r = s.renderer;
  const n = (v: number) => v.toFixed(0);
  const worlds = s.worlds.filter((w) => w.renderMs + w.updateMs + w.fixedMs >= 1).map((w) => `${w.name} update ${n(w.updateMs)} · fixed ${n(w.fixedMs)} · render ${n(w.renderMs)}`);
  return (
    <>
      <tr>
        <th title="The slowest Engine step of the last 5 seconds">Slowest</th>
        <td data-stat="slowest-step">{s.stepMs.toFixed(1)} ms</td>
        <td class="sub" data-stat="slowest-worlds">
          {worlds.join(" · ") || "–"}
        </td>
      </tr>
      {r && (
        <tr>
          <th />
          <td colSpan={2} class="sub" data-stat="slowest-renderer" title="That frame's renderer work: mirroring the World, preparing the frame, its passes, and its submit; what it had to make; what it drew">
            sync {n(r.syncMs)}
            {r.syncParts ? ` (${r.syncParts})` : ""} · prepare {n(r.prepareMs)} · passes {n(r.passesMs)} · submit {n(r.submitMs)} ms · made {r.shadersMade} shaders, {r.pipelinesMade} pipelines · {r.drawCalls.toLocaleString()} draws,{" "}
            {r.triangles.toLocaleString()} tris
          </td>
        </tr>
      )}
      {outsideMs !== null && (
        <tr>
          <th />
          <td colSpan={2} class="sub" data-stat="outside-step" title="The longest time between two frames that no Engine step accounts for, in the last 5 seconds: the browser, the GPU process or a garbage collection held the page">
            longest wait outside the step {outsideMs.toFixed(1)} ms
          </td>
        </tr>
      )}
      <tr>
        <th />
        <td colSpan={2} class="sub" data-stat="long-steps" title="Steps of 100 ms or more in the last 5 seconds, and the page's full garbage collections noticed in that time (an estimate): long steps that come as often as collections are the collector's pauses">
          {long.steps} steps of 100 ms or more{long.fullGcs === null ? "" : ` · ${long.fullGcs} full garbage collections`} in the last 5 s
        </td>
      </tr>
    </>
  );
}

function WorldRows(props: { w: WorldStats; ms: (v: number | null | undefined) => string }) {
  const { w, ms } = props;
  const r = w.render;
  return (
    <tbody class="play-stats-world" data-world={w.name}>
      <tr class="world-head">
        <th colSpan={3}>
          World {w.name}
          {w.paused ? " (paused)" : ""}
        </th>
      </tr>
      <tr>
        <th>Update</th>
        <td data-stat="update-ms">{ms(w.phases?.updateMs)} ms</td>
        <td class="sub">fixed {ms(w.phases?.fixedMs)} · render {ms(w.phases?.renderMs)} ms</td>
      </tr>
      {r ? (
        <>
          <tr>
            <th>Draw calls</th>
            <td data-stat="draw-calls">{r.drawCalls.toLocaleString()}</td>
            <td class="sub">{r.lines ? `lines ${r.lines.toLocaleString()}` : ""}</td>
          </tr>
          <tr>
            <th>Triangles</th>
            <td colSpan={2} data-stat="triangles">{r.triangles.toLocaleString()}</td>
          </tr>
          <ClusterRow r={r} />
          <FieldRow r={r} />
          <ShadowPagesRow r={r} />
          <SampledLightsRows r={r} />
          <tr>
            <th>GPU</th>
            <td colSpan={2} data-stat="gpu">
              geo {r.geometries} · tex {r.textures} · prog {r.programs}
            </td>
          </tr>
        </>
      ) : (
        <tr>
          <th>Render</th>
          <td colSpan={2}>headless</td>
        </tr>
      )}
      <tr>
        <th>Nodes</th>
        <td data-stat="nodes">{w.nodes.toLocaleString()}</td>
        <td class="sub">{w.counters.map((c) => `${c.label} ${c.value}`).join(" · ")}</td>
      </tr>
      <PlayStatsTables tables={w.tables} />
    </tbody>
  );
}

/** What cluster meshes drew (ADR 0781 §7), read back from the GPU a few frames late; no row without them. */
function ClusterRow(props: { r: NonNullable<WorldStats["render"]> }) {
  const row = clusterStatsRow(props.r);
  if (!row) return null;
  return (
    <tr>
      <th>Clusters</th>
      <td data-stat="clusters" title="Clusters the GPU drew last frame, over every view (read back a few frames late)">
        {row.clusters}
      </td>
      <td class="sub" data-stat="cluster-detail">
        {row.detail}
      </td>
    </tr>
  );
}

/** The global distance field (ADR 0784 §11), read back from the GPU a few frames late; no row without a field. */
function FieldRow(props: { r: NonNullable<WorldStats["render"]> }) {
  const row = fieldStatsRow(props.r);
  if (!row) return null;
  return (
    <tr>
      <th>Distance field</th>
      <td data-stat="field-instances" title="Instances merged into the global distance field (read back a few frames late)">
        {row.instances}
      </td>
      <td class="sub" data-stat="field-detail">
        {row.detail}
      </td>
    </tr>
  );
}

/** The sun's virtual shadow maps' pages (ADR 0782 §8), read back from the GPU a few frames late; no row without them. */
function ShadowPagesRow(props: { r: NonNullable<WorldStats["render"]> }) {
  const row = shadowPagesRow(props.r);
  if (!row) return null;
  return (
    <tr>
      <th>Shadow pages</th>
      <td data-stat="shadow-pages" title="Virtual shadow map pages the sun's shadows asked for last frame, over every view (read back a few frames late)">
        {row.pages}
      </td>
      <td class="sub" data-stat="shadow-pages-detail">
        {row.detail}
      </td>
    </tr>
  );
}

/** The many-lights pass's counters (ADR 0783 §10), read back from the GPU a few frames late; no rows without it. */
function SampledLightsRows(props: { r: NonNullable<WorldStats["render"]> }) {
  const lights = sampledLightsRow(props.r);
  const rays = lightRaysRow(props.r);
  return (
    <>
      {lights && (
        <tr>
          <th>Sampled lights</th>
          <td data-stat="sampled-lights" title="Local lights in the many-lights pass's table, sampled per pixel (counters read back a few frames late, over every view)">
            {lights.lights}
          </td>
          <td class="sub" data-stat="sampled-lights-detail">
            {lights.detail}
          </td>
        </tr>
      )}
      {rays && (
        <tr>
          <th>Light rays</th>
          <td data-stat="light-rays" title="Shadow rays the many-lights pass traced last frame, by what answered them (read back a few frames late)">
            {rays.rays}
          </td>
          <td class="sub" data-stat="light-rays-detail">
            {rays.detail}
          </td>
        </tr>
      )}
    </>
  );
}

/** A World's plugin tables (T34): a heading row, then a label, value and muted detail per row. */
export function PlayStatsTables(props: { tables: WorldStats["tables"] }) {
  return (
    <>
      {props.tables.map((t) => (
        <>
          <tr class="plugin-table-head" data-table={t.title}>
            <th colSpan={3}>{t.title}</th>
          </tr>
          {t.rows.map((r) => (
            <tr key={r.label}>
              <th>{r.label}</th>
              <td data-stat={`${t.title}:${r.label}`}>{r.value}</td>
              <td class="sub">{r.detail ?? ""}</td>
            </tr>
          ))}
        </>
      ))}
    </>
  );
}
