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

/** The media fields a script sets on the node, and what each reads before its component is made and nothing set it. */
const FIELD_DEFAULTS = { volume: 1, muted: false, playbackRate: 1 } as const;
export type MediaField = keyof typeof FIELD_DEFAULTS;

/** A media field: the hosted component's, else what a script set before it was made, else its default. */
export function mediaField(node: UIRenderElement, field: "muted"): boolean;
export function mediaField(node: UIRenderElement, field: "volume" | "playbackRate"): number;
export function mediaField(node: UIRenderElement, field: MediaField): number | boolean {
  const m = mediaOf(node);
  const v = m ? m[field] : (node._pendingMedia.get(field) ?? FIELD_DEFAULTS[field]);
  return typeof FIELD_DEFAULTS[field] === "boolean" ? v === true : Number(v);
}

/** Set a media field: on the hosted component (onto its source at once), else kept until it's made. */
export function setMediaField(node: UIRenderElement, field: MediaField, value: number | boolean): void {
  const m = mediaOf(node);
  if (m) {
    (m as unknown as Record<string, unknown>)[field] = value;
    m._player.refresh();
  } else node._pendingMedia.set(field, value);
}

/** Start playing (resolves at once); before the component is made, it plays when it's made. */
export function playMedia(node: UIRenderElement): Promise<void> {
  const m = mediaOf(node);
  if (m) return m.play();
  node._pendingMedia.set("paused", false);
  return Promise.resolve();
}

export function pauseMedia(node: UIRenderElement): void {
  const m = mediaOf(node);
  if (m) m.pause();
  else node._pendingMedia.set("paused", true);
}

/** Paused: the component's, else whether a script asked it to play before it was made. */
export function mediaPaused(node: UIRenderElement): boolean {
  const m = mediaOf(node);
  return m ? m.paused : node._pendingMedia.get("paused") !== false;
}

/** Seconds played: the component's, else where a script seeked before it was made. */
export function mediaTime(node: UIRenderElement): number {
  return mediaOf(node)?.currentTime ?? Number(node._pendingMedia.get("currentTime") ?? 0);
}

export function seekMedia(node: UIRenderElement, seconds: number): void {
  const m = mediaOf(node);
  const t = Number(seconds) || 0;
  if (m) m.currentTime = t;
  else node._pendingMedia.set("currentTime", t);
}

/** The node's component was just made: what a script set before goes onto it, and its listeners hear its media events. */
export function attachMedia(node: UIRenderElement): void {
  const m = mediaOf(node);
  if (!m) return;
  for (const [k, v] of node._pendingMedia) {
    if (k === "paused") void (v ? m.pause() : m.play());
    else if (k === "currentTime") m.currentTime = Number(v);
    else (m as unknown as Record<string, unknown>)[k] = v;
  }
  node._pendingMedia.clear();
  for (const type of node._listeners.keys()) attachMediaRelay(node, type);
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
