// What the Profiler's panels read besides the store's own signals (ADR 0348, 0557): the take a capture is backed by, the
// selected voice's decision, the toolbar's problem counts, the Effects track's chain count and where a "Why it played"
// step opens. Plain functions over the screen's store and the project, so each panel calls one instead of its own copy.
import { currentProject, docVersion } from "../../../editor/state";
import type { RouteRequest } from "../../shell/route";
import type { ScreenId } from "../../shell/screens";
import { openMixDocument } from "../mixer/mixerDocument";
import { messageCounts, type ProfilerMessage } from "./messagesModel";
import type { ProfilerStore } from "./profilerStore";
import { takeOfCapture } from "./reviewLink";

/** The take the open capture is backed by, when the project has it (`reviewLink.ts`): "Open in Take" is offered for it. */
export function captureTake(store: ProfilerStore): string | null {
  void docVersion.value; // the project's file list grows and shrinks with it
  const take = takeOfCapture(store.state.value);
  return take && currentProject.value?.files.includes(take) ? take : null;
}

/** The decision that started the selected voice, if the capture has one. */
export function selectedDecision(store: ProfilerStore) {
  const voice = store.selectedVoice.value;
  return voice ? (store.data.value?.decisions.get(voice.key) ?? null) : null;
}

/** The toolbar's counts: "2 errors · 1 warning", or "No problems". */
export function countsText(messages: readonly ProfilerMessage[]): string {
  const c = messageCounts(messages);
  const parts = [c.error && `${c.error} error${c.error === 1 ? "" : "s"}`, c.warning && `${c.warning} warning${c.warning === 1 ? "" : "s"}`].filter(Boolean);
  return parts.length ? parts.join(" · ") : "No problems";
}

/** How many buses run an effect chain in the project's mix (the Effects track's Bus chip). */
export function busChains(): number {
  return openMixDocument()?.value.value.buses.filter((b) => b.effects.some((e) => e.on)).length ?? 0;
}

/** Where a "Why it played" step opens: the Mixer with its bus selected, a playlist, or the screen alone. */
export function whyRoute(screen: ScreenId, target: string): RouteRequest {
  if (screen === "mixer") return { screen, select: target };
  if (screen === "playlists") return { screen, asset: target };
  return { screen };
}
