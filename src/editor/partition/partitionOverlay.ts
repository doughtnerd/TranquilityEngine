/**
 * The scene view's partition debug views (ADR 0786 §1.8, T26): cell borders (by level while editing, by streaming
 * state in play Worlds) and HLOD borders by layer, as editor overlay lines in the theme's colours. Chosen in the
 * Partition popover of the scene toolbar; per user, remembered. While editing it draws the open scene's last build;
 * in play it draws each play World's streamed partition. Internal to the editor.
 */
import { effect } from "@preact/signals";
import type { World } from "../../engine/core/World";
import { addEditorOverlay, liveWorlds, removeEditorOverlay, type EditorOverlay } from "../../engine/editor";
import { partitionWorld } from "../../engine/scene/partition/runtime";
import type { PartitionManifest } from "../../engine/scene/partition/types";
import { parseHex } from "../colorMath";
import type { ViewportToolContribution } from "../contributions";
import { persisted } from "../preferences";
import { openScene, playing, playState } from "../state";
import { theme, type ThemeTokens } from "../theme";
import { sceneBuilds } from "./partitionBuilds";
import { partitionLines, type PartitionDebugView } from "./partitionView";

const VIEWS: readonly PartitionDebugView[] = ["none", "cells", "hlod"];

/** The scene view's partition debug view. */
export const partitionDebugView = persisted<PartitionDebugView>("myco.editor.partitionDebugView", "none", (v) => VIEWS.includes(v as PartitionDebugView));

const hexOf = (c: string): number => {
  const rgb = parseHex(c) ?? [255, 0, 255];
  return (rgb[0] << 16) | (rgb[1] << 8) | rgb[2];
};

/** The overlay for `manifest` in `view`, states from `states` (play) or none (editing). */
export function partitionOverlay(manifest: PartitionManifest | null, view: PartitionDebugView, states: ((cell: number) => number) | null, tokens: ThemeTokens): EditorOverlay {
  if (!manifest) return { lines: [], handles: [] };
  const lines = partitionLines(manifest, view, states).map((l) => ({ points: l.points, closed: true, color: hexOf(String(tokens[l.token as keyof ThemeTokens] ?? tokens.accent)) }));
  return { lines, handles: [] };
}

const PLAY_ID = "myco.partition.debug:play";

/** Installs the debug views in a scene view (and in each play World while playing). */
export const partitionOverlayTool: ViewportToolContribution = {
  id: "myco.partition.debug",
  install(view) {
    view.overlay(() => {
      const scene = openScene.peek();
      const build = scene ? sceneBuilds.peek().get(scene.path) : undefined;
      return playState.peek() === "edit" ? partitionOverlay(build?.manifest ?? null, partitionDebugView.peek(), null, theme.peek()) : { lines: [], handles: [] };
    });
    let worlds: readonly World[] = [];
    const stop = effect(() => {
      for (const w of worlds) removeEditorOverlay(w, PLAY_ID);
      const session = playing.value;
      worlds = session ? liveWorlds(session.engine) : [];
      for (const w of worlds)
        addEditorOverlay(w, PLAY_ID, () => {
          const runtime = partitionWorld(w).runtime;
          return partitionOverlay(runtime?.manifest ?? null, partitionDebugView.peek(), runtime ? (i) => runtime.service.cellState(i) : null, theme.peek());
        });
    });
    return () => {
      stop();
      for (const w of worlds) removeEditorOverlay(w, PLAY_ID);
      worlds = [];
    };
  },
};
