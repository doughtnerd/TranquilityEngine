// Background loading for the editor (ADR 0082). The code a project needs to open, and the code of
// the panels and dialogs the editor loads on demand (ADR 0083), is fetched while the editor waits:
// in the desktop app, while the hidden editor window waits for the Projects window to hand it a
// project; in the browser, while the start screen shows. A project opening also starts the engine's
// chunks at once, so they load while its scripts compile instead of after.
import { idlePrefetches } from "./sdk/contributions";
import { whenIdle } from "./widgets/lazy";

let engine: Promise<void> | null = null;

/**
 * Load the engine's lazily loaded chunks a project's first frame needs: the Babylon renderer, the
 * editor's gizmos, particles and the UI cascade (ADR 0423). Physics, navigation
 * and the script compiler load when a project uses them. Never throws (a real load reports it).
 */
export function prefetchEngine(): Promise<void> {
  engine ??= Promise.allSettled([
    import("../engine/render/babylon/BabylonRenderer"),
    import("../engine/render/babylon/editorViewport"),
    import("../engine/render/babylon/particles"),
    import("../engine/ui/host/hostSupport"),
  ]).then(() => {});
  return engine;
}

/**
 * Once the editor is idle: the engine's chunks, then the script compiler and what plugins ask for (ADR 0146:
 * the Physics plugin's core and its backends, which a project is likely to need).
 */
export function prefetchWhenIdle(): void {
  whenIdle(() => {
    void prefetchEngine().then(() =>
      whenIdle(() => {
        void Promise.allSettled([import("typescript"), ...idlePrefetches.list().map((p) => p.load())]);
      }),
    );
  });
}
