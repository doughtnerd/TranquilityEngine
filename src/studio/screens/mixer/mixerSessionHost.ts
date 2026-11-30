// The Mixer screen's one session over the open project's `audio.json` (ADR 0344, 0341 "The shell", 0562): made here with
// the real confirm dialog, toasts, status bar, project-wide renames, the Studio's runtime (`mixerRuntime.ts`), the
// replay store, the per-user preferences (`mixerPins.ts`), and the route's bus selection. The panels ask for it.
import { effect } from "@preact/signals";
import type { AssetDocument } from "../../../editor/assetDocuments";
import { confirmInEditor } from "../../../editor/confirm";
import { persisted } from "../../../editor/preferences";
import { editProjectFiles, projectFileUsers } from "../../../editor/projectFileEdits";
import { status } from "../../../editor/state";
import { AUDIO_PROJECT_FILE, type AudioProject } from "../../../engine/audio/project/types";
import { studioBuild } from "../../debugLink/studioLink";
import { audioProject } from "../../shell/audioProject";
import { replayStore } from "../../shell/replay";
import { studioRouter, toasts } from "../../shell/studioServices";
import { openMixDocument } from "./mixerDocument";
import { projectPins } from "./mixerPins";
import { auditionSnapshot, liveMixHost, readBus, readLoudness, resetLoudness, setLoudnessTarget, setRuntimeParameter } from "./mixerRuntime";
import { createMixerSession, type MixerSession } from "./mixerScreen";
import { recordedBus } from "./recordedBus";
import { createRemoteMix } from "./remoteMix";
import { busRenameEdit } from "./renameReferences";

/** Per user: whether the live board is open, and List or Strips. */
const prefs = {
  boardOpen: persisted<boolean>("myco.studio.mixer.board", false),
  view: persisted<"list" | "strips">("myco.studio.mixer.view", "list"),
};
/** Per user and project (its folder, else its name): the live board's pins, which name that project's buses. */
const pinsByProject = persisted<Record<string, string[]>>("myco.studio.mixer.pinsByProject", {});

const report = (kind: "info" | "error", text: string) => void (status.value = { kind, text });

let cached: { doc: AssetDocument<AudioProject>; session: MixerSession; stop: () => void } | null = null;

function drop(): void {
  if (!cached) return;
  cached.stop();
  cached.session.dispose();
  cached = null;
}

/** The session for the open project's `audio.json` (one per document; a new project makes a new one), null with none. */
export function mixerSession(): MixerSession | null {
  const project = audioProject.value;
  const doc = openMixDocument(project);
  if (!doc || !project) {
    drop();
    return null;
  }
  if (cached?.doc === doc) return cached.session;
  drop();
  const pinned = projectPins(pinsByProject, project.root ?? project.name);
  const session = createMixerSession({
    doc,
    path: AUDIO_PROJECT_FILE,
    confirm: (q) => confirmInEditor(q).then((r) => r.ok),
    toast: (t) => void toasts.show(t),
    report,
    usersOf: (name) => projectFileUsers(project, busRenameEdit(name, `${name}\u0000`)),
    renameOutside: (from, to) => editProjectFiles(project, busRenameEdit(from, to), `Rename bus ${from} to ${to}`),
    live: liveMixHost,
    remote: createRemoteMix({ build: () => studioBuild.peek(), report }),
    readBus,
    recordedBus,
    readLoudness,
    setParameter: setRuntimeParameter,
    auditionSnapshot,
    setLoudnessTarget,
    resetLoudness,
    takeReplay: () => {
      const store = replayStore();
      const open = store.open.value;
      return open ? { take: open.path, duration: open.take.duration, time: store.time.value, playing: store.playing.value } : null;
    },
    sessionLive: () => replayStore().playing.value,
    openFile: (path) => studioRouter().open({ screen: "playlists", asset: path }),
    prefs: { ...prefs, pins: pinned.pins },
  });
  // The route's selection (a hand-off from Playlists, "#/mixer?select=Music") picks the bus.
  let stop = pinned.stop;
  try {
    const stopSelect = effect(() => {
      const r = studioRouter().route.value;
      if (r.screen === "mixer" && r.select) session.select(r.select);
    });
    stop = () => { stopSelect(); pinned.stop(); };
  } catch {
    // no router (a story)
  }
  cached = { doc, session, stop };
  return session;
}
