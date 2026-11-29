// What the Playlists screen does while it shows (ADR 0343, 0360, 0517): it follows the route (a playlist or a
// generator), takes the Space and Shift+Space keys (trigger, release a held loop, stop; a sequence's transport; a
// generator's gate) and fills the player bar's slots (Trigger / Release, Pause / Resume, Stop, the voice log's scrub).
import { effect } from "@preact/signals";
import { keymap, setPlayerSlots, studioRouter } from "../../shell/studioServices";
import { playlistBadge } from "../../components/typeBadgeModel";
import { followGeneratorRoute, generatorSpace, generatorTarget } from "./generator/generatorScreen";
import { typeSummary } from "./liveModel";
import { auditioning, pauseAudition, releaseAudition, resumeAudition, stopAudition, trigger, triggerOffReason } from "./playlistAudition";
import { playlistPlayerSlots } from "./playlistPlayer";
import { pathTarget } from "./playlistPaths";
import { followRoute, frozen, loadPlaylist, logCursor, openBody, openName, openPath, triggerMark } from "./playlistsScreen";
import { factsOf } from "./playlistTree";
import { sequenceSpace, stopSequence } from "./sequence/sequenceState";
import { sequencePlayerSlots } from "./sequence/SequenceTransport";
import { canRelease } from "./voiceLog";
import { nextText, shownLog, shownTime } from "./auditionView";

/** Start what the screen does while it shows; returns the stop. */
export function showPlaylistsScreen(): () => void {
  const stops = [
    followRoute(studioRouter().route),
    followGeneratorRoute(studioRouter().route),
    keymap.register({
      id: "playlists.trigger", keys: ["Space"], label: "Trigger / stop (release a held loop)", scope: { screen: "playlists" },
      run: () => {
        if (generatorTarget.peek()) return generatorSpace(); // ADR 0360: held Space gates the open generator
        const body = openBody.peek();
        if (!body) return false;
        if (body.type === "sequence") return sequenceSpace();
        if (auditioning.peek() && !frozen.peek()) {
          if (canRelease(body, loadPlaylist)) releaseAudition();
          else stopAudition();
        } else trigger();
      },
    }),
    keymap.register({ id: "playlists.stop", keys: ["Shift+Space"], label: "Stop the audition", scope: { screen: "playlists" }, run: () => (openBody.peek()?.type === "sequence" ? stopSequence() : stopAudition()) }),
    effect(() => {
      const body = openBody.value;
      const path = openPath.value;
      const log = shownLog();
      const cursor = logCursor.value;
      const busy = auditioning.value;
      const now = shownTime();
      const paused = !!frozen.value;
      if (!body || !path) return setPlayerSlots("playlists", null);
      const t = pathTarget(path);
      if (body.type === "sequence") return setPlayerSlots("playlists", sequencePlayerSlots(openName.value, `Sequence · ${t.file}`));
      setPlayerSlots("playlists", playlistPlayerSlots(
        { title: openName.value, art: playlistBadge(body.type, factsOf(body).axes).code, subtitle: typeSummary(body), busy, paused, release: canRelease(body, loadPlaylist), triggerOff: triggerOffReason(), next: nextText(), log, mark: triggerMark.value, cursor, now },
        { trigger, stop: stopAudition, release: releaseAudition, pause: pauseAudition, resume: resumeAudition, seek: (at) => (logCursor.value = at) },
      ));
    }),
  ];
  return () => {
    for (const stop of stops) stop();
    setPlayerSlots("playlists", null);
  };
}
