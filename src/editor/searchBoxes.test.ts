// Every search box in the editor matches the same way (ADR 0620, 0621): case and accents fold away, and every word
// typed must appear somewhere in the item, in any order.
import { describe, expect, it } from "vitest";
import { shownShortcuts } from "./widgets/shortcutListModel";
import { searchFolders } from "./widgets/moveToModel";
import { searchRows } from "./ui/appProjects/appProjectsLogic";
import { findInGraph } from "./graph/graphFind";

describe("the editor's search boxes share one rule (ADR 0621)", () => {
  it("the shortcuts list folds accents and takes words in any order across label, group and keys", () => {
    const groups = [{ title: "Mixer", entries: [{ label: "Ouvrir l'écran", keys: ["Mod+3"] }, { label: "Close", keys: ["Esc"] }] }];
    expect(shownShortcuts(groups, "ECRAN", false).flatMap((g) => g.entries.map((e) => e.label))).toEqual(["Ouvrir l'écran"]);
    expect(shownShortcuts(groups, "close mixer", false).flatMap((g) => g.entries.map((e) => e.label))).toEqual(["Close"]);
    expect(shownShortcuts(groups, "  ", false)[0]!.entries).toHaveLength(2);
  });

  it("Move to folds accents and matches words anywhere in a folder's path, keeping the top level", () => {
    expect(searchFolders(["Música/Bajo", "sfx"], "musica bajo")).toEqual(["", "Música/Bajo"]);
    expect(searchFolders(["Música/Bajo", "sfx"], "bajo música")).toEqual(["", "Música/Bajo"]);
  });

  it("the Projects window's search folds accents", () => {
    const rows = [{ name: "Café", where: "/home/me/Café" }, { name: "Tea", where: "/home/me/tea" }];
    expect(searchRows(rows, "cafe", (r) => r)).toEqual([rows[0]]);
  });

  it("find in a graph folds accents", () => {
    const items = [{ id: "a", label: "Échelle", fields: [["title", "Échelle"]] as const }];
    expect(findInGraph(items, [], [], "echelle").map((m) => m.id)).toEqual(["a"]);
  });
});
