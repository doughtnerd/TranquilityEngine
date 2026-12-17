/**
 * The scene view's crowd overlay (ADR 0786 §4.10, T27): each Crowd's lanes while editing and in play, and in play each
 * agent marked by its tier (`crowdsView.ts`), in the theme's colours. Chosen in the Scene toolbar's Crowds popover;
 * per user, remembered. Lanes draw once their asset has loaded. Internal to the plugin.
 */
import { effect } from "@preact/signals";
import type { World } from "../../../engine/core/World";
import { addEditorOverlay, removeEditorOverlay, type EditorOverlay } from "../../../engine/editor";
import { Assets, normalizeAssetPath } from "../../../engine/scene/Assets";
import { editor, parseHex, persisted, theme, type ThemeTokens, type ViewportToolContribution } from "../../../editor/sdk";
import { runningCrowds } from "../runtime/crowdService";
import { Crowd } from "../runtime/Crowd";
import { parseCrowdLanes } from "../runtime/format";
import { agentTierSegments, CROWD_DEBUG_VIEWS, laneSegments, type CrowdDebugView, type LaneSegments } from "./crowdsView";

/** The scene view's crowd overlay. */
export const crowdDebugView = persisted<CrowdDebugView>("myco.crowds.debugView", "none", (v) => CROWD_DEBUG_VIEWS.includes(v as CrowdDebugView));

/** The theme token each tier's marks use (0 heroes … 4 impostors, then not drawn). */
export const TIER_TOKENS: readonly (keyof ThemeTokens)[] = ["accent2", "success", "accent", "warning", "link", "faint"];
export const TIER_NAMES = ["Heroes", "Skinned", "Skinned far", "Vertex-animated", "Impostor", "Not drawn"] as const;

const hexOf = (c: string): number => {
  const rgb = parseHex(c) ?? [255, 0, 255];
  return (rgb[0] << 16) | (rgb[1] << 8) | rgb[2];
};
const color = (tokens: ThemeTokens, key: keyof ThemeTokens): number => hexOf(String(tokens[key] ?? tokens.accent));

// Lanes by asset text: parsed again only when the asset changes.
const laneCache = new Map<string, { json: unknown; segments: LaneSegments }>();

function lanesOf(ref: string): LaneSegments | null {
  if (!ref) return null;
  let path: string;
  try {
    path = normalizeAssetPath(ref);
  } catch {
    return null;
  }
  if (!Assets.has(path)) return null;
  const json = Assets.get(path);
  const hit = laneCache.get(path);
  if (hit && hit.json === json) return hit.segments;
  const segments = laneSegments(parseCrowdLanes(json, path).value);
  laneCache.set(path, { json, segments });
  return segments;
}

/** The overlay for `world`'s crowds in `view` (agents only where crowds run). */
export function crowdsOverlay(world: World, view: CrowdDebugView, tokens: ThemeTokens): EditorOverlay {
  const out: EditorOverlay = { lines: [], handles: [], segments: [] };
  if (view === "none") return out;
  const segments = out.segments!;
  if (view === "lanes" || view === "both") {
    for (const c of world._componentsOfType(Crowd)) {
      const lanes = lanesOf(c.lanes);
      if (!lanes) continue;
      segments.push({ positions: lanes.walk, color: color(tokens, "accent") }, { positions: lanes.crossings, color: color(tokens, "warning") }, { positions: lanes.closed, color: color(tokens, "danger") });
    }
  }
  if (view === "tiers" || view === "both") {
    for (const { api } of runningCrowds(world)?.crowds.values() ?? []) {
      agentTierSegments(api.sim.agents).forEach((positions, t) => {
        if (positions.length) segments.push({ positions, color: color(tokens, TIER_TOKENS[t]!) });
      });
    }
  }
  return out;
}

const PLAY_ID = "myco.crowds.debug:play";

/** Installs the overlay in a scene view (and in each play World while playing). */
export const crowdsOverlayTool: ViewportToolContribution = {
  id: "myco.crowds.debug",
  install(view) {
    view.overlay(() => (editor.scene.peekPlayState() === "edit" ? crowdsOverlay(view.world, crowdDebugView.peek(), theme.peek()) : { lines: [], handles: [] }));
    let worlds: readonly World[] = [];
    const stop = effect(() => {
      for (const w of worlds) removeEditorOverlay(w, PLAY_ID);
      worlds = editor.scene.playWorlds;
      for (const w of worlds) addEditorOverlay(w, PLAY_ID, () => crowdsOverlay(w, crowdDebugView.peek(), theme.peek()));
    });
    return () => {
      stop();
      for (const w of worlds) removeEditorOverlay(w, PLAY_ID);
      worlds = [];
    };
  },
};
