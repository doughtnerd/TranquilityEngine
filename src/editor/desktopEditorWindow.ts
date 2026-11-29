// The desktop editor window's side of the Projects window (ADR 0059): it starts hidden, opens the
// project the Projects window hands it and shows itself, and when its project closes it hides and
// shows the Projects window again.
import { effect } from "@preact/signals";
import { openPickedProject } from "./editorOpening";
import { sceneViewStarted } from "./session";
import { currentProject } from "./state";
import { tauriBus } from "./eventBus";
import { serveProjectsWindow, showProjectsWindow } from "./launcher/handoff";

export async function serveDesktopProjectsWindow(): Promise<void> {
  const [bus, { getCurrentWindow, Window }] = await Promise.all([tauriBus(), import("@tauri-apps/api/window")]);
  const window = getCurrentWindow();
  // The Projects window creates this one once it shows (ADR 0082); if it was closed while this was
  // being created, nothing would ever show this window, so the app ends here instead.
  if (!(await Window.getByLabel("projects"))) {
    await window.destroy();
    return;
  }
  serveProjectsWindow(bus, async (request) => {
    const outcome = await openPickedProject(request);
    // A refusal goes back in this window's words; the Projects window shows it as they are (ADR 0318).
    if (outcome.kind === "refused") throw new Error(outcome.reason.text);
    if (outcome.kind === "cancelled") throw new Error("The project didn't open.");
    await sceneViewStarted(); // show the scene view drawn (ADR 0082)
    await window.show();
    await window.setFocus();
  });
  let open = currentProject.peek() !== null;
  effect(() => {
    const now = currentProject.value !== null;
    if (open && !now) void window.hide().then(() => showProjectsWindow(bus));
    open = now;
  });
}
