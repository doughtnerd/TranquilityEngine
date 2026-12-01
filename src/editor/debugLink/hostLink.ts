// What every tool's debug link does the same way on its host (ADR 0376, 0403): listen over the WebSocket transport where
// this host can open a server socket (Node, and a desktop tool whose start-up registered the native-backed transport,
// `tauriListener.ts`), with the listener also answering the rendezvous at `/myco-rendezvous` so pages and tools on the
// LAN can pair through it; and follow a stored preferences signal, read leniently. The editor (`link.ts`) and the
// Studio (`studio/debugLink/studioLink.ts`) start their links through it.
import { effect, type ReadonlySignal } from "@preact/signals";
import { createTransport, transportCanListen, type Transport } from "../../engine/net/Transport";
import "../../engine/net/transport/websocket";
import { listeningTransport } from "../../engine/debugLink/rendezvous/nativeHost";
import { cleanPreferences } from "./debugLinkLogic";
import type { EditorDebugLink } from "./editorLink";

/** The listening transport for a tool's link here, or null where this host can't listen (a plain browser page). */
export function hostListenTransport(): Transport | null {
  return transportCanListen("websocket") ? listeningTransport(createTransport("websocket")) : null;
}

/** Applies `preferences` (as stored: anything bad reads as the default) to `link` now and on each change; returns the stop. */
export function followPreferences(link: EditorDebugLink, preferences: ReadonlySignal<unknown>): () => void {
  return effect(() => void link.apply(cleanPreferences(preferences.value)));
}
