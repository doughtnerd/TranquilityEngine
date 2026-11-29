// The Scene view's height views (ADR 0347, 0526): the height strip (the slab the plan shows, every object's height, the
// listener's steps and the In range menu) and the side view (the scene from the south, looking north).
import { useRef, useState } from "preact/hooks";
import { ContextMenu, type MenuEntry } from "../../../editor/widgets/ContextMenu";
import type { SceneBox } from "../../../engine/audio/spatial/testSceneTypes";
import { dragSlabEdge, heightAxis, heightMarks, heightTicks, inRange, inSlab, LISTENER_STEP, moveSlab, shiftSpan, sideRange, type HeightMark } from "./elevation";
import { boxSpanX, type P2 } from "./geometry";
import { placeNow } from "./liveMotion";
import { shownInPlan } from "./outline";
import { editLabel } from "./pointerModel";
import { heightText, KIND_TITLE, metres, motionNow } from "./planText";
import { modeOf, predictModes } from "./renderModes";
import type { SceneHost } from "./sceneHost";
import { activeListener, allObjects, boxOf, findObject, moveObjectTo, positionOf, setBoxHeights, setHeight, type ObjectKind, type SceneObject } from "./sceneEdits";
import { raysOf } from "./voicesTable";
import { toPlan, toScreen, type Px } from "./viewTransform";
import { useElementSize } from "./useElementSize";

// --- height strip ----------------------------------------------------------------------------------------------------

type StripDrag = { kind: "slab"; grab: number } | { kind: "edge"; edge: "low" | "high" } | { kind: "mark"; mark: HeightMark; grab: number };

/** A swatch for the In range menu: round for points, square for shapes, in the kind's colour. */
function KindSwatch(props: { kind: ObjectKind; point: boolean; active?: boolean }) {
  return <span class={`sp-kind-swatch ${props.kind}${props.point ? " point" : ""}${props.active ? " active" : ""}`} />;
}

export function ElevationStrip(props: { host: SceneHost; range: [number, number]; slab: [number, number] }) {
  const { host, range, slab } = props;
  const ref = useRef<HTMLDivElement>(null);
  const size = useElementSize(ref);
  const drag = useRef<StripDrag | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const a = heightAxis(range, size.height, 14);
  const s = host.scene;
  const listener = activeListener(s);
  const marks = heightMarks(s);
  const predicted = predictModes(s, host.listening ?? { hrtf: 2, bedBeyond: null });
  const at = (e: PointerEvent | MouseEvent) => e.clientY - ref.current!.getBoundingClientRect().top;
  const stepListener = (dir: 1 | -1) => {
    const sel = host.selected ? findObject(s, host.selected) : null;
    const target = sel?.kind === "listener" ? sel.obj : listener;
    host.edit("Move listener", (x) => setHeight(x, target.id, target.position.y + dir * LISTENER_STEP));
  };
  // Marks side by side: bars in columns, emitter dots in the middle, listeners as triangles on the right edge.
  const bars = marks.filter((k) => !k.point);
  const markX = (k: HeightMark) => (k.kind === "listener" ? size.width - 6 : k.point ? size.width - 18 : 10 + (bars.indexOf(k) % 5) * 7);
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const y = at(e);
    const m = a.m(y);
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    // A finger gets a wider reach for the marks and the slab's edges.
    const reach = e.pointerType === "touch" ? 12 : 5;
    const px = e.clientX - ref.current!.getBoundingClientRect().left;
    const mark = !host.readOnly ? marks.find((k) => (k.point ? Math.abs(a.y(k.low) - y) < reach : y >= a.y(k.high) - 2 && y <= a.y(k.low) + 2) && Math.abs(markX(k) - px) < reach + 1) : undefined;
    if (mark && !findObject(s, mark.id)?.obj.locked) {
      host.select(mark.id);
      drag.current = { kind: "mark", mark, grab: m - mark.low };
      return;
    }
    if (Math.abs(y - a.y(slab[1])) < reach) drag.current = { kind: "edge", edge: "high" };
    else if (Math.abs(y - a.y(slab[0])) < reach) drag.current = { kind: "edge", edge: "low" };
    else if (m >= slab[0] && m <= slab[1]) drag.current = { kind: "slab", grab: m - (slab[0] + slab[1]) / 2 };
    else host.setSlab(moveSlab(host.slab, slab, m, range));
  };
  const onMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const m = a.m(at(e));
    if (d.kind === "slab") host.setSlab(moveSlab(host.slab, slab, m - d.grab, range));
    else if (d.kind === "edge") host.setSlab(dragSlabEdge(slab, d.edge, m, range));
    else {
      const k = d.mark;
      if (k.point) host.edit(editLabel(k.kind), (x) => setHeight(x, k.id, m), true);
      else {
        const [lo, hi] = shiftSpan(k.low, k.high, Math.round((m - d.grab) * 2) / 2);
        host.edit(editLabel(k.kind), (x) => setBoxHeights(x, k.id, lo, hi), true);
      }
    }
  };
  const onUp = () => {
    if (drag.current?.kind === "mark") host.endDrag();
    drag.current = null;
  };
  // The keyboard moves the shown heights: arrows 1 m, Page Up / Page Down 5 m, Home / End to the ends of the range.
  const center = (slab[0] + slab[1]) / 2;
  const onKey = (e: KeyboardEvent) => {
    const half = (slab[1] - slab[0]) / 2;
    const to = e.key === "ArrowUp" ? center + 1 : e.key === "ArrowDown" ? center - 1 : e.key === "PageUp" ? center + 5 : e.key === "PageDown" ? center - 5 : e.key === "Home" ? range[0] + half : e.key === "End" ? range[1] - half : null;
    if (to === null) return;
    e.preventDefault();
    host.setSlab(moveSlab(host.slab, slab, to, range));
  };
  const readout = `${metres(slab[0])}–${metres(slab[1])} m`;
  const entries = (): MenuEntry[] => {
    const list = inRange(s, slab);
    const head: MenuEntry = { kind: "group", label: `In range · ${readout}` };
    if (list.length === 0) return [head, { id: "none", label: "Nothing in this range", disabled: true, run: () => {} }];
    return [
      head,
      ...list.map((k): MenuEntry => ({
        id: k.id,
        label: k.name,
        icon: <KindSwatch kind={k.kind} point={k.point} active={k.active} />,
        note: `${KIND_TITLE[k.kind]} · ${heightText(k)}`,
        hover: (on) => host.setHover(on ? k.id : null),
        run: () => host.select(k.id),
      })),
    ];
  };
  const follow = host.slab.follow;
  return (
    <div class="sp-elevation" aria-label="Height">
      <div class="sp-elev-cap" aria-hidden="true">Height</div>
      <div
        ref={ref}
        class="sp-elev-track"
        role="slider"
        tabIndex={0}
        aria-label="Heights the plan shows"
        aria-orientation="vertical"
        aria-valuemin={range[0]}
        aria-valuemax={range[1]}
        aria-valuenow={Math.round(center * 10) / 10}
        aria-valuetext={`${slab[0].toFixed(1)} to ${slab[1].toFixed(1)} m`}
        onKeyDown={onKey}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        title={follow ? `Following ${listener.name} (±3 m). Drag to set your own range. Right-click for what's in range.` : "Drag to move · drag the edges to resize · right-click for what's in range"}
      >
        {size.height > 0 && (
          <svg width={size.width} height={size.height} aria-hidden="true">
            {heightTicks(range).map((m) => (
              <g key={m}>
                <line class="sp-elev-grid" x1={0} x2={size.width} y1={a.y(m)} y2={a.y(m)} />
                <text class="sp-elev-tick" x={2} y={a.y(m) - 2}>{m === range[1] ? `${m} m` : m}</text>
              </g>
            ))}
            <rect class="sp-slab" x={0} y={a.y(slab[1])} width={size.width} height={Math.max(2, a.y(slab[0]) - a.y(slab[1]))} />
            <line class="sp-slab-edge" x1={0} x2={size.width} y1={a.y(slab[1])} y2={a.y(slab[1])} />
            <line class="sp-slab-edge" x1={0} x2={size.width} y1={a.y(slab[0])} y2={a.y(slab[0])} />
            {marks.map((k) => {
              const cls = `${k.kind}${host.selected === k.id ? " selected" : ""}${host.hover === k.id ? " hover" : ""}${inSlab(slab, k.low, k.high) ? "" : " out"}`;
              const title = `${k.name} · ${heightText(k)} · drag to ${k.point ? "change height" : "raise or lower"}`;
              if (k.kind === "listener") {
                const x = markX(k), y = a.y(k.low);
                return <polygon key={k.id} class={`sp-mark tri ${cls}${k.active ? " active" : ""}`} points={`${x + 5},${y - 5} ${x + 5},${y + 5} ${x - 4},${y}`}><title>{title}</title></polygon>;
              }
              if (k.point) return <circle key={k.id} class={`sp-mark point ${cls} ${predicted.get(k.id) ?? ""}`} cx={markX(k)} cy={a.y(k.low)} r={3.5}><title>{title}</title></circle>;
              return <rect key={k.id} class={`sp-mark bar ${cls}`} x={markX(k) - 2} y={a.y(k.high)} width={4} height={Math.max(2, a.y(k.low) - a.y(k.high))}><title>{title}</title></rect>;
            })}
          </svg>
        )}
      </div>
      <div class="sp-elev-tools">
        <button type="button" aria-pressed={follow} class={`sp-elev-follow${follow ? " on" : ""}`} title="Keep the range centred on the listening player" onClick={() => host.setSlab({ ...host.slab, follow: !follow, low: slab[0], high: slab[1] })}>
          Follow
        </button>
        <span class="sp-elev-steps">
          <button type="button" aria-label="Raise the player 1 m" title="Raise the player 1 m (or the selected listener)" disabled={host.readOnly} onClick={() => stepListener(1)}>▲</button>
          <button type="button" aria-label="Lower the player 1 m" title="Lower the player 1 m (or the selected listener)" disabled={host.readOnly} onClick={() => stepListener(-1)}>▼</button>
        </span>
        <span class="sp-elev-readout">{readout}</span>
      </div>
      {menu && (
        <ContextMenu
          entries={entries()}
          at={menu}
          label="In range"
          onClose={() => {
            host.setHover(null);
            setMenu(null);
          }}
        />
      )}
    </div>
  );
}

// --- side view -------------------------------------------------------------------------------------------------------

type SideDrag = { id: string; grab: P2; startY: number; startX: number };

export function SideView(props: { host: SceneHost; slab: [number, number] }) {
  const { host, slab } = props;
  const ref = useRef<HTMLDivElement>(null);
  const size = useElementSize(ref);
  const drag = useRef<SideDrag | null>(null);
  const s = host.scene;
  const range = sideRange(s, slab);
  const a = heightAxis(range, size.height, 12);
  const v = host.view;
  const listener = activeListener(s);
  const predicted = predictModes(s, host.listening ?? { hrtf: 2, bedBeyond: null });
  // Across is the plan's x, at the plan's centre and scale.
  const X = (x: number) => toScreen(v, size, { x, z: v.cz }).x;
  const xOf = (px: number) => toPlan(v, size, { x: px, y: 0 }).x;
  const objects = allObjects(s).filter((o) => shownInPlan(s, o) && o.kind !== "sound2d");
  const local = (e: PointerEvent): Px => {
    const r = ref.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onDown = (e: PointerEvent, o: SceneObject) => {
    e.stopPropagation();
    host.select(o.obj.id);
    if (host.readOnly || o.obj.locked) return;
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    const p = local(e);
    const b = boxOf(o);
    const pos = positionOf(o)!;
    drag.current = { id: o.obj.id, grab: { x: xOf(p.x) - (b ? b.center.x : pos.x), z: a.m(p.y) - (b ? b.bottom : pos.y) }, startY: b ? b.bottom : pos.y, startX: b ? b.center.x : pos.x };
  };
  const onMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = local(e);
    const o = findObject(host.scene, d.id);
    if (!o) return;
    const x = xOf(p.x) - d.grab.x;
    const y = Math.round((a.m(p.y) - d.grab.z) * 10) / 10;
    const b = boxOf(o);
    const label = editLabel(o.kind, !b);
    host.edit(label, (sc) => {
      if (b) {
        const [lo, hi] = shiftSpan(b.bottom, b.top, Math.round(y * 2) / 2);
        const moved = moveObjectTo(sc, d.id, { x, z: b.center.z });
        return "refused" in moved ? moved : setBoxHeights(moved.next, d.id, lo, hi);
      }
      const pos = positionOf(o)!;
      const moving = o.kind === "emitter" && o.obj.kind === "moving";
      const moved = moving ? { next: sc } : moveObjectTo(sc, d.id, { x, z: pos.z });
      return "refused" in moved ? moved : setHeight(moved.next, d.id, y);
    }, true);
  };
  const onUp = () => {
    if (drag.current) host.endDrag();
    drag.current = null;
  };
  const rays = raysOf(host.voices);
  const lx = X(listener.position.x), ly = a.y(listener.position.y);
  return (
    <div class="sp-side-row">
      <div class="sp-side-spacer start" aria-hidden="true" />
      <div ref={ref} class="sp-side" aria-label="Side view, looking north" onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        {size.width > 0 && (
          <svg width={size.width} height={size.height} role="img" aria-label="Side view: x across, height up">
            <rect class="sp-slab side" x={0} y={a.y(slab[1])} width={size.width} height={Math.max(1, a.y(slab[0]) - a.y(slab[1]))} />
            <line class="sp-grid axis" x1={0} x2={size.width} y1={a.y(0)} y2={a.y(0)} />
            {objects.filter((o) => boxOf(o)).map((o) => {
              const b = boxOf(o)!;
              const [x0, x1] = boxSpanX(b as SceneBox);
              const cls = `${o.kind}${host.selected === o.obj.id ? " selected" : ""}${host.hover === o.obj.id ? " hover" : ""}`;
              return <rect key={o.obj.id} class={`sp-side-box ${cls}`} x={X(x0)} y={a.y(b.top)} width={Math.max(2, X(x1) - X(x0))} height={Math.max(2, a.y(b.bottom) - a.y(b.top))} onPointerDown={(e) => onDown(e, o)}><title>{`${o.obj.name} · ${metres(b.bottom)}–${metres(b.top)} m`}</title></rect>;
            })}
            {rays.map((r) => {
              const o = findObject(s, r.id);
              if (!o || o.kind !== "emitter") return null;
              const p = placeNow(o, motionNow(host));
              return p ? <line key={`ray-${r.id}`} class={`sp-ray${r.occluded ? " occluded" : ""}`} x1={lx} y1={ly} x2={X(p.x)} y2={a.y(p.y)} /> : null;
            })}
            {objects.filter((o) => !boxOf(o)).map((o) => {
              const p = placeNow(o, motionNow(host))!;
              const listenerDot = o.kind === "listener";
              const mode = o.kind === "emitter" ? modeOf(o.obj.id, host.playing, host.voices, predicted) : null;
              const cls = `${o.kind}${o.obj.id === listener.id ? " active" : ""}${host.selected === o.obj.id ? " selected" : ""}${mode ? ` ${mode}` : ""}`;
              return (
                <g key={o.obj.id} class={`sp-side-pt ${cls}`} onPointerDown={(e) => onDown(e, o)}>
                  <circle class="sp-side-dot" cx={X(p.x)} cy={a.y(p.y)} r={listenerDot ? 6 : 5} />
                  <text class="sp-side-label" x={X(p.x) + 9} y={a.y(p.y) + 3}>{o.obj.name}</text>
                  <title>{`${o.obj.name} · ${metres(p.y)} m`}</title>
                </g>
              );
            })}
            <text class="sp-grid-label" x={8} y={14}>{`Side view · looking north · across = X, up = height (${range[0]}–${range[1]} m)`}</text>
          </svg>
        )}
      </div>
      <div class="sp-side-spacer end" aria-hidden="true" />
    </div>
  );
}

