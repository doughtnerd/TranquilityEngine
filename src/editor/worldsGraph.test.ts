import { describe, expect, it } from "vitest";
import { lobbyLinks, readBootstrap, type WorldsModel } from "./worldsConfig";
import { drawnLink, graphArrows, liveLabel, mergeLiveLinks, nodePlaces, placeArrows, projectTickRate, rendersDefaultText, viewBadges, whyNotLink, worldNodes, WORLD_NODE } from "./worldsGraph";

const modelOf = (setting: unknown): WorldsModel => {
  const view = readBootstrap(setting as never);
  if (view.kind !== "graph") throw new Error("expected a graph");
  return view.model;
};

const clientServer = modelOf({
  worlds: [{ name: "Client", tags: ["client"] }, { name: "Server", tags: ["server"] }],
  templates: { Match: { tags: ["server"] }, Bot: { tags: ["client"] } },
  links: [{ from: "Client", to: "Server", transport: "loopback" }],
});

describe("the Worlds graph's nodes", () => {
  it("lists start-up Worlds then Spawnable Worlds, keyed for their stored positions", () => {
    expect(worldNodes(clientServer).map((n) => [n.id, n.key, n.name])).toEqual([
      ["w0", "world:Client", "Client"],
      ["w1", "world:Server", "Server"],
      ["t0", "template:Match", "Match"],
      ["t1", "template:Bot", "Bot"],
    ]);
  });

  it("draws a node where it's dragged, else where it's stored, else where the auto layout puts it", () => {
    const nodes = worldNodes(clientServer);
    const auto = nodePlaces(clientServer, nodes, new Map(), null);
    const places = nodePlaces(clientServer, nodes, new Map([["world:Server", [500, 600]]]), new Map([["w0", { x: 1, y: 2 }]]));
    expect(places[0]).toEqual({ x: 1, y: 2 });
    expect(places[1]).toEqual({ x: 500, y: 600 });
    expect(places[2]).toEqual(auto[2]);
  });
});

describe("how a World renders (ADR 0034: the engine's rule)", () => {
  it("renders every World that isn't a server unless it says otherwise, not only the first", () => {
    const two = modelOf({ worlds: [{ name: "P1", tags: ["client"] }, { name: "P2", tags: ["client"] }, { name: "Host", tags: ["server"] }] });
    expect(viewBadges(two.worlds[1]!)).toEqual(["renders", "input"]);
    expect(viewBadges(two.worlds[2]!)).toEqual([]);
    expect(viewBadges({ tags: ["server"], renders: true })).toEqual(["renders", "input"]);
    expect(viewBadges({ tags: ["client"], input: false })).toEqual(["renders"]);
    expect(rendersDefaultText({ tags: ["client"] })).toBe("default (yes)");
    expect(rendersDefaultText({ tags: ["server"] })).toBe("default (no: it's a server)");
  });

  it("renders a Spawnable World that isn't a server by default, as the engine creates it", () => {
    expect(viewBadges(clientServer.templates[1]!.config)).toEqual(["renders", "input"]);
    expect(viewBadges(clientServer.templates[0]!.config)).toEqual([]);
  });

  it("has every drawing start-up World join a lobby, not only the first", () => {
    const m = modelOf({
      worlds: [{ name: "P1" }, { name: "P2" }],
      templates: { Lobby: { tags: ["server", "lobby"], renders: false, lobby: {} } },
    });
    expect(lobbyLinks(m).filter((l) => l.label === "joins lobby").map((l) => l.from)).toEqual(["P1", "P2"]);
  });
});

describe("drawing a link", () => {
  it("refuses a link to itself, to a gone World and one that's already there", () => {
    expect(whyNotLink(clientServer, "w0.out", "w0.in")).toBe("A World can't link to itself");
    expect(whyNotLink(clientServer, "w0.out", "w9.in")).toBe("That World is gone");
    expect(whyNotLink(clientServer, "w0.out", "w1.in")).toBe("Client already links to Server");
    expect(drawnLink(clientServer, "w0.out", "w1.in")).toBeNull();
  });

  it("adds a loopback link between the named Worlds, a Spawnable World by the name it gives", () => {
    const drawn = drawnLink(clientServer, "t1.out", "t0.in")!;
    expect(drawn.label).toBe("Link Bot to Match");
    expect(drawn.model.links.at(-1)).toEqual({ from: "Bot", to: "Match", transport: "loopback" });
  });
});

describe("the arrows", () => {
  it("merges live links onto the project Worlds they copy, the best state winning", () => {
    const sources = new Map([["Client 1", "Client"], ["Client 2", "Client"]]);
    const merged = mergeLiveLinks(
      [
        { from: "Client 1", to: "Server", transport: "loopback", state: "handshake" },
        { from: "Client 2", to: "Server", transport: "loopback", state: "open" },
      ],
      sources,
    );
    expect(merged).toEqual([{ from: "Client", to: "Server", transport: "loopback", state: "open", count: 2 }]);
    expect(liveLabel(merged[0]!)).toBe("connected ×2");
  });

  it("fans out arrows joining the same two Worlds and leaves out arrows without two ends", () => {
    const nodes = worldNodes(clientServer);
    const places = nodes.map((_, i) => ({ x: i * 300, y: 0 }));
    const live = mergeLiveLinks([{ from: "Client", to: "Server", transport: "loopback", state: "open" }], new Map());
    const arrows = graphArrows(clientServer, { links: new Map([[0, ["bad"]]]) }, 0, live);
    expect(arrows.map((a) => a.cls)).toEqual(["worlds-link invalid selected", "worlds-link live open"]);
    const placed = placeArrows([...arrows, { ...arrows[0]!, key: "x", to: "Nowhere" }], nodes, places);
    expect(placed[0]!.start).toEqual({ x: WORLD_NODE.width, y: WORLD_NODE.height / 2 - 5 });
    expect(placed[1]!.start.y).toBe(WORLD_NODE.height / 2 + 5);
    expect(placed[1]!.end.x).toBe(299);
    expect(placed[2]).toBeNull();
  });

  it("runs a World without its own tick rate at the project's", () => {
    expect(projectTickRate(undefined)).toBe(60);
    expect(projectTickRate(1 / 30)).toBe(30);
  });
});
