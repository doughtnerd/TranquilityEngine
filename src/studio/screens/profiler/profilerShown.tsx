// What the Profiler screen does while it shows (ADR 0348, 0557; as `take/takeScreenShown.tsx`): opening the capture the
// route names (and the Take screen's take of it), the cursor keys (← → step, Shift+← → markers) and the player bar's
// slots (the capture playing, its transport and Record, the status line).
import { effect, signal } from "@preact/signals";
import { currentProject, docVersion } from "../../../editor/state";
import { buildSession, takeOnShow } from "../../runtime/buildSession";
import { keymap, setPlayerSlots, studioRouter } from "../../shell/studioServices";
import { takeScreen } from "../take/takeScreen";
import { recorderStatus } from "./captureRecorder";
import { isCapturePath } from "./captureTree";
import { CURSOR_KEYS } from "./cursorKeys";
import { profilerRecorder, profilerStore } from "./profilerScreen";
import { ProfilerTransport } from "./ProfilerTransport";
import { buildFollowStatus } from "./remoteLiveHost";
import { clockText } from "./timelineGeometry";

/** Bumped twice a second while recording, so the player bar's elapsed time moves. */
const tick = signal(0);

/** Start what the screen does while it shows; returns what stops it. */
export function showProfilerScreen(): () => void {
  const store = profilerStore();
  const timer = setInterval(() => {
    if (profilerRecorder().recording) tick.value++;
  }, 500);
  const stops = [
    () => clearInterval(timer),
    // The route names the capture to open (a click in Captures, a hand-off, a reload).
    effect(() => {
      void docVersion.value;
      const asset = studioRouter().route.value.asset;
      if (!asset || !isCapturePath(asset) || !currentProject.value?.files.includes(asset)) return;
      // While a build is connected both screens are live (ADR 0408): a saved recording waits, and opens once it leaves.
      if (takeOnShow.value.kind === "live") return;
      void store.openPath(asset);
      // One recording for both screens: the Take screen opens it too (or says it has no take data).
      void takeScreen().openPath(asset);
    }),
    ...CURSOR_KEYS.map((k) => keymap.register({ id: `profiler.${k.action}`, keys: k.keys, label: k.label, scope: { screen: "profiler" }, run: () => store.key(k.action) })),
    effect(() => {
      const s = store.state.value;
      const data = store.data.value;
      const rec = profilerRecorder().state.value;
      const follow = buildSession.value?.follow;
      const followed = follow ? buildFollowStatus(follow.state.value, follow.build.name) : null;
      void tick.value;
      const live = s.kind === "open" && s.origin === "live";
      setPlayerSlots("profiler", {
        nowPlaying: s.kind === "open" ? { art: "CAP", title: s.title, subtitle: `${s.replayOf ? "Replay capture" : "Capture"} · ${clockText(data?.duration ?? 0)}${live ? " · live" : ""}` } : null,
        transport: <ProfilerTransport />,
        status: followed ?? recorderStatus(rec, profilerRecorder().seconds, profilerRecorder().replayOf) ?? (s.kind === "open" && data ? `Cursor ${clockText(store.cursor.value)}` : undefined),
      });
    }),
  ];
  return () => {
    for (const stop of stops) stop();
    setPlayerSlots("profiler", null);
    profilerRecorder().dispose();
  };
}
