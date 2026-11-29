// What the Playlists screen's live views show of the audition (ADR 0343, 0362 §1, 0517): the voice log, the voices
// playing now and the audio clock, frozen at the moment of a Pause (W14.2) and live otherwise; the voice time; the next
// trigger's resolution in words; and whether the Inspector's Playback section is open (Voices' "Rule ›" opens it).
import { signal } from "@preact/signals";
import { auditioning } from "./playlistAudition";
import { previewCards } from "./liveModel";
import { allParameters, audioNow, frozen, loadPlaylist, openBody, openName, playingNow, testValues, voiceLog } from "./playlistsScreen";

/** The views read the frozen copies while paused (W14.2). */
export const shownLog = () => frozen.value?.log ?? voiceLog.value;
export const shownNow = () => frozen.value?.now ?? playingNow.value;
export const shownTime = () => frozen.value?.time ?? audioNow.value;

/** Seconds since the current trigger's first voice, null with none playing. */
export function voiceTime(): number | null {
  const live = shownLog().filter((r) => r.kind === "voice");
  if (!auditioning.value || live.length === 0) return null;
  return Math.max(0, shownTime() - Math.min(...live.map((r) => r.start)));
}

/** The next trigger's resolution in a few words (the player bar's status at rest). */
export function nextText(): string {
  const b = openBody.value;
  if (!b) return "";
  const cards = previewCards(openName.value, b, allParameters.value, testValues.value, loadPlaylist);
  return cards.length === 0 ? "nothing plays with these values" : cards.map((c) => c.name).join(" + ");
}

/** The Inspector's Playback section is open (Voices' "Rule ›" opens it). */
export const playbackOpen = signal(false);
