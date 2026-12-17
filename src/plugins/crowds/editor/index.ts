// The Crowds plugin's editor half (ADR 0786 §4, T27): the `crowdset` asset kind (New Crowd Set, its Inspector with Bake
// crowd), the `crowdlanes` kind, the bake's files (`crowdclips`, `crowdvat`, `crowdimpostor`), the scene view's crowd
// overlay with its Scene toolbar popover, and the Play Stats panel's Crowds table.
import type { AssetFormat, EditorPlugin } from "../../../editor/sdk";
import { crowdsManifest } from "../manifest";
import { emptyCrowdLanes, emptyCrowdSet, formatCrowdLanes, formatCrowdSet, parseCrowdLanes, parseCrowdSet } from "../runtime/format";
import type { CrowdLanesAsset, CrowdSet } from "../runtime/types";
import { crowdTableRows } from "./crowdStats";
import { crowdsOverlayTool } from "./crowdsOverlay";

/** Three figures, stroked in a 24×24 box. */
const CROWD_ICON = "M12 7a2 2 0 1 0 0-.01M6 9a2 2 0 1 0 0-.01M18 9a2 2 0 1 0 0-.01M9 20v-6a3 3 0 0 1 6 0v6M3 20v-4a3 3 0 0 1 4-2.8M21 20v-4a3 3 0 0 0-4-2.8";
/** Two lanes meeting. */
const LANES_ICON = "M4 20L10 4M20 20L14 4M12 7v2M12 12v2M12 17v2";
const crowdSetFormat: AssetFormat<CrowdSet> = { parse: (raw, path) => parseCrowdSet(raw, path), format: formatCrowdSet, empty: emptyCrowdSet };
const crowdLanesFormat: AssetFormat<CrowdLanesAsset> = { parse: (raw, path) => parseCrowdLanes(raw, path), format: formatCrowdLanes, empty: emptyCrowdLanes };

/** A page with a film strip: a bake's file. */
const BAKE_ICON = "M7 3h7l5 5v13H7zM14 3v5h5M10 12h6v6h-6z";

export const crowdsEditorPlugin: EditorPlugin = {
  manifest: crowdsManifest,
  activate(context) {
    context.registerAssetKind({
      id: "crowdset",
      extensions: [".crowdset.json"],
      label: "Crowd Set",
      icon: CROWD_ICON,
      format: crowdSetFormat,
      folder: "crowds",
      inspector: () => import("./CrowdSetInspector").then((m) => m.CrowdSetInspector),
      create: { label: "New Crowd Set", category: "Animation", what: "crowd sets" },
      referencedAs: ["crowdset"],
    });
    context.registerAssetKind({
      id: "crowdlanes",
      extensions: [".crowdlanes.json"],
      label: "Crowd Lanes",
      icon: LANES_ICON,
      format: crowdLanesFormat,
      folder: "crowds",
      create: { label: "New Crowd Lanes", category: "Animation", what: "crowd lanes" },
      referencedAs: ["crowdlanes"],
    });
    // Written only by Bake crowd, beside the model.
    for (const [id, ext, label] of [["crowdclips", ".crowdclips", "Crowd Clips"], ["crowdvat", ".crowdvat", "Crowd Vertex Animation"], ["crowdimpostor", ".crowdimpostor", "Crowd Impostor"]] as const) {
      context.registerAssetKind({ id, extensions: [ext], label, icon: BAKE_ICON });
    }
    context.registerViewportTool(crowdsOverlayTool);
    context.registerSceneToolbarItem({
      id: "myco.crowds.overlay",
      label: "Crowd overlay",
      buttonText: "Crowds",
      buttonClass: "crowd-overlay",
      title: "Draw crowd lanes, and agents by tier while playing",
      view: () => import("./CrowdsOverlayForm").then((m) => m.CrowdsOverlayForm),
    });
    context.registerPlayStatsTable({ id: "myco.crowds.stats", title: "Crowds", rows: (world) => crowdTableRows(world) });
  },
};
