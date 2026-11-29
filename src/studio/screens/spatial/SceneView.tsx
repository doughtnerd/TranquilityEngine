// The Scene view (ADR 0347; the prototype's Scene panel, B.4): a top-down plan of the test scene (x across, north up), a
// tool palette, the legend, a zoom bar (− % + Fit, Side view), the height strip and the optional side view. A press
// selects and drags (the selected box's edge handles and rotate knob first, then the path being edited, then points,
// then the smallest box); a placing tool puts its object where you click; wheel and pinch zoom about the pointer,
// Space-drag, the middle button and a drag on empty ground pan. Emitters are rings coloured by how they are heard (HRTF,
// panned, ambisonic bed): predicted from the project's Listening settings before Play, the runtime's own rows while it
// plays. A floating toolbar over the selected emitter plays it solo, mutes it, edits its attenuation and its path,
// renames and deletes; under a selected shape it renames and deletes; a listener's plays all from it or listens there.
// Rays run from the listener that hears the scene to each sound heard in place: solid when clear, dashed when occluded.
// The plan's layers are in `PlanLayers.tsx`, the selection's toolbar and the rename field in `PlanOverlays.tsx`, the height
// strip and side view in `HeightViews.tsx`; what they write and how they read the audition is `planText.ts`.
import { useEffect, useRef, useState } from "preact/hooks";
import { HistoryPopover } from "../../../editor/historyPopover";
import { Icon } from "../../components/Icon";
import { heightRange, inSlab, slabRange } from "./elevation";
import { beginDrag, dragTo, hitTest, hoverTakesFocus, type Drag } from "./pointerModel";
import type { SceneHost } from "./sceneHost";
import { baseBanner } from "./baseLayer";
import { predictModes } from "./renderModes";
import { activeListener, allObjects, boxOf, findObject, insertRoutePoint, positionOf, removeRoutePoint, type SceneObject } from "./sceneEdits";
import { pickTool, placesByClick, TOOLS, type Tool } from "./tools";
import { LEGEND } from "./voicesTable";
import { panBy, pinch, toPlan, toScreen, zoomAt, zoomPercent, ZOOM_STEP, type Px } from "./viewTransform";
import type { P2 } from "./geometry";
import { auditionText, planWords } from "./planText";
import { useElementSize } from "./useElementSize";
import { BaseLayer, Grid, PlanObjects, Selection } from "./PlanLayers";
import { NodeToolbar, RenameField } from "./PlanOverlays";
import { ElevationStrip, SideView } from "./HeightViews";

export interface SceneViewProps {
  readonly host: SceneHost;
}

export function SceneView(props: SceneViewProps) {
  const { host } = props;
  const s = host.scene;
  const listener = activeListener(s);
  const range = heightRange(s);
  const slabNow = slabRange(host.slab, listener.position.y, range);
  const banner = baseBanner(host.base ?? null);
  return (
    <div class="sp-scene" data-keyscope="spatial-scene" data-asset-document={host.path} tabIndex={-1}>
      <div class="sp-toolbar" role="toolbar" aria-label="Scene">
        <HistoryPopover none="Click into the scene to see its edit history" />
        {banner && (
          <span class={`sp-base-banner${banner.warning ? " warning" : ""}`} role={banner.warning ? "alert" : undefined} title={host.base?.problems.join("\n") || undefined}>
            {banner.text}
          </span>
        )}
        {host.readOnly && <span class="sp-toolbar-status">Read-only</span>}
        <ul class="sp-legend" aria-label="Legend">
          {LEGEND.map((l) => (
            <li key={l.id} title={LEGEND_TIPS[l.id]}>
              <span class={`sp-swatch ${l.id}`} aria-hidden="true" />
              {l.label}
            </li>
          ))}
        </ul>
      </div>
      <div class="sp-body">
        <Palette host={host} />
        <Viewport host={host} slab={slabNow} />
        <ElevationStrip host={host} range={range} slab={slabNow} />
      </div>
      {host.sideView && <SideView host={host} slab={slabNow} />}
    </div>
  );
}

const LEGEND_TIPS: Readonly<Record<string, string>> = {
  hrtf: "HRTF: rendered around your head",
  panned: "Panned between the speakers",
  bed: "Folded into the ambisonic bed (far away)",
  zone: "An audio zone: an area that plays a sound",
  edge: "How far an inside-only zone fades out",
  occluded: "Path to the listener is blocked",
};

function Palette(props: { host: SceneHost }) {
  const { host } = props;
  const pick = (t: Tool) => {
    if (t === "sound2d") return host.place("sound2d", { x: 0, z: 0 }, 0);
    host.setTools(pickTool(host.tools, t));
  };
  return (
    <div class="sp-palette" role="toolbar" aria-orientation="vertical" aria-label="Tools">
      {TOOLS.map((t) => (
        <button
          key={t.id}
          type="button"
          class={`sp-tool${host.tools.tool === t.id ? " on" : ""}`}
          aria-pressed={host.tools.tool === t.id}
          aria-label={t.label}
          title={`${t.label}: ${t.hint}`}
          disabled={host.readOnly && t.id !== "select"}
          onClick={() => pick(t.id)}
        >
          <Icon name={t.icon} size={18} />
          <span class="sp-tool-label" aria-hidden="true">{t.short}</span>
        </button>
      ))}
    </div>
  );
}

/** One pointer gesture in the viewport. */
type Gesture =
  | { kind: "pan"; last: Px }
  | { kind: "drag"; drag: Drag; moved: boolean; start: Px }
  | { kind: "place"; tool: Exclude<Tool, "select">; start: Px }
  | { kind: "pinch" };

function Viewport(props: { host: SceneHost; slab: [number, number] }) {
  const { host, slab } = props;
  const ref = useRef<HTMLDivElement>(null);
  const size = useElementSize(ref, host.setSize);
  const gesture = useRef<Gesture | null>(null);
  const touches = useRef(new Map<number, Px>());
  const space = useRef(false);
  const [panning, setPanning] = useState(false);
  const hostRef = useRef(host);
  hostRef.current = host;
  const s = host.scene;
  const v = host.view;
  const S = (p: P2) => toScreen(v, size, p);
  const local = (e: { clientX: number; clientY: number }): Px => {
    const r = ref.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const plan = (px: Px) => toPlan(hostRef.current.view, size, px);
  const visible = (o: SceneObject) => {
    const b = boxOf(o);
    if (b) return inSlab(slab, b.bottom, b.top);
    const p = positionOf(o);
    return p ? inSlab(slab, p.y) : true;
  };

  // Wheel zoom needs a non-passive listener to keep the page from scrolling.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const h = hostRef.current;
      const r = el.getBoundingClientRect();
      h.setView(zoomAt(h.view, { width: r.width, height: r.height }, { x: e.clientX - r.left, y: e.clientY - r.top }, Math.exp(-e.deltaY * 0.0015)));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === " " && !(e.target instanceof HTMLInputElement)) {
      space.current = true;
      setPanning(true);
      e.preventDefault();
    }
  };
  const endSpace = () => {
    space.current = false;
    setPanning(false);
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.key === " ") endSpace();
  };
  // Releasing Space ends panning wherever the key-up lands (the page's keymap may take it before the plan does).
  useEffect(() => {
    if (!panning) return;
    const up = (e: KeyboardEvent) => {
      if (e.key === " " || e.code === "Space") endSpace();
    };
    window.addEventListener("keyup", up, true);
    return () => window.removeEventListener("keyup", up, true);
  }, [panning]);
  // The pointer over the plan brings the keyboard with it (D27): Space pans, +/−/0 zoom, the arrows pan.
  const onPointerEnter = (e: PointerEvent) => {
    const el = ref.current;
    if (!el || e.pointerType === "touch" || document.activeElement === el) return;
    if (hoverTakesFocus(document.activeElement)) el.focus({ preventScroll: true });
  };

  const onPointerDown = (e: PointerEvent) => {
    const el = ref.current!;
    el.focus({ preventScroll: true });
    const at = local(e);
    el.setPointerCapture?.(e.pointerId);
    if (e.pointerType === "touch") {
      touches.current.set(e.pointerId, at);
      if (touches.current.size === 2) {
        // A second finger turns whatever the first began into a pinch; a drag it had moved ends as one undo step.
        const g = gesture.current;
        if (g?.kind === "drag" && g.moved) hostRef.current.endDrag();
        gesture.current = { kind: "pinch" };
        return;
      }
      if (touches.current.size > 2) return;
    }
    if (e.button === 1 || space.current) {
      gesture.current = { kind: "pan", last: at };
      return;
    }
    if (e.button !== 0) return;
    const h = hostRef.current;
    if (placesByClick(h.tools.tool) && !h.readOnly) {
      gesture.current = { kind: "place", tool: h.tools.tool as Exclude<Tool, "select">, start: at };
      return;
    }
    const p = plan(at);
    const hit = hitTest(h.scene, p, { mpp: 1 / h.view.ppm, selected: h.selected, pathEdit: h.tools.pathEdit, visible: () => true });
    if (hit.kind === "midpoint") {
      if (!h.readOnly) h.edit("Edit path", (x) => insertRoutePoint(x, hit.id, hit.index));
      return;
    }
    if (hit.kind === "waypoint" && e.shiftKey) {
      if (!h.readOnly) h.edit("Edit path", (x) => removeRoutePoint(x, hit.id, hit.index));
      return;
    }
    if (hit.kind === "none") {
      if (!h.tools.pathEdit) h.select(null);
      gesture.current = { kind: "pan", last: at };
      return;
    }
    const wasSelected = h.selected === hit.id;
    if (hit.kind === "object") h.select(hit.id);
    // Touch: a tap selects; dragging needs the object selected first.
    if (h.readOnly || (e.pointerType === "touch" && hit.kind === "object" && !wasSelected)) return;
    const drag = beginDrag(h.scene, hit, p);
    if (drag) gesture.current = { kind: "drag", drag, moved: false, start: at };
  };

  const onPointerMove = (e: PointerEvent) => {
    const g = gesture.current;
    const at = local(e);
    const h = hostRef.current;
    if (e.pointerType === "touch" && touches.current.has(e.pointerId)) {
      const before = [...touches.current.values()];
      touches.current.set(e.pointerId, at);
      if (g?.kind === "pinch" && before.length === 2) {
        const after = [...touches.current.values()];
        h.setView(pinch(h.view, size, [before[0]!, before[1]!], [after[0]!, after[1]!]));
        return;
      }
    }
    if (!g) return;
    if (g.kind === "pan") {
      h.setView(panBy(h.view, at.x - g.last.x, at.y - g.last.y));
      g.last = at;
    } else if (g.kind === "drag") {
      if (!g.moved && Math.hypot(at.x - g.start.x, at.y - g.start.y) < 3) return;
      g.moved = true;
      const p = plan(at);
      // The label from the scene as drawn; the edit from the document's latest value (a burst's earlier steps included).
      h.edit(dragTo(h.scene, g.drag, p).label, (latest) => dragTo(latest, g.drag, p).result, true);
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    touches.current.delete(e.pointerId);
    const g = gesture.current;
    gesture.current = null;
    if (!g) return;
    const h = hostRef.current;
    if (g.kind === "drag" && g.moved) h.endDrag();
    if (g.kind === "place") {
      const at = local(e);
      if (Math.hypot(at.x - g.start.x, at.y - g.start.y) < 6) h.place(g.tool, plan(at), slab[0]);
    }
  };

  const onDblClick = (e: MouseEvent) => {
    const h = hostRef.current;
    if (h.readOnly) return;
    const hit = hitTest(h.scene, plan(local(e)), { mpp: 1 / h.view.ppm, selected: null, pathEdit: null });
    if (hit.kind === "object") h.setRenaming(hit.id);
  };

  const sel = host.selected ? findObject(s, host.selected) : null;
  const predicted = predictModes(s, host.listening ?? { hrtf: 2, bedBeyond: null });
  const words = planWords(host, S, predicted);
  const audition = auditionText(host);
  const pathOf = host.tools.pathEdit ? findObject(s, host.tools.pathEdit) : null;
  return (
    <div
      ref={ref}
      class={`sp-viewport${placesByClick(host.tools.tool) ? " placing" : ""}${panning ? " panning" : ""}`}
      tabIndex={0}
      aria-label="Scene plan: drag to move, wheel or pinch to zoom, arrow keys to pan"
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onBlur={endSpace}
      onPointerEnter={onPointerEnter}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDblClick={onDblClick}
      onContextMenu={(e) => e.preventDefault()}
    >
      {size.width > 0 && (
        <svg class="sp-plan" width={size.width} height={size.height} role="img" aria-label={`Plan of the scene, ${allObjects(s).length} objects`}>
          <Grid view={v} size={size} />
          {host.base && <BaseLayer host={host} S={S} slab={slab} />}
          <PlanObjects host={host} S={S} visible={visible} predicted={predicted} dy={words.dy} />
          {sel && <Selection host={host} o={sel} S={S} />}
        </svg>
      )}
      {sel && size.width > 0 && <NodeToolbar host={host} o={sel} S={S} size={size} words={words} />}
      {host.renaming && size.width > 0 && <RenameField host={host} S={S} />}
      <div class="sp-zoombar" role="toolbar" aria-label="Zoom" onPointerDown={(e) => e.stopPropagation()}>
        <button type="button" aria-label="Zoom out" title="Zoom out (−)" onClick={() => host.setView(zoomAt(v, size, { x: size.width / 2, y: size.height / 2 }, 1 / ZOOM_STEP))}><Icon name="minus" size={14} /></button>
        <span class="sp-zoom-readout" aria-live="polite">{zoomPercent(v)}%</span>
        <button type="button" aria-label="Zoom in" title="Zoom in (+)" onClick={() => host.setView(zoomAt(v, size, { x: size.width / 2, y: size.height / 2 }, ZOOM_STEP))}><Icon name="plus" size={14} /></button>
        <button type="button" title="Frame the scene (0)" onClick={host.fit}>Fit</button>
        <button type="button" aria-pressed={host.sideView} class={host.sideView ? "on" : ""} title="Show the scene from the south, looking north" onClick={() => host.setSideView(!host.sideView)}>{host.sideView ? "Hide side view" : "Side view"}</button>
      </div>
      {panning && <div class="sp-panhint" aria-live="polite">Panning · release Space to edit</div>}
      {audition && <div class="sp-audition" aria-live="polite">{audition}</div>}
      {pathOf && (
        <div class="sp-pathbar" role="status" onPointerDown={(e) => e.stopPropagation()}>
          <span>Editing {pathOf.obj.name} path · drag points, + adds one, Shift-click removes</span>
          <button type="button" onClick={() => host.setTools({ ...host.tools, pathEdit: null })}>Done</button>
        </div>
      )}
    </div>
  );
}

