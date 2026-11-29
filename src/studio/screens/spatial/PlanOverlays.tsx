// The Scene view's overlays on the plan (ADR 0347, 0526): the floating toolbar over the selection, kept clear of the
// other labels and marks (V11), and the in-place rename field.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../../components/Icon";
import { boxCorners, type P2 } from "./geometry";
import { placeNow } from "./liveMotion";
import { labelRect, placeToolbar, unionRect, type Rect } from "./planLayout";
import { motionNow, mutedByHand, playsSound, type PlanWords } from "./planText";
import type { SceneHost } from "./sceneHost";
import { boxOf, findObject, positionOf, renameObject, type SceneObject } from "./sceneEdits";
import type { Px, Size } from "./viewTransform";

export function NodeToolbar(props: { host: SceneHost; o: SceneObject; S: (p: P2) => Px; size: Size; words: PlanWords }) {
  const { host, o, S, size, words } = props;
  const bar = useRef<HTMLDivElement>(null);
  // Its own size keeps it inside the view (it wraps when the view is narrower than it).
  const [box, setBox] = useState({ width: 120, height: 30 });
  useLayoutEffect(() => {
    const w = bar.current?.offsetWidth ?? 120;
    const h = bar.current?.offsetHeight ?? 30;
    if (w !== box.width || h !== box.height) setBox({ width: w, height: h });
  });
  const b = boxOf(o);
  const p = b ? null : placeNow(o, motionNow(host));
  if (!b && !p) return null;
  // A point's toolbar sits above it, a shape's under it (the prototype's), unless that covers another label or mark:
  // then the other sides (V11). Its own label counts as part of it, so the toolbar never covers that either.
  const id = o.obj.id;
  const corners = b ? boxCorners(b).map(S) : [];
  const xs = corners.map((c) => c.x), ys = corners.map((c) => c.y);
  const at = p ? S(p) : null;
  const shape: Rect = b ? { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) } : { x: at!.x - 12, y: at!.y - 12, w: 24, h: 24 };
  const own = words.labels.find((l) => l.id === id);
  const ownRect = own ? labelRect(own, words.dy.get(id) ?? 0) : null;
  const target = ownRect && !b ? unionRect(shape, ownRect) : shape;
  const avoid = [
    ...words.labels.filter((l) => l.id !== id).map((l) => labelRect(l, words.dy.get(l.id) ?? 0)),
    ...[...words.marks].filter(([k]) => k !== id).map(([, r]) => r),
    ...(ownRect && b ? [ownRect] : []),
  ];
  const { x, y } = placeToolbar({ target, bar: { w: box.width, h: box.height }, view: size, avoid, prefer: b ? "below" : "above" });
  const ro = host.readOnly;
  const playable = playsSound(o);
  const soloed = host.solo === id;
  const muted = mutedByHand(host, id);
  return (
    <div ref={bar} class="sp-nodebar" role="toolbar" aria-label={`${o.obj.name} actions`} style={{ left: `${x}px`, top: `${y}px` }} onPointerDown={(e) => e.stopPropagation()}>
      {o.kind === "listener" ? (
        <>
          <button type="button" class={`text${host.playing && !host.solo ? " on" : ""}`} aria-pressed={host.playing && !host.solo} title="Hear every unmuted emitter from the listener" onClick={() => host.playAll(id)}>
            <Icon name={host.playing && !host.solo ? "stop" : "play"} size={12} /> {host.playing && !host.solo ? "Stop all" : "Play all"}
          </button>
          {host.scene.activeListener !== id && <button type="button" class="text" disabled={ro} title="Hear the scene from here" onClick={() => host.listenHere(id)}>Listen here</button>}
        </>
      ) : playable ? (
        <>
          <button type="button" aria-pressed={soloed} class={soloed ? "on" : ""} aria-label={soloed ? "Stop" : "Play solo"} title={soloed ? "Stop: hear everything again" : "Play it on its own"} onClick={() => host.soloToggle(id)}>
            <Icon name={soloed ? "stop" : "play"} size={12} />
          </button>
          <button type="button" aria-pressed={muted} class={muted ? "warn" : ""} aria-label={muted ? "Unmute" : "Mute"} title={muted ? "Unmute it in the audition" : "Mute it in the audition"} onClick={() => host.muteToggle(id)}>
            <Icon name={muted ? "mute" : "volume"} size={14} />
          </button>
        </>
      ) : null}
      {o.kind === "emitter" && (() => {
        const why = host.whyNotEditAttenuation(id);
        return <button type="button" disabled={why !== null} aria-label="Edit attenuation…" title={why ?? "Edit attenuation…: the curves of the playlist it plays"} onClick={() => host.editAttenuation(id)}><Icon name="attenuation" size={14} /></button>;
      })()}
      {o.kind === "emitter" && o.obj.kind === "moving" && (
        <button type="button" disabled={ro || o.obj.locked} aria-label="Edit path" aria-pressed={host.tools.pathEdit === id} class={host.tools.pathEdit === id ? "on" : ""} title="Edit path: drag points, add and remove them" onClick={() => host.setTools({ tool: "select", pathEdit: host.tools.pathEdit === id ? null : id })}>
          <Icon name="path" size={14} />
        </button>
      )}
      <button type="button" disabled={ro} aria-label="Rename" title="Rename (double-click)" onClick={() => host.setRenaming(id)}><Icon name="edit" size={14} /></button>
      <button type="button" disabled={ro || (o.kind === "listener" && host.scene.listeners.length <= 1)} aria-label="Delete" title={o.kind === "listener" && host.scene.listeners.length <= 1 ? "A scene needs at least one listener" : "Delete (Del)"} class="danger" onClick={() => host.remove(id)}><Icon name="trash" size={14} /></button>
    </div>
  );
}

export function RenameField(props: { host: SceneHost; S: (p: P2) => Px }) {
  const { host, S } = props;
  const o = host.renaming ? findObject(host.scene, host.renaming) : null;
  const input = useRef<HTMLInputElement>(null);
  const finished = useRef(false);
  useEffect(() => {
    finished.current = false;
    input.current?.focus();
    input.current?.select();
  }, [host.renaming]);
  if (!o) return null;
  const b = boxOf(o);
  const p = b ? b.center : (positionOf(o) ?? { x: 0, y: 0, z: 0 });
  const at = S(p);
  const done = (commit: boolean) => {
    // Enter or Esc ends it; the blur that follows the field going away must not commit again.
    if (finished.current) return;
    finished.current = true;
    const value = input.current?.value ?? "";
    host.setRenaming(null);
    if (commit && value.trim() !== "" && value.trim() !== o.obj.name) host.edit(`Rename ${o.obj.name}`, (x) => renameObject(x, o.obj.id, value));
  };
  return (
    <input
      ref={input}
      class="sp-rename"
      aria-label="Name"
      defaultValue={o.obj.name}
      style={{ left: `${Math.max(4, at.x - 60)}px`, top: `${Math.max(4, at.y + 12)}px` }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") done(true);
        else if (e.key === "Escape") done(false);
      }}
      onBlur={() => done(true)}
    />
  );
}
