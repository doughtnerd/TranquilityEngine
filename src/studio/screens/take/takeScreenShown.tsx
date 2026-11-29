// What the Take screen does while it shows (ADR 0530, 0348; as `playlists/screenShown.ts`): opening the take the route
// names, the keys (Space, Home, M, Delete, Escape) and the player bar's slots (the take, its transport and scrub).
import { effect } from "@preact/signals";
import { currentProject, docVersion } from "../../../editor/state";
import { takeOnShow } from "../../runtime/buildSession";
import { replayStore } from "../../shell/replay";
import { keymap, setPlayerSlots, studioRouter } from "../../shell/studioServices";
import { ReplayTransport, TakeScrub } from "./ReplayTransport";
import { addMarkerAt, deleteSelectedNote, goToStart } from "./takeActions";
import { isTakePath } from "./takeFiles";
import { takeScreen } from "./takeScreen";

/** Start what the screen does while it shows; returns what stops it. */
export function showTakeScreen(): () => void {
  const store = takeScreen();
  const replay = replayStore();
  const scope = { screen: "take" as const };
  let slotsKey = "";
  const keys: [string, string[], string, () => boolean | void][] = [
    ["play", ["Space"], "Replay or pause the take", () => (replay.open.peek() ? replay.toggle() : false)],
    ["start", ["Home"], "Go to the start (of the loop)", () => (replay.open.peek() ? goToStart() : false)],
    ["marker", ["M"], "Add a note marker at the playhead", () => (replay.open.peek() ? addMarkerAt(replay.time.peek()) : false)],
    ["delete", ["Delete", "Backspace"], "Delete the selected note", deleteSelectedNote],
    ["deselect", ["Escape"], "Clear the selection", () => (store.selected.peek() ? ((store.selected.value = null), true) : false)],
  ];
  const stops = [
    ...keys.map(([id, combos, label, run]) => keymap.register({ id: `take.${id}`, keys: combos, label, scope, run })),
    // The route names the take to open (a click in Takes, a hand-off, a reload).
    effect(() => {
      void docVersion.value;
      const asset = studioRouter().route.value.asset;
      // While a build is connected the timeline is live (ADR 0408): the routed take waits, and opens once it leaves.
      if (takeOnShow.value.kind === "live") return;
      store.follow(asset, !!asset && isTakePath(asset) && !!currentProject.value?.files.includes(asset));
    }),
    effect(() => {
      const open = replay.open.value;
      const note = open?.replay.note.value;
      const playing = open?.replay.playing.value;
      // The transport and scrub follow the replay themselves; the slots change only when their words do.
      // The status bar shows the playhead itself (`playhead`), so the slots don't change as the time does.
      const key = `${open?.path}|${open?.title}|${note}|${playing}`;
      if (key === slotsKey) return;
      slotsKey = key;
      setPlayerSlots("take", {
        nowPlaying: open ? { art: "TAKE", title: open.title, subtitle: `Recorded take · ${open.take.duration.toFixed(1)} s` } : null,
        transport: <ReplayTransport />,
        scrub: open ? <TakeScrub /> : undefined,
        status: note ?? (open ? (playing ? "Replaying the take" : "Replay, or edit and hear it against the take") : undefined),
        playhead: open ? replay.time : null,
        replay: null,
      });
    }),
  ];
  return () => {
    for (const stop of stops) stop();
    setPlayerSlots("take", null);
  };
}
