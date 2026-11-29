/**
 * `<video>` and `<audio>` nodes (ADR 0430): their hosted `UIVideo`/`UIAudio`, media properties set before it's made,
 * media events relayed to the node's listeners, and Svelte's media bindings.
 */
import { UIAudio, UIVideo } from "../../../engine/ui/components";
import { UI_MEDIA_EVENTS, type UIMediaEventType } from "../../../engine/ui/media";
import { runListeners } from "./domEvents";
import type { UIRenderElement } from "./nodes";

/** A `<video>`'s or `<audio>`'s hosted component, once it's shown. */
export function mediaOf(node: UIRenderElement): UIVideo | UIAudio | null {
  const c = node._hosted?.isValid ? node._hosted.component : null;
  return c instanceof UIVideo || c instanceof UIAudio ? c : null;
}

/** Set a media property: on the hosted component, else kept until it's made. */
export function setMediaField(node: UIRenderElement, field: "volume" | "muted" | "playbackRate", value: number | boolean): void {
  const m = mediaOf(node);
  if (m) {
    (m as unknown as Record<string, unknown>)[field] = value;
    m._player.refresh();
  } else node._pendingMedia.set(field, value);
}

export const MEDIA_EVENT_SET: ReadonlySet<string> = new Set(UI_MEDIA_EVENTS);

/** Relays a media event type from the hosted component to the node's listeners (media events don't bubble). */
export function attachMediaRelay(node: UIRenderElement, type: string): void {
  const m = mediaOf(node);
  if (!m || node._mediaRelays.has(type) || !MEDIA_EVENT_SET.has(type)) return;
  const relay = () => {
    const e = { type, target: node, currentTarget: node, bubbles: false, eventPhase: 2, defaultPrevented: false, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} };
    runListeners(node, type, e, 2);
  };
  node._mediaRelays.set(type, relay);
  m.on(type as UIMediaEventType, relay);
}

export function dropMediaRelays(node: UIRenderElement): void {
  const m = mediaOf(node);
  if (m) for (const [type, relay] of node._mediaRelays) m.off(type as UIMediaEventType, relay);
  node._mediaRelays.clear();
}

/** `bind:` on `<video>`/`<audio>`: the media element's two-way and read-only properties, through its events. */
const MEDIA_BINDINGS: Readonly<Record<string, { readonly events: readonly string[]; readonly twoWay: boolean }>> = {
  currentTime: { events: ["timeupdate", "seeked"], twoWay: true },
  paused: { events: ["play", "pause"], twoWay: true },
  volume: { events: ["volumechange"], twoWay: true },
  muted: { events: ["volumechange"], twoWay: true },
  playbackRate: { events: ["ratechange"], twoWay: true },
  duration: { events: ["durationchange", "loadedmetadata", "emptied"], twoWay: false },
  ended: { events: ["ended", "play"], twoWay: false },
  readyState: { events: ["loadedmetadata", "loadeddata", "canplay", "canplaythrough", "waiting", "emptied"], twoWay: false },
  seeking: { events: ["seeking", "seeked"], twoWay: false },
  videoWidth: { events: ["loadedmetadata", "resize"], twoWay: false },
  videoHeight: { events: ["loadedmetadata", "resize"], twoWay: false },
};

export function bindMedia(node: UIRenderElement, name: string, get: () => unknown, set: (value: unknown) => void): (() => void) | undefined {
  const spec = Object.hasOwn(MEDIA_BINDINGS, name) ? MEDIA_BINDINGS[name] : undefined;
  if (!spec) return undefined;
  const read = () => (node as unknown as Record<string, unknown>)[name];
  if (spec.twoWay) {
    const want = get();
    if (want === undefined || want === null) set(read());
    else if (name === "paused") {
      if (!!want !== node.paused) void (want ? node.pause() : node.play());
    } else if (name === "currentTime") {
      if (Math.abs(Number(want) - node.currentTime) > 1e-3) node.currentTime = Number(want);
    } else if (read() !== want) (node as unknown as Record<string, unknown>)[name] = want;
  } else set(read());
  const report = () => set(read());
  for (const type of spec.events) node.addEventListener(type, report);
  return () => {
    for (const type of spec.events) node.removeEventListener(type, report);
  };
}
