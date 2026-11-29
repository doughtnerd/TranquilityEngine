// The Scene view's plan layers (ADR 0347, 0526): the grid, the base game scene underneath, the scene's objects (boxes,
// attenuation rings, routes, rays, emitters and listeners) and the selection's outline and handles.
import type { JSX } from "preact";
import type { Vec3 } from "../../../engine/audio/spatial/testSceneTypes";
import { BASE_CLASS, basePlanItems } from "./baseLayer";
import { inSlab } from "./elevation";
import { boxCorners, boxContains, boxEdges, growBox, rotateKnob, routeMidpoints, type P2 } from "./geometry";
import { livePlace, placeNow, speedText } from "./liveMotion";
import { shownInPlan } from "./outline";
import { KNOB_PX } from "./pointerModel";
import { boxLabelAt, boxText, edgeCursor, emitterParts, heardClass, heardOf, listenerParts, materialClass, motionNow, mutedByHand } from "./planText";
import type { RenderMode } from "./renderModes";
import type { SceneHost } from "./sceneHost";
import { activeListener, allObjects, boxOf, findObject, positionOf, type SceneObject } from "./sceneEdits";
import { rayEnd, raysOf } from "./voicesTable";
import { gridStep, toScreen, visibleBounds, type Px, type Size, type View } from "./viewTransform";

export const pts = (list: readonly Px[]) => list.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");

export function Grid(props: { view: View; size: Size }) {
  const { view, size } = props;
  const step = gridStep(view.ppm);
  const b = visibleBounds(view, size);
  const lines: JSX.Element[] = [];
  const x0 = Math.ceil(b.minX / step) * step, z0 = Math.ceil(b.minZ / step) * step;
  for (let x = x0, i = 0; x <= b.maxX && i < 400; x += step, i++) {
    const sx = toScreen(view, size, { x, z: 0 }).x;
    lines.push(<line key={`x${i}`} class={`sp-grid${Math.abs(x) < 1e-9 ? " axis" : ""}`} x1={sx} y1={0} x2={sx} y2={size.height} />);
  }
  for (let z = z0, i = 0; z <= b.maxZ && i < 400; z += step, i++) {
    const sy = toScreen(view, size, { x: 0, z }).y;
    lines.push(<line key={`z${i}`} class={`sp-grid${Math.abs(z) < 1e-9 ? " axis" : ""}`} x1={0} y1={sy} x2={size.width} y2={sy} />);
  }
  return (
    <g aria-hidden="true">
      {lines}
      <text class="sp-grid-label" x={8} y={size.height - 8}>{`grid ${step} m · N ↑`}</text>
    </g>
  );
}

/** The base game scene underneath, read-only: not hit by the pointer, labelled, dimmed outside the height slab. */
export function BaseLayer(props: { host: SceneHost; S: (p: P2) => Px; slab: [number, number] }) {
  const { host, S, slab } = props;
  const items = basePlanItems(host.base ?? null);
  const ppm = host.view.ppm;
  return (
    <g class="sp-base" aria-label={`Base scene ${host.base?.path ?? ""}, read-only`}>
      {items.map((item) => {
        const cls = `${BASE_CLASS[item.kind]}${inSlab(slab, item.low, item.high) ? "" : " dim"}${item.active ? "" : " off"}`;
        const sh = item.shape;
        let mark: JSX.Element;
        let at: Px;
        if (sh.kind === "box") {
          const c = sh.corners.map(S);
          mark = <polygon points={pts(c)} />;
          at = { x: (c[3]!.x + c[2]!.x) / 2, y: Math.min(...c.map((p) => p.y)) + 12 };
        } else if (sh.kind === "circle") {
          const c = S(sh.center);
          mark = <circle cx={c.x} cy={c.y} r={Math.max(3, sh.radius * ppm)} />;
          at = { x: c.x, y: c.y - Math.max(3, sh.radius * ppm) - 4 };
        } else {
          const c = S(sh.at);
          mark = item.kind === "emitter" ? <circle cx={c.x} cy={c.y} r={5} /> : <rect x={c.x - 4} y={c.y - 4} width={8} height={8} />;
          at = { x: c.x, y: c.y - 9 };
        }
        return (
          <g key={item.key} class={cls} data-base={item.key}>
            {mark}
            <text class="sp-base-label" x={at.x} y={at.y} text-anchor="middle">{item.label}</text>
          </g>
        );
      })}
    </g>
  );
}


export function PlanObjects(props: { host: SceneHost; S: (p: P2) => Px; visible: (o: SceneObject) => boolean; predicted: ReadonlyMap<string, RenderMode>; dy: ReadonlyMap<string, number> }) {
  const { host, S, visible, predicted } = props;
  const dyOf = (id: string) => props.dy.get(id) ?? 0;
  const s = host.scene;
  const listener = activeListener(s);
  const objects = allObjects(s).filter((o) => shownInPlan(s, o));
  const dim = (o: SceneObject) => (visible(o) ? "" : " dim");
  const hover = (o: SceneObject) => (host.hover === o.obj.id ? " hover" : "");
  const boxes = objects.filter((o) => boxOf(o));
  // Big boxes first, so a smaller one inside stays on top.
  boxes.sort((a, b) => boxOf(b)!.width * boxOf(b)!.depth - boxOf(a)!.width * boxOf(a)!.depth);
  const rays = raysOf(host.voices);
  const lp = S(listener.position);
  const bed = host.listening?.bedBeyond ?? null;
  const sel = host.selected ? findObject(s, host.selected) : null;
  const att = sel?.kind === "emitter" ? host.attenuationRange?.(sel.obj.id) ?? null : null;
  const attAt = sel && att ? placeNow(sel, motionNow(host)) : null;
  return (
    <g>
      {bed !== null && <circle class="sp-bed-circle" cx={lp.x} cy={lp.y} r={bed * host.view.ppm}><title>{`Ambisonic bed beyond ${bed} m`}</title></circle>}
      {boxes.map((o) => {
        const b = boxOf(o)!;
        const corners = boxCorners(b).map(S);
        const inside = o.kind === "audioZone" && boxContains(b, listener.position);
        const cls = o.kind === "obstacle" ? `sp-obstacle${materialClass(o.obj.material)}` : o.kind === "reverbZone" ? "sp-reverb" : `sp-azone${inside ? " inside" : ""}`;
        const muted = o.kind === "audioZone" && mutedByHand(host, o.obj.id);
        return (
          <g key={o.obj.id} class={`${dim(o)}${hover(o)}${muted ? " muted" : ""}`} data-id={o.obj.id}>
            {o.kind === "audioZone" && o.obj.heard === "inside" && o.obj.feather > 0 && <polygon class="sp-zone-edge" points={pts(boxCorners(growBox(b, o.obj.feather)).map(S))} />}
            <polygon class={cls} points={pts(corners)} />
            <text class="sp-label box" x={boxLabelAt(corners).x} y={boxLabelAt(corners).y + dyOf(o.obj.id)} text-anchor="middle">{boxText(host, o)}</text>
          </g>
        );
      })}
      {att && attAt && (() => {
        const c = S(attAt);
        return (
          <g class="sp-att" aria-hidden="true">
            <circle class="sp-att-min" cx={c.x} cy={c.y} r={att.min * host.view.ppm}><title>{`Min ${att.min.toFixed(1)} m: full volume inside`}</title></circle>
            <circle class="sp-att-max" cx={c.x} cy={c.y} r={att.max * host.view.ppm}><title>{`Max ${att.max.toFixed(1)} m: the last value holds beyond`}</title></circle>
          </g>
        );
      })()}
      {objects.filter((o) => o.kind === "emitter" && o.obj.kind === "moving").map((o) => {
        const e = o.obj as Extract<SceneObject, { kind: "emitter" }>["obj"] & { route: Vec3[] };
        const on = host.tools.pathEdit === o.obj.id ? " editing" : host.selected === o.obj.id || host.hover === o.obj.id ? " near" : "";
        return <polyline key={`route-${o.obj.id}`} class={`sp-route${dim(o)}${on}`} points={pts(e.route.map(S))} />;
      })}
      {rays.map((r) => {
        // A moving emitter's ray goes to where it is now; a base scene's sound's to its place underneath (D43).
        const o = findObject(s, r.id);
        if (o && !shownInPlan(s, o)) return null;
        const to = rayEnd(s, r.id, listener.position, motionNow(host), host.base);
        if (!to) return null;
        const z = S(to);
        const zone = o?.kind === "audioZone";
        return <line key={`ray-${r.id}`} class={`sp-ray${r.occluded ? " occluded" : ""}${zone ? " zone" : ""}`} x1={lp.x} y1={lp.y} x2={z.x} y2={z.y} />;
      })}
      {objects.filter((o) => o.kind === "emitter").map((o) => {
        const start = positionOf(o)!;
        const live = host.playing ? livePlace(o, host.motion ?? []) : null;
        const p = live?.position ?? start;
        const at = S(p);
        const from = S(start);
        const heard = heardOf(host, o.obj.id, predicted);
        const words = emitterParts(host, o, predicted);
        // While it travels: its start stays marked (drag it to move the start), and an arrow shows where it's heading.
        const arrow = live?.direction ? { x: at.x + live.direction.x * 18, y: at.y - live.direction.z * 18 } : null;
        return (
          <g key={o.obj.id} class={`sp-emitter${heardClass(heard)}${dim(o)}${hover(o)}${o.obj.locked ? " locked" : ""}${live ? " live" : ""}`} data-id={o.obj.id}>
            {live && <title>{`${o.obj.name} · ${speedText(live.speed)}`}</title>}
            {live && Math.hypot(at.x - from.x, at.y - from.y) > 3 && <circle class="sp-start" cx={from.x} cy={from.y} r={4}><title>Its start on the path</title></circle>}
            {arrow && <line class="sp-heading" x1={at.x} y1={at.y} x2={arrow.x} y2={arrow.y} />}
            {heard.playing && <circle class="sp-playing-ring" cx={at.x} cy={at.y} r={10.5} />}
            <circle class="sp-dot" cx={at.x} cy={at.y} r={7} />
            <text class="sp-label" x={at.x} y={at.y + 21 + dyOf(o.obj.id)} text-anchor="middle">
              {words.name}
              {words.speed ? <tspan class="sp-speed">{words.speed}</tspan> : null}
              {words.rel ? <tspan class="sp-rel">{words.rel}</tspan> : null}
              {words.status ? <tspan class="sp-status">{words.status}</tspan> : null}
            </text>
          </g>
        );
      })}
      {objects.filter((o) => o.kind === "listener").map((o) => {
        const l = o.obj as typeof listener;
        const at = S(l.position);
        const r = (l.yaw * Math.PI) / 180;
        const tip = { x: at.x + Math.sin(r) * 15, y: at.y - Math.cos(r) * 15 };
        const active = l.id === listener.id;
        const words = listenerParts(host, o);
        return (
          <g key={l.id} class={`sp-listener${active ? " active" : ""}${dim(o)}${hover(o)}${host.playing && active ? " playing" : ""}`} data-id={l.id}>
            {active && host.playing && <circle class="sp-listener-ring" cx={at.x} cy={at.y} r={13} />}
            <line class="sp-facing" x1={at.x} y1={at.y} x2={tip.x} y2={tip.y} />
            <circle class="sp-dot" cx={at.x} cy={at.y} r={8} />
            <text class={`sp-label${active ? " strong" : ""}`} x={at.x} y={at.y + 22 + dyOf(l.id)} text-anchor="middle">
              {words.name}
              {words.rel ? <tspan class="sp-rel">{words.rel}</tspan> : null}
            </text>
          </g>
        );
      })}
    </g>
  );
}

export function Selection(props: { host: SceneHost; o: SceneObject; S: (p: P2) => Px }) {
  const { host, o, S } = props;
  const b = boxOf(o);
  const out: JSX.Element[] = [];
  if (b) {
    const c = boxCorners(b).map(S);
    out.push(<polygon key="outline" class="sp-sel" points={pts(c)} />);
    if (!o.obj.locked && !host.readOnly) {
      const e = boxEdges(b).map(S);
      const knob = S(rotateKnob(b, KNOB_PX / host.view.ppm));
      out.push(<line key="stem" class="sp-handle-stem" x1={e[2]!.x} y1={e[2]!.y} x2={knob.x} y2={knob.y} />);
      out.push(<circle key="knob" class="sp-handle knob" cx={knob.x} cy={knob.y} r={6}><title>Drag to rotate (5° steps)</title></circle>);
      e.forEach((p, i) => out.push(<rect key={`e${i}`} class="sp-handle" style={{ cursor: edgeCursor(i, b.yaw) }} x={p.x - 5} y={p.y - 5} width={10} height={10}><title>Drag to resize</title></rect>));
    }
  } else {
    const p = placeNow(o, motionNow(host)); // a moving emitter's ring follows it while playing
    if (p) {
      const at = S(p);
      out.push(<circle key="halo" class="sp-sel-halo" cx={at.x} cy={at.y} r={o.kind === "listener" ? 11 : 10} />);
      out.push(<circle key="sel" class="sp-sel" cx={at.x} cy={at.y} r={o.kind === "listener" ? 12 : 11} />);
    }
  }
  if (host.tools.pathEdit === o.obj.id && o.kind === "emitter" && o.obj.kind === "moving") {
    o.obj.route.forEach((q, i) => {
      const at = S(q);
      out.push(<rect key={`wp${i}`} class="sp-waypoint" x={at.x - 6} y={at.y - 6} width={12} height={12}><title>Drag to move · Shift-click to remove</title></rect>);
    });
    routeMidpoints(o.obj.route).forEach((m, i) => {
      const at = S(m);
      out.push(
        <g key={`mid${i}`} class="sp-midpoint">
          <circle cx={at.x} cy={at.y} r={8} />
          <text x={at.x} y={at.y + 4} text-anchor="middle">+</text>
          <title>Add a point here</title>
        </g>,
      );
    });
  }
  return <g>{out}</g>;
}
