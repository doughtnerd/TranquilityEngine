import { describe, expect, it } from "vitest";
import { registerBuiltinPanels } from "../ui/panels.builtin";
import { registeredPanels } from "./registeredPanels";
import { panelCatalog, type PanelCatalog, type PanelFacts } from "./catalog";
import {
  HEADER_HEIGHT,
  activatePanel as activateRaw,
  addPanel,
  closePanel,
  canCollapse,
  computeGeometry,
  fitTabs,
  defaultLayout as defaultRaw,
  hitTest,
  detachPanel,
  instancesOf,
  instanceTitle,
  openTypes,
  typeOf,
  movePanel,
  parseLayout as parseRaw,
  resizeDock,
  resizeSplit,
  toggleDock,
  type Layout,
  type PanelId,
} from "./model";

// The model takes the panel catalog as a value (ADR 0182): these tests pass the editor's built-in panels
// (the real contributions) and the facts of the plugin panels they need, as the plugins register them.
type Entry = PanelFacts & { id: PanelId };
const PARTICLE_GRAPH: Entry = { id: "particlegraph", title: "Particle Graph", beside: "scene", owner: { plugin: "myco.particles", pluginTitle: "Particles" } };
const SHADER_GRAPH: Entry = { id: "shadergraph", title: "Shader Graph", beside: "scene", owner: { plugin: "myco.materials", pluginTitle: "Materials" } };
const TILE_PALETTE: Entry = { id: "tilepalette", title: "Tile Palette", beside: "code", owner: { plugin: "myco.tilemaps", pluginTitle: "Tilemaps" } };
const SKY: Entry = { id: "sky", title: "Sky", beside: "particlegraph", onDemand: true, owner: { plugin: "myco.sky", pluginTitle: "Sky" } };
registerBuiltinPanels(); // as the editor does at boot
const BUILTIN = registeredPanels();
/** The built-in panels, then `extra` in registration order. */
const catalogOf = (...extra: Entry[]): PanelCatalog => new Map([...BUILTIN, ...panelCatalog(extra, (id) => extra.find((e) => e.id === id)?.owner)]);
/** The Particles, Materials and Tilemaps plugins' panels registered, as most tests have them. */
const editor = catalogOf(PARTICLE_GRAPH, SHADER_GRAPH, TILE_PALETTE);

/**
 * Layouts with each instance's id renamed to its type (where a type is open once), so tests read
 * "hierarchy" rather than a UUID; the model treats ids as opaque, so moves work on these names too.
 */
function named(l: Layout): Layout {
  const count = new Map<string, number>();
  for (const i of Object.values(l.instances)) count.set(i.type, (count.get(i.type) ?? 0) + 1);
  const rename = (id: string) => (count.get(typeOf(l, id)) === 1 ? typeOf(l, id) : id);
  const out = structuredClone(l);
  for (const d of out.docks) for (const g of d.groups) {
    g.panels = g.panels.map(rename);
    g.active = rename(g.active);
  }
  out.instances = Object.fromEntries(Object.entries(l.instances).map(([id, i]) => [rename(id), i]));
  return out;
}
const defaultLayout = (c = editor) => named(defaultRaw(c));
const parseLayout = (v: unknown, c = editor) => {
  const r = parseRaw(v, c);
  return r && named(r);
};
const activatePanel = (l: Layout, p: string, c = editor) => {
  const r = activateRaw(l, p, c);
  return r === l ? l : named(r);
};

const bounds = { x: 0, y: 0, w: 1200, h: 800 };
const sides = (l: Layout) => l.docks.map((d) => `${d.side}:${d.groups.map((g) => g.panels.join("+")).join("|")}`);
const where = (l: Layout, p: PanelId) => l.docks.find((d) => d.groups.some((g) => g.panels.includes(p)))!;

describe("default layout", () => {
  it("puts Assets (with the Code tab) full width at the bottom, Hierarchy left, Inspector right, the scene filling the middle", () => {
    const geo = computeGeometry(defaultLayout(), bounds);
    const [bottom, left, right, main] = geo.docks;
    expect(bottom.rect).toEqual({ x: 0, y: 800 - 190, w: 1200, h: 190 }); // outermost: full width
    expect(left.rect.h).toBe(800 - 190); // inside the bottom dock
    expect(right.rect.x + right.rect.w).toBe(1200);
    expect(main.groups[0].group.panels).toEqual(["scene", "shadergraph", "particlegraph"]);
    expect(main.rect).toEqual({ x: 240, y: 0, w: 1200 - 240 - 300, h: 610 });
    expect(geo.fill).toEqual(main.rect);
    expect(main.handle).toBeNull(); // the filling dock has no size to drag
  });

  it("places a registered panel after its neighbour, and leaves it out when its plugin isn't active", () => {
    const scene = (l: Layout) => l.docks.flatMap((d) => d.groups).find((g) => g.panels.includes("scene"))!.panels;
    expect(scene(defaultLayout())).toEqual(["scene", "shadergraph", "particlegraph"]);
    expect(scene(defaultLayout(catalogOf(PARTICLE_GRAPH, TILE_PALETTE)))).toEqual(["scene", "particlegraph"]); // Materials off
  });

  it("restores a saved layout's Shader Graph tab, and keeps it as unavailable while the Materials plugin is off", () => {
    const saved = JSON.parse(JSON.stringify(movePanel(defaultLayout(), "shadergraph", { kind: "tab", group: "hierarchy" }))) as Layout;
    expect(where(parseLayout(saved)!, "shadergraph").side).toBe("left");
    expect(where(parseLayout(saved)!, "shadergraph").groups[0]!.panels).toEqual(["hierarchy", "shadergraph"]);
    // While the plugin is off it stays where it was, as an unavailable panel that remembers its title and plugin (ADR 0174).
    const off = parseLayout(saved, catalogOf(PARTICLE_GRAPH, TILE_PALETTE))!;
    expect(where(off, "shadergraph").groups[0]!.panels).toEqual(["hierarchy", "shadergraph"]);
    expect(off.panelInfo.shadergraph).toEqual({ title: "Shader Graph", plugin: "myco.materials", pluginTitle: "Materials" });
  });
});

describe("moving panels", () => {
  it("to the outer edge: a new outermost dock that claims the full height", () => {
    const l = movePanel(defaultLayout(), "inspector", { kind: "edge", side: "left", placement: "outer" });
    expect(sides(l)).toEqual(["left:inspector", "bottom:assets+code+tilepalette", "left:hierarchy", "right:history+worlds+network+project", "left:scene+shadergraph+particlegraph"]); // History stays on the right
    const geo = computeGeometry(l, bounds);
    expect(geo.docks[0].rect).toEqual({ x: 0, y: 0, w: 240, h: 800 });
    expect(geo.docks[1].rect.x).toBe(240); // the bottom dock now starts right of it
  });

  it("to the filling dock's edge: a new dock just outside it", () => {
    const l = movePanel(defaultLayout(), "assets", { kind: "edge", side: "right", placement: "inner" });
    expect(sides(l)).toEqual(["bottom:code+tilepalette", "left:hierarchy", "right:inspector+history+worlds+network+project", "right:assets", "left:scene+shadergraph+particlegraph"]);
    const geo = computeGeometry(l, bounds);
    expect(geo.docks[3].rect.h).toBe(610); // inside the bottom dock, which still holds Code
    expect(geo.fill.x + geo.fill.w).toBe(geo.docks[3].rect.x); // the scene still fills the rest
  });

  it("into a dock: splits it evenly at the drop position", () => {
    let l = resizeSplit(movePanel(defaultLayout(), "assets", { kind: "split", dock: "left", index: 0 }), "left", 0, 0.3);
    expect(sides(l)).toEqual(["bottom:code+tilepalette", "left:assets|hierarchy", "right:inspector+history+worlds+network+project", "left:scene+shadergraph+particlegraph"]);
    l = movePanel(l, "inspector", { kind: "split", dock: "left", index: 1 });
    expect(sides(l)).toEqual(["bottom:code+tilepalette", "left:assets|inspector|hierarchy", "right:history+worlds+network+project", "left:scene+shadergraph+particlegraph"]);
    expect(where(l, "assets").fractions).toEqual([1 / 3, 1 / 3, 1 / 3]); // uniform again after the drop
  });

  it("onto another panel's header: joins it as the active tab", () => {
    const l = movePanel(defaultLayout(), "inspector", { kind: "tab", group: "hierarchy" });
    expect(sides(l)).toEqual(["bottom:assets+code+tilepalette", "left:hierarchy+inspector", "right:history+worlds+network+project", "left:scene+shadergraph+particlegraph"]);
    expect(where(l, "inspector").groups[0].active).toBe("inspector");
  });

  it("returns the same layout for moves that change nothing or have no target", () => {
    const l = defaultLayout();
    expect(movePanel(l, "hierarchy", { kind: "split", dock: "left", index: 0 })).toBe(l);
    expect(movePanel(l, "hierarchy", { kind: "split", dock: "left", index: 1 })).toBe(l);
    expect(movePanel(l, "hierarchy", { kind: "tab", group: "nope" })).toBe(l);
    expect(movePanel(l, "hierarchy", { kind: "split", dock: "nope", index: 0 })).toBe(l);
  });

  it("taking the last tab out of a group keeps the other tab active", () => {
    const tabbed = movePanel(defaultLayout(), "inspector", { kind: "tab", group: "hierarchy" });
    const l = movePanel(tabbed, "inspector", { kind: "edge", side: "right", placement: "inner" });
    expect(where(l, "hierarchy").groups[0]).toMatchObject({ panels: ["hierarchy"], active: "hierarchy" });
  });
});

describe("reordering a group's tabs (ADR 0381)", () => {
  const tabs = (l: Layout, group: string) => l.docks.flatMap((d) => d.groups).find((g) => g.id === group)!;

  it("moves a tab to a slot in its own group's order, showing it", () => {
    const l = defaultLayout(); // assets group: assets, code, tilepalette
    expect(tabs(movePanel(l, "tilepalette", { kind: "tab", group: "assets", index: 0 }), "assets")).toMatchObject({ panels: ["tilepalette", "assets", "code"], active: "tilepalette" });
    expect(tabs(movePanel(l, "assets", { kind: "tab", group: "assets", index: 2 }), "assets").panels).toEqual(["code", "assets", "tilepalette"]); // before tilepalette
    expect(tabs(movePanel(l, "assets", { kind: "tab", group: "assets", index: 3 }), "assets").panels).toEqual(["code", "tilepalette", "assets"]); // after the last
  });

  it("returns the same layout when the tab would stay where it is", () => {
    const l = defaultLayout();
    expect(movePanel(l, "code", { kind: "tab", group: "assets", index: 1 })).toBe(l); // before itself
    expect(movePanel(l, "code", { kind: "tab", group: "assets", index: 2 })).toBe(l); // after itself
  });

  it("joins another group at a slot, clamping one past the end", () => {
    const l = defaultLayout();
    expect(tabs(movePanel(l, "hierarchy", { kind: "tab", group: "assets", index: 1 }), "assets").panels).toEqual(["assets", "hierarchy", "code", "tilepalette"]);
    expect(tabs(movePanel(l, "hierarchy", { kind: "tab", group: "assets", index: 99 }), "assets").panels).toEqual(["assets", "code", "tilepalette", "hierarchy"]);
  });

  it("survives saving: the new order is in the layout read back", () => {
    const l = movePanel(defaultLayout(), "tilepalette", { kind: "tab", group: "assets", index: 0 });
    expect(tabs(parseLayout(JSON.parse(JSON.stringify(l)))!, "assets").panels).toEqual(["tilepalette", "assets", "code"]);
  });
});

describe("the scene view as a panel", () => {
  it("can join another group as a tab; the next dock in then fills the middle", () => {
    const l = movePanel(movePanel(movePanel(defaultLayout(), "shadergraph", { kind: "tab", group: "assets" }), "particlegraph", { kind: "tab", group: "assets" }), "scene", { kind: "tab", group: "assets" });
    expect(sides(l)).toEqual(["bottom:assets+code+tilepalette+shadergraph+particlegraph+scene", "left:hierarchy", "right:inspector+history+worlds+network+project"]);
    const geo = computeGeometry(l, bounds);
    expect(geo.fill).toEqual(geo.docks[2].rect); // the Inspector's dock takes the rest
    expect(geo.fill).toEqual({ x: 240, y: 0, w: 960, h: 610 });
  });

  it("other panels can be dropped into its dock, splitting it", () => {
    const l = movePanel(defaultLayout(), "code", { kind: "split", dock: "main", index: 1 });
    expect(sides(l).at(-1)).toBe("left:scene+shadergraph+particlegraph|code");
  });
});

describe("resizing", () => {
  it("clamps docks so the filling dock keeps its minimum size", () => {
    const l = resizeDock(defaultLayout(), "left", 5000);
    const geo = computeGeometry(l, bounds);
    expect(geo.fill.w).toBeGreaterThanOrEqual(200 - 1); // the scene view keeps its 200 px minimum
    expect(l.docks[1].size).toBe(5000); // stored as asked, drawn clamped
  });

  it("moves a split between groups, keeping both above the minimum", () => {
    const l = movePanel(defaultLayout(), "assets", { kind: "split", dock: "left", index: 1 });
    const r = resizeSplit(l, "left", 0, 0.9);
    expect(where(r, "assets").fractions[1]).toBeCloseTo(0.1); // the smallest share a group keeps
  });
});

describe("hit testing a drag", () => {
  const l = defaultLayout();
  const geo = computeGeometry(l, bounds);

  it("over another group's header targets tabs; over its own header nothing", () => {
    const h = geo.docks[1].groups[0].header;
    expect(hitTest(l, geo, "inspector", h.x + 20, h.y + HEADER_HEIGHT / 2)?.target).toEqual({ kind: "tab", group: "hierarchy" });
    expect(hitTest(l, geo, "hierarchy", h.x + 20, h.y + HEADER_HEIGHT / 2)).toBeNull();
  });

  it("at the window's outer edges targets new outermost docks", () => {
    expect(hitTest(l, geo, "inspector", 5, 300)?.target).toEqual({ kind: "edge", side: "left", placement: "outer" });
    expect(hitTest(l, geo, "hierarchy", 1195, 300)?.target).toEqual({ kind: "edge", side: "right", placement: "outer" });
    expect(hitTest(l, geo, "inspector", 600, 795)?.target).toEqual({ kind: "edge", side: "bottom", placement: "outer" });
    expect(hitTest(l, geo, "inspector", 5, 300)!.preview).toMatchObject({ x: 0, y: 0, h: 800 });
  });

  it("at the filling dock's edges targets new docks beside it; its middle splits it", () => {
    const c = geo.fill;
    expect(hitTest(l, geo, "assets", c.x + 5, 200)?.target).toEqual({ kind: "edge", side: "left", placement: "inner" });
    expect(hitTest(l, geo, "hierarchy", c.x + c.w / 2, c.y + c.h - 5)?.target).toEqual({ kind: "edge", side: "bottom", placement: "inner" });
    expect(hitTest(l, geo, "inspector", c.x + c.w / 2, c.y + c.h * 0.75)?.target).toEqual({ kind: "split", dock: "main", index: 1 });
    const solo = movePanel(movePanel(l, "shadergraph", { kind: "tab", group: "assets" }), "particlegraph", { kind: "tab", group: "assets" });
    expect(hitTest(solo, computeGeometry(solo, bounds), "scene", c.x + c.w / 2, c.y + c.h / 2)).toBeNull(); // the scene over itself, alone in its dock
    expect(hitTest(l, geo, "inspector", -10, 300)).toBeNull(); // outside the layout
  });

  it("inside a dock targets a split before or after the group under the pointer", () => {
    const left = geo.docks[1].rect;
    const x = left.x + 28 + 20; // past the 28 px edge band
    expect(hitTest(l, geo, "inspector", x, left.y + left.h * 0.25)?.target).toEqual({ kind: "split", dock: "left", index: 0 });
    const lower = hitTest(l, geo, "inspector", x, left.y + left.h * 0.75)!;
    expect(lower.target).toEqual({ kind: "split", dock: "left", index: 1 });
    expect(lower.preview).toMatchObject({ y: left.y + left.h / 2, h: left.h / 2 }); // the bottom half
    expect(hitTest(l, geo, "hierarchy", x, left.y + left.h * 0.75)).toBeNull(); // its own dock, same place
  });

  describe("over a header with its drawn tabs (ADR 0381)", () => {
    const h = geo.docks[0].groups[0].header; // the assets group: assets, code, tilepalette
    const mid = h.y + HEADER_HEIGHT / 2;
    const spans = { assets: [{ panel: "assets", start: 0, end: 80 }, { panel: "code", start: 80, end: 140 }, { panel: "tilepalette", start: 140, end: 240 }] };

    it("reorders its own group's tabs at the slot under the pointer, marking it between the tabs", () => {
      const hit = hitTest(l, geo, "tilepalette", 30, mid, spans)!;
      expect(hit.target).toEqual({ kind: "tab", group: "assets", index: 0 });
      expect(hit.insert).toEqual({ x: -1, y: h.y, w: 2, h: h.h });
      expect(hit.preview).toBeUndefined(); // the mark alone shows a reorder
      expect(hitTest(l, geo, "assets", 230, mid, spans)?.target).toEqual({ kind: "tab", group: "assets", index: 3 }); // past the last tab's middle
      expect(hitTest(l, geo, "assets", 230, mid, spans)?.insert?.x).toBe(239);
    });

    it("is no target where the tab already is", () => {
      expect(hitTest(l, geo, "code", 100, mid, spans)).toBeNull(); // its own left half: before itself
      expect(hitTest(l, geo, "code", 130, mid, spans)).toBeNull(); // its right half: before the next tab, the same place
    });

    it("joins another group at the slot, highlighting the group too", () => {
      const hit = hitTest(l, geo, "hierarchy", 120, mid, spans)!;
      expect(hit.target).toEqual({ kind: "tab", group: "assets", index: 2 });
      expect(hit.preview).toEqual(geo.docks[0].groups[0].rect);
      expect(hit.insert?.x).toBe(139);
    });

    it("places among the drawn tabs only, so a slot past a hidden tab maps into the whole order", () => {
      const shown = { assets: [{ panel: "assets", start: 0, end: 80 }, { panel: "tilepalette", start: 80, end: 180 }] }; // code behind "» N"
      expect(hitTest(l, geo, "hierarchy", 100, mid, shown)?.target).toEqual({ kind: "tab", group: "assets", index: 2 }); // before tilepalette
    });
  });
});

describe("saved layouts", () => {
  it("accepts a valid layout and rejects broken or incomplete ones", () => {
    const l = movePanel(defaultLayout(), "inspector", { kind: "tab", group: "hierarchy" });
    expect(parseLayout(JSON.parse(JSON.stringify(l)))).toEqual(l);
    expect(parseLayout(null)).toBeNull();
    const dup = structuredClone(l);
    dup.docks[0].groups[0].panels.push("inspector");
    expect(parseLayout(dup)).toBeNull();
    expect(parseLayout({ version: 2, docks: l.docks })).toBeNull();
  });
});

describe("saved layouts with sizes that draw nothing (ADR 0634)", () => {
  it("gives every group of a dock room when its saved shares are 0, negative, null or text", () => {
    const saved = JSON.parse(JSON.stringify(movePanel(defaultLayout(), "assets", { kind: "split", dock: "left", index: 0 })));
    const left = saved.docks.find((d: { id: string }) => d.id === "left");
    for (const shares of [[0, 1], [-1, 2], [null, 1], ["0.5", 0.5], [0, 0]]) {
      left.fractions = shares;
      const l = parseLayout(structuredClone(saved))!;
      const fractions = where(l, "assets").fractions;
      expect(fractions.every((f) => Number.isFinite(f) && f > 0), JSON.stringify(shares)).toBe(true);
      expect(fractions.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
      const dock = computeGeometry(l, bounds).docks.find((d) => d.dock.id === "left")!;
      for (const g of dock.groups) expect(g.rect.h, JSON.stringify(shares)).toBeGreaterThan(HEADER_HEIGHT);
    }
    left.fractions = [0.3, 0.7]; // what the editor wrote comes back as it was
    expect(where(parseLayout(structuredClone(saved))!, "assets").fractions).toEqual([0.3, 0.7]);
  });

  it("draws a side dock saved 0 or less thick at the smallest size a dock is resized to", () => {
    const saved = JSON.parse(JSON.stringify(defaultLayout()));
    saved.docks.find((d: { id: string }) => d.id === "left").size = -50;
    saved.docks.find((d: { id: string }) => d.id === "right").size = 0;
    const l = parseLayout(saved)!;
    expect(l.docks.find((d) => d.id === "left")!.size).toBe(resizeDock(l, "left", 0).docks.find((d) => d.id === "left")!.size);
    expect(l.docks.find((d) => d.id === "right")!.size).toBeGreaterThan(0);
    expect(l.docks.at(-1)!.size).toBe(0); // the filling dock has no size of its own
  });
});

describe("layouts saved before a panel existed", () => {
  it("adds missing panels as tabs beside the Inspector, and the scene view as the filling dock", () => {
    const old = {
      version: 1,
      docks: [
        { id: "left", side: "left", size: 300, groups: [{ id: "g1", panels: ["hierarchy"], active: "hierarchy" }], fractions: [1] },
        {
          id: "right",
          side: "right",
          size: 260,
          groups: [
            { id: "g2", panels: ["inspector"], active: "inspector" },
            { id: "g3", panels: ["assets"], active: "assets" },
          ],
          fractions: [0.5, 0.5],
        },
      ],
    };
    const l = parseLayout(old)!;
    expect(sides(l)).toEqual(["left:hierarchy", "right:inspector+history+worlds+network+project|assets+code+tilepalette", "left:scene+particlegraph+shadergraph"]); // Code joins Assets, where there's width; registered panels (the Shader Graph) come after built-in ones
    expect(l.docks[0].size).toBe(300); // the user's arrangement is kept
    expect(where(l, "history").groups[0].active).toBe("inspector");
    const geo = computeGeometry(l, bounds);
    expect(geo.fill).toEqual({ x: 300, y: 0, w: 1200 - 300 - 260, h: 800 }); // where the fixed viewport was
  });

  it("uses the first group when the Inspector isn't in the layout", () => {
    const l = parseLayout({
      version: 1,
      docks: [{ id: "b", side: "bottom", size: 200, groups: [{ id: "g", panels: ["assets", "hierarchy"], active: "assets" }], fractions: [1] }],
    })!;
    expect(sides(l)).toEqual(["bottom:assets+hierarchy+inspector+history+code+worlds+network+project+tilepalette", "left:scene+particlegraph+shadergraph"]);
  });

  it("adds the Worlds panel as a tab beside History, wherever History was moved", () => {
    const saved = movePanel(defaultLayout(), "history", { kind: "tab", group: "hierarchy" });
    for (const d of saved.docks) for (const g of d.groups) g.panels = g.panels.filter((p) => p !== "worlds" && p !== "network" && p !== "project"); // saved before they existed
    saved.known = saved.known.filter((k) => k !== "network" && k !== "project");
    saved.known = saved.known.filter((k) => k !== "worlds" && k !== "network" && k !== "project");
    const l = parseLayout(JSON.parse(JSON.stringify(saved)))!;
    expect(sides(l)).toEqual(["bottom:assets+code+tilepalette", "left:hierarchy+history+worlds+network+project", "right:inspector", "left:scene+shadergraph+particlegraph"]);
    expect(where(l, "worlds").groups[0].active).toBe("history"); // the user's active tab is kept
  });

  it("adds the Network panel as a tab beside Worlds, wherever Worlds was moved", () => {
    const saved = movePanel(defaultLayout(), "worlds", { kind: "tab", group: "assets" });
    for (const d of saved.docks) for (const g of d.groups) g.panels = g.panels.filter((p) => p !== "network" && p !== "project"); // saved before they existed
    saved.known = saved.known.filter((k) => k !== "network" && k !== "project");
    const l = parseLayout(JSON.parse(JSON.stringify(saved)))!;
    expect(sides(l)).toEqual(["bottom:assets+code+tilepalette+worlds+network+project", "left:hierarchy", "right:inspector+history", "left:scene+shadergraph+particlegraph"]);
    expect(where(l, "network").groups[0].active).toBe("worlds");
  });
});

describe("collapsing docks", () => {
  it("collapses a dock to one header thick, keeping its size to come back to", () => {
    const l = toggleDock(defaultLayout(), "bottom");
    expect(l.docks[0].collapsed).toBe(true);
    expect(l.docks[0].size).toBe(defaultLayout().docks[0].size);
    const geo = computeGeometry(l, bounds);
    const bottom = geo.docks[0];
    expect(bottom.collapsed).toBe(true);
    expect(bottom.rect.h).toBe(HEADER_HEIGHT);
    expect(bottom.groups[0].header).toEqual(bottom.groups[0].rect); // the whole strip is header
    expect(geo.fill.h).toBe(bounds.h - HEADER_HEIGHT); // the scene view takes the space
    expect(toggleDock(l, "bottom").docks[0].collapsed).toBeUndefined();
  });

  it("collapses side docks to a strip as wide as a header", () => {
    const geo = computeGeometry(toggleDock(defaultLayout(), "left"), bounds);
    expect(geo.docks[1].rect.w).toBe(HEADER_HEIGHT);
    expect(geo.docks[1].handle).not.toBeNull(); // still draggable, to expand
    expect(geo.docks[1].splits).toEqual([]);
  });

  it("never collapses the filling dock", () => {
    const l = defaultLayout();
    expect(canCollapse(l, "main")).toBe(false);
    expect(toggleDock(l, "main")).toBe(l);
    expect(canCollapse(l, "right")).toBe(true);
  });

  it("expands when a panel in it is shown, when it's resized, or when a panel is dropped on it", () => {
    const collapsed = toggleDock(defaultLayout(), "bottom");
    expect(activatePanel(collapsed, "code").docks[0].collapsed).toBeUndefined();
    expect(activatePanel(collapsed, "code").docks[0].groups[0].active).toBe("code");
    expect(activatePanel(collapsed, "assets").docks[0].collapsed).toBeUndefined(); // already active: still expands
    expect(resizeDock(collapsed, "bottom", 260).docks[0].size).toBe(260);
    expect(resizeDock(collapsed, "bottom", 260).docks[0].collapsed).toBeUndefined();
    const moved = movePanel(collapsed, "hierarchy", { kind: "tab", group: "assets" });
    expect(where(moved, "hierarchy").collapsed).toBeUndefined();
  });

  it("is saved and read back, and old layouts without it still load", () => {
    const l = toggleDock(defaultLayout(), "right");
    expect(parseLayout(JSON.parse(JSON.stringify(l)))!.docks[2].collapsed).toBe(true);
    expect(parseLayout(JSON.parse(JSON.stringify(defaultLayout())))!.docks.every((d) => !d.collapsed)).toBe(true);
    const bad = JSON.parse(JSON.stringify(l));
    bad.docks[2].collapsed = "yes";
    expect(parseLayout(bad)!.docks[2].collapsed).toBeUndefined();
  });

  it("drops the flag when a collapsed dock becomes the filling one", () => {
    // Move the scene view out of the innermost dock: the right dock (collapsed) becomes last.
    let l = toggleDock(defaultLayout(), "right");
    l = movePanel(l, "scene", { kind: "tab", group: "hierarchy" });
    l = movePanel(l, "shadergraph", { kind: "tab", group: "hierarchy" });
    l = movePanel(l, "particlegraph", { kind: "tab", group: "hierarchy" });
    expect(l.docks.at(-1)!.id).toBe("right");
    expect(l.docks.at(-1)!.collapsed).toBeUndefined();
  });
});

describe("fitTabs", () => {
  const widths = [90, 75, 70, 75, 75]; // 385

  it("shows every tab at natural size when they fit", () => {
    expect(fitTabs(widths, 400, 0)).toEqual({ visible: [0, 1, 2, 3, 4], hidden: [], scale: 1 });
  });

  it("shrinks very slightly before hiding any", () => {
    const fit = fitTabs(widths, 350, 0);
    expect(fit.hidden).toEqual([]);
    expect(fit.scale).toBeCloseTo(350 / 385);
    expect(fit.scale).toBeGreaterThanOrEqual(0.88);
  });

  it("puts what doesn't fit behind the overflow button, keeping order", () => {
    const fit = fitTabs(widths, 260, 0, 0.88, 40);
    expect(fit.visible).toEqual([0, 1, 2]);
    expect(fit.hidden).toEqual([3, 4]);
    expect(fit.scale).toBeLessThanOrEqual(1);
    expect(widths.slice(0, 3).reduce((a, b) => a + b) * fit.scale).toBeLessThanOrEqual(220 + 1e-9);
  });

  it("always shows the active tab, swapping it in for the last one shown", () => {
    const fit = fitTabs(widths, 260, 4, 0.88, 40);
    expect(fit.visible).toContain(4);
    expect(fit.visible).toEqual([0, 1, 4]);
    expect(fit.hidden).toEqual([2, 3]);
  });

  it("keeps a lone active tab, shrunk only slightly (clipped past that), rather than hiding it", () => {
    const fit = fitTabs(widths, 60, 2, 0.88, 40);
    expect(fit.visible).toEqual([2]);
    expect(fit.scale).toBe(0.88);
    expect(fitTabs([100], 50, 0)).toEqual({ visible: [0], hidden: [], scale: 0.88 }); // clipped, not squashed
  });
});

describe("tab fitting and header height edge cases", () => {
  it("keeps the active tab at its slightly shrunk size when there's less room than the overflow button", () => {
    const fit = fitTabs([80, 70, 60], 30, 1, 0.88, 40);
    expect(fit.visible).toEqual([1]);
    expect(fit.hidden).toEqual([0, 2]);
    expect(fit.scale).toBe(0.88);
  });
  it("uses the overflow button's measured size", () => {
    // A wide (scaled-up) button leaves room for fewer tabs.
    expect(fitTabs([60, 60, 60, 60], 180, 0, 0.88, 40).visible).toEqual([0, 1]);
    expect(fitTabs([60, 60, 60, 60], 180, 0, 0.88, 90).visible).toEqual([0]);
  });
  it("collapses docks to the header height it's given (the UI scale's)", () => {
    const geo = computeGeometry(toggleDock(defaultLayout(), "bottom"), bounds, 42);
    expect(geo.docks.find((d) => d.collapsed)!.rect.h).toBe(42);
  });
});


describe("on-demand panels", () => {
  // The Sky plugin's panel (ADR 0134) is the on-demand one.
  const sky = catalogOf(PARTICLE_GRAPH, SHADER_GRAPH, TILE_PALETTE, SKY);

  it("leaves the Sky panel out of the default layout and adds it beside the graph editors when shown", () => {
    const l = defaultLayout(sky);
    expect(l.docks.flatMap((d) => d.groups.flatMap((g) => g.panels))).not.toContain("sky");
    const shown = activatePanel(l, "sky", sky);
    const group = shown.docks.flatMap((d) => d.groups).find((g) => g.panels.includes("sky"))!;
    expect(group.panels).toEqual(["scene", "shadergraph", "particlegraph", "sky"]);
    expect(group.active).toBe("sky");
    expect(activatePanel(shown, "sky", sky)).toBe(shown); // already showing
  });

  it("doesn't add an on-demand panel back to a saved layout, but keeps one that was opened", () => {
    const saved = parseLayout(JSON.parse(JSON.stringify(defaultLayout(sky))), sky);
    expect(saved!.docks.flatMap((d) => d.groups.flatMap((g) => g.panels))).not.toContain("sky");
    const opened = parseLayout(JSON.parse(JSON.stringify(activatePanel(defaultLayout(sky), "sky", sky))), sky);
    expect(opened!.docks.flatMap((d) => d.groups.flatMap((g) => g.panels))).toContain("sky");
  });
});

describe("registered panels (ADR 0133)", () => {
  const layoutPanels = (l: Layout) => l.docks.flatMap((d) => d.groups.flatMap((g) => g.panels));
  const withPanel = (c: Entry) => catalogOf(PARTICLE_GRAPH, SHADER_GRAPH, TILE_PALETTE, c);

  it("joins its beside group when first shown, and stays out of the default layout when onDemand", () => {
    const c = withPanel({ id: "plug", title: "Plug", beside: "history", onDemand: true });
    const l = defaultLayout(c);
    expect(layoutPanels(l)).not.toContain("plug");
    const shown = activatePanel(l, "plug", c);
    const group = shown.docks.flatMap((d) => d.groups).find((g) => g.panels.includes("plug"))!;
    expect(group.panels).toContain("history");
    expect(group.active).toBe("plug");
    expect(activatePanel(l, "plug")).toBe(l); // a type the catalog doesn't hold isn't opened
  });

  it("adds a non-onDemand registered panel missing from a saved layout, beside its group", () => {
    const c = withPanel({ id: "plug", title: "Plug", beside: "assets" });
    const saved = parseLayout(JSON.parse(JSON.stringify(defaultLayout())), c)!;
    const group = saved.docks.flatMap((d) => d.groups).find((g) => g.panels.includes("plug"))!;
    expect(group.panels).toContain("assets");
  });

  it("puts a panel without a neighbour with the Inspector, or in the right dock's next group when it's closed", () => {
    const c = withPanel({ id: "plug", title: "Plug" });
    expect(defaultLayout(c).docks.find((d) => d.id === "right")!.groups[0]!.panels).toEqual(["inspector", "history", "worlds", "network", "project", "plug"]);
    const noInspector = parseLayout(JSON.parse(JSON.stringify(closePanel(defaultLayout(), "inspector", editor))), c)!;
    expect(where(noInspector, "plug").groups[0]!.panels).toEqual(["history", "worlds", "network", "project", "plug"]);
  });

  it("keeps an unknown saved panel (a plugin that is off or gone) in place, titled from the layout's memory", () => {
    const raw = JSON.parse(JSON.stringify(defaultLayout())) as Layout;
    raw.docks[0]!.groups[0]!.panels.push("gone");
    raw.instances.gone = { type: "gone.panel" };
    raw.panelInfo["gone.panel"] = { title: "Gone", plugin: "acme.gone", pluginTitle: "Acme Gone" };
    const parsed = parseRaw(raw, editor)!;
    expect(parsed.docks[0]!.groups[0]!.panels).toContain("gone");
    expect(typeOf(parsed, "gone")).toBe("gone.panel");
    expect(parsed.panelInfo["gone.panel"]).toEqual({ title: "Gone", plugin: "acme.gone", pluginTitle: "Acme Gone" });
    expect(instanceTitle(parsed, "gone", editor)).toBe("Gone");
    expect(instanceTitle(parsed, "hierarchy", editor)).toBe("Hierarchy");
  });

  it("keeps a saved registered panel while its plugin is registered", () => {
    const c = withPanel({ id: "plug", title: "Plug", onDemand: true });
    const raw = JSON.parse(JSON.stringify(activatePanel(defaultLayout(c), "plug", c)));
    expect(layoutPanels(parseLayout(raw, c)!)).toContain("plug");
  });
});

describe("panel instances (ADR 0174)", () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it("gives every panel in the default layout a UUID instance id mapped to its type", () => {
    const l = defaultRaw(editor);
    const ids = l.docks.flatMap((d) => d.groups.flatMap((g) => g.panels));
    expect(ids.every((id) => UUID.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.map((id) => typeOf(l, id))).toContain("hierarchy");
    expect(Object.keys(l.instances).sort()).toEqual([...ids].sort());
  });

  it("migrates a version-1 layout (groups listing types) to one instance per panel", () => {
    const v1 = { version: 1, docks: [{ id: "main", side: "left", size: 0, groups: [{ id: "g", panels: ["scene", "hierarchy"], active: "hierarchy" }], fractions: [1] }] };
    const l = parseRaw(v1, editor)!;
    expect(l.version).toBe(2);
    const group = l.docks[0]!.groups[0]!;
    expect(group.panels.slice(0, 2).map((id) => typeOf(l, id))).toEqual(["scene", "hierarchy"]);
    expect(UUID.test(group.panels[0]!)).toBe(true);
    expect(typeOf(l, group.active)).toBe("hierarchy");
  });

  it("adds a second instance of a panel, which shows in the given group", () => {
    const l = defaultLayout();
    const { layout: two, id } = addPanel(l, "hierarchy", editor, "inspector");
    expect(UUID.test(id)).toBe(true);
    expect(instancesOf(two, "hierarchy")).toEqual(["hierarchy", id]);
    const group = two.docks.flatMap((d) => d.groups).find((g) => g.id === "inspector")!;
    expect(group.panels.at(-1)).toBe(id);
    expect(group.active).toBe(id);
    expect(addPanel(two, "hierarchy", editor).layout.docks.find((d) => d.id === "left")!.groups[0]!.panels).toHaveLength(2); // no group: beside the first
  });

  it("never opens a second Scene view: adding it shows the open one", () => {
    const l = defaultLayout();
    const { layout, id } = addPanel(l, "scene", editor, "hierarchy");
    expect(id).toBe("scene");
    expect(instancesOf(layout, "scene")).toEqual(["scene"]);
  });

  it("closes a panel: the next tab shows, emptied groups and docks go, and the Scene view never closes", () => {
    const l = defaultLayout();
    const closed = closePanel(l, "inspector", editor);
    expect(instancesOf(closed, "inspector")).toEqual([]);
    expect(closed.instances.inspector).toBeUndefined();
    expect(closed.docks.find((d) => d.id === "right")!.groups[0]!.active).toBe("history");
    const noLeft = closePanel(l, "hierarchy", editor);
    expect(noLeft.docks.find((d) => d.id === "left")).toBeUndefined();
    expect(closePanel(l, "scene", editor)).toBe(l);
    expect(closePanel(l, "nope", editor)).toBe(l);
  });

  it("keeps a closed panel closed when the layout is read back, but adds a type it has never seen", async () => {
    const closed = closePanel(defaultLayout(), "worlds", editor);
    expect(instancesOf(parseLayout(JSON.parse(JSON.stringify(closed)))!, "worlds")).toEqual([]);
    const brandNew = catalogOf(PARTICLE_GRAPH, SHADER_GRAPH, TILE_PALETTE, { id: "brandnew", title: "New", beside: "assets" });
    expect(instancesOf(parseLayout(JSON.parse(JSON.stringify(closed)), brandNew)!, "brandnew")).toHaveLength(1);
  });

  it("shows a closed panel again (a new instance) when it's asked for by type", () => {
    const closed = closePanel(defaultLayout(), "history", editor);
    const shown = activateRaw(closed, "history", editor);
    const [id] = instancesOf(shown, "history");
    expect(id).toBeDefined();
    expect(shown.docks.flatMap((d) => d.groups).find((g) => g.panels.includes(id!))!.active).toBe(id);
  });

  it("removes every instance of the given types", async () => {
    const { removePanelTypes } = await import("./model");
    const { layout: two } = addPanel(defaultLayout(), "network", editor, "hierarchy");
    const removed = removePanelTypes(two, ["network"], editor);
    expect(instancesOf(removed, "network")).toEqual([]);
    expect(removePanelTypes(removed, ["network"], editor)).toBe(removed);
  });

  it("compares layouts by panel types, ignoring instance ids and sizes", async () => {
    const { layoutShape } = await import("./model");
    expect(layoutShape(defaultRaw(editor))).toBe(layoutShape(defaultRaw(editor)));
    expect(layoutShape(resizeDock(defaultRaw(editor), "left", 400))).toBe(layoutShape(defaultRaw(editor)));
    expect(layoutShape(closePanel(defaultLayout(), "code", editor))).not.toBe(layoutShape(defaultRaw(editor)));
  });
});

describe("detached windows (ADR 0174)", () => {
  it("detaches a panel into a window of its own, and the rest of the model sees it there", async () => {
    const { windowOf } = await import("./model");
    const l = defaultLayout();
    const { layout: d, windowId } = detachPanel(l, "inspector", editor, { x: 10, y: 20, w: 400, h: 300 });
    expect(windowId).not.toBeNull();
    expect(d.windows).toHaveLength(1);
    expect(windowOf(d, "inspector")?.id).toBe(windowId);
    expect(d.windows![0]!.bounds).toEqual({ x: 10, y: 20, w: 400, h: 300 });
    expect(instancesOf(d, "inspector")).toEqual(["inspector"]);
    expect(d.docks.flatMap((x) => x.groups.flatMap((g) => g.panels))).not.toContain("inspector");
    expect(detachPanel(l, "scene", editor).windowId).toBeNull(); // the Scene view stays in the main window
  });

  it("lays out, moves within and closes panels in a window through its view", async () => {
    const { windowView, fromWindowView, MAIN_WINDOW, movePanelToWindow, closeWindow } = await import("./model");
    const { layout: d, windowId } = detachPanel(defaultLayout(), "inspector", editor);
    const view = windowView(d, windowId!)!;
    expect(view.docks.flatMap((x) => x.groups.flatMap((g) => g.panels))).toEqual(["inspector"]);
    // Drop History (from the main window) onto the window's group, in the window's view.
    const group = view.docks[0]!.groups[0]!.id;
    const moved = fromWindowView(movePanel(view, "history", { kind: "tab", group }), windowId!, d);
    expect(moved.windows![0]!.docks[0]!.groups[0]!.panels).toEqual(["inspector", "history"]);
    expect(moved.docks.flatMap((x) => x.groups.flatMap((g) => g.panels))).not.toContain("history");
    // Back to the main window.
    const back = movePanelToWindow(moved, "history", MAIN_WINDOW, editor);
    expect(back.windows![0]!.docks[0]!.groups[0]!.panels).toEqual(["inspector"]);
    // Closing the window's last panel closes the window.
    expect(closePanel(back, "inspector", editor).windows).toBeUndefined();
    // Closing the window closes its panels.
    const closed = closeWindow(moved, windowId!, editor);
    expect(closed.windows).toBeUndefined();
    expect(instancesOf(closed, "history")).toEqual([]);
  });

  it("saves windows with the layout and reads them back; a Scene view in a window goes back to the main one", async () => {
    const { layout: d } = detachPanel(defaultLayout(), "inspector", editor, { x: 1, y: 2, w: 3, h: 4 });
    const back = parseLayout(JSON.parse(JSON.stringify(d)))!;
    expect(back.windows![0]!.docks[0]!.groups[0]!.panels).toEqual(["inspector"]);
    expect(back.windows![0]!.bounds).toEqual({ x: 1, y: 2, w: 3, h: 4 });
    const hacked = JSON.parse(JSON.stringify(d)) as Layout;
    hacked.windows![0]!.docks[0]!.groups[0]!.panels.push("scene");
    for (const dock of hacked.docks) for (const g of dock.groups) g.panels = g.panels.filter((p) => p !== "scene");
    const fixed = parseLayout(hacked)!;
    expect(instancesOf(fixed, "scene")).toHaveLength(1);
    expect(fixed.windows![0]!.docks[0]!.groups[0]!.panels).toEqual(["inspector"]);
  });
});

describe("the panel catalog's facts (ADR 0182)", () => {
  it("builds the default layout from each panel's dock, whatever the panels are", () => {
    const c = panelCatalog([
      { id: "view", title: "View", dock: "fill" },
      { id: "tree", title: "Tree", dock: "left" },
      { id: "props", title: "Props", dock: "left" },
      { id: "log", title: "Log", beside: "tree" },
    ]);
    expect(sides(defaultLayout(c))).toEqual(["left:tree+log+props", "left:view"]);
    expect(defaultRaw(new Map()).docks).toEqual([]);
    expect(openTypes(addPanel(defaultRaw(new Map()), "x", c).layout)).toEqual(["x"]); // an empty layout gets a dock for it
  });

  it("keeps a panel that can't close in the layout: closing does nothing, and a saved layout missing it gets it back", () => {
    const pinned = catalogOf(PARTICLE_GRAPH, SHADER_GRAPH, TILE_PALETTE, { id: "pinned", title: "Pinned", beside: "assets", closable: false });
    const l = defaultLayout(pinned);
    expect(closePanel(l, "pinned", pinned)).toBe(l);
    const without = JSON.parse(JSON.stringify(l)) as Layout;
    for (const d of without.docks) for (const g of d.groups) g.panels = g.panels.filter((p) => p !== "pinned");
    expect(where(parseLayout(without, pinned)!, "pinned").groups[0]!.panels).toContain("assets"); // though the layout knows it
    expect(instancesOf(parseLayout(without, editor)!, "pinned")).toEqual([]); // a plain panel stays closed
  });

  it("closing a detached window closes its panels but sends one that can't close back to the main window", async () => {
    const { closeWindow } = await import("./model");
    const pinned = catalogOf(PARTICLE_GRAPH, SHADER_GRAPH, TILE_PALETTE, { id: "pinned", title: "Pinned", beside: "assets", closable: false });
    const { layout: d, windowId } = detachPanel(defaultLayout(pinned), "pinned", pinned);
    const both = movePanel(d, "history", { kind: "tab", group: d.windows![0]!.docks[0]!.groups[0]!.id });
    const closed = closeWindow(both, windowId!, pinned);
    expect(closed.windows).toBeUndefined();
    expect(instancesOf(closed, "history")).toEqual([]);
    expect(where(closed, "pinned").groups[0]!.panels).toContain("assets"); // beside its neighbour again
  });

  it("holds a hand-edited file to the single and detachable facts of any panel, not only the Scene view's", () => {
    const strict = catalogOf(PARTICLE_GRAPH, SHADER_GRAPH, TILE_PALETTE, { id: "solo", title: "Solo", beside: "assets", single: true, detachable: false });
    const l = defaultLayout(strict);
    const shown = addPanel(l, "solo", strict); // single: shows the open one
    expect(shown.id).toBe("solo");
    expect(instancesOf(shown.layout, "solo")).toEqual(["solo"]);
    expect(detachPanel(l, "solo", strict).windowId).toBeNull();
    const hacked = JSON.parse(JSON.stringify(detachPanel(l, "inspector", strict).layout)) as Layout;
    hacked.instances.solo2 = { type: "solo" };
    hacked.instances.solo3 = { type: "solo" };
    hacked.docks[0]!.groups[0]!.panels.push("solo2");
    hacked.windows![0]!.docks[0]!.groups[0]!.panels.push("solo3");
    const fixed = parseLayout(hacked, strict)!;
    expect(instancesOf(fixed, "solo")).toEqual(["solo"]);
    expect(fixed.windows![0]!.docks[0]!.groups[0]!.panels).toEqual(["inspector"]);
  });
});
