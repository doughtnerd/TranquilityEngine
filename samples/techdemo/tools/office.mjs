// Builds the harbour master's office and its regatta (milestone M7b, docs/design/techdemo/plan.md §1.18, §1.21 and §2.2
// station 12). Run by hand, never by the build:
//
//   node samples/techdemo/tools/office.mjs
//
// It writes:
// - the office prefab: a small building of built-in shapes on the beach south of the cargo yard (plinth, plaster walls,
//   a tiled gable roof, a sign, a signal mast with flags, a wall lantern) and, in front of it, the harbour master's
//   board: a world-space UI (`UIView` mode "world", `ui/HarbourBoard.svelte`) run by `techdemo.HarbourBoard`, with the
//   office's input context (L latency, P loss, B rebind);
// - the regatta scene (`scenes/regatta.scene.json`), which both regatta Worlds load: two `Replicated` sailboats (blue:
//   predicted, owned by the client; red: interpolated, the server's) in the "regatta" interest group, and the course's
//   three marks, the far one replicated with a `relevantDistance` (ADR 0121);
// - the bay's side of it: two display sailboats (kinematic Buoyancy, WaterWake), a glowing server-truth marker over each,
//   the three course marks (the far one with a lamp lit while the client is sent it), and `techdemo.RegattaView`, which
//   poses them from the regatta Worlds;
// - project.json's `bootstrap` (Main, RegattaServer, RegattaClient and one client template per link condition, linked
//   over loopback on their own paths) and the office's action set in `input.actionSets`;
// - the office's action set and input context, its strings (en, fr, de), a generated sign texture;
// - scene nodes with ids starting "h-" (re-running replaces them) and its block of LICENSES.md.
//
// The course's marks must match `REGATTA_MARKS` in scripts/systems/regatta.ts, and the link conditions `REGATTA_LINKS`
// in scripts/behaviors/HarbourBoard.ts (techdemoStations.test.ts checks both).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { heightAt } from "./bay.mjs";
import { SAMPLE } from "./lib.mjs";
import { C, FORMAT, ID, T, Tool, inst, mesh, n, qAxis, r3, ref, svgToPng, viewQ, yawQ } from "./scenekit.mjs";

const tool = new Tool("office", "h-");
const scene = JSON.parse(readFileSync(join(SAMPLE, "scenes/main.scene.json"), "utf8"));
if (!scene.nodes.some((x) => x.id === "sea")) throw new Error("the scene has no sea: run scene.mjs first");

// The site: the beach south of the cargo yard, clear of the yard (z > -37), the tavern (x 38–52) and house 10 (x ≈ 30).
const CX = 16, CZ = -46, HALF_X = 3.5, HALF_Z = 2.5;
let groundMax = -Infinity;
for (let x = CX - HALF_X - 0.5; x <= CX + HALF_X + 0.5; x += 0.25) for (let z = CZ - HALF_Z - 0.5; z <= CZ + HALF_Z + 0.5; z += 0.25) groundMax = Math.max(groundMax, heightAt(x, z));
const FLOOR = r3(Math.ceil((groundMax + 0.25) * 20) / 20);

/** The course (x, z), rounded in order: the same as `REGATTA_MARKS` in scripts/systems/regatta.ts. */
const MARKS = [[-24, -50], [-70, -56], [-50, -86]];
const FAR_MARK_RELEVANCE = 24; // metres: the far mark is sent to a client only while its boat is this close
const BOATS = [
  { lane: 0, name: "Blue", colour: "#2b5fae", start: [-30, -60], heading: -60, mode: "predicted", speed: 4.2, turnRate: 0.9 },
  { lane: 1, name: "Red", colour: "#b0352b", start: [-33, -66], heading: -60, mode: "interpolated", speed: 4.0, turnRate: 0.85 },
];
/** The link conditions: the same as `REGATTA_LINKS` in scripts/behaviors/HarbourBoard.ts. */
const LINKS = [
  { key: "calm", world: "RegattaClient Calm", latencyMs: 20, jitterMs: 0, loss: 0 },
  { key: "lag", world: "RegattaClient Lag", latencyMs: 220, jitterMs: 30, loss: 0 },
  { key: "lossy", world: "RegattaClient Lossy", latencyMs: 20, jitterMs: 0, loss: 0.1 },
  { key: "storm", world: "RegattaClient Storm", latencyMs: 220, jitterMs: 30, loss: 0.1 },
];

// =====================================================================================================================
// Materials and the sign
// =====================================================================================================================

const signSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="256" viewBox="0 0 1024 256"><rect width="1024" height="256" rx="18" fill="#1d3550"/><rect x="14" y="14" width="996" height="228" rx="12" fill="none" stroke="#e2c27a" stroke-width="6"/>
  <text x="512" y="166" font-family="DejaVu Serif, serif" font-weight="bold" font-size="104" text-anchor="middle" fill="#f1dfa8" letter-spacing="6">HARBOUR MASTER</text></svg>`;
const sign = await svgToPng(tool, "textures/generated/sign_harbour_master.png", signSvg, "the harbour master's sign (SVG drawn by tools/office.mjs)", { width: 512, height: 128 });

const M = {
  plaster: tool.material("office_plaster", { pbr: "PaintedPlaster017", color: "#d9dfe0", tiling: [3, 1.5] }),
  stone: tool.material("office_stone", { pbr: "Bricks105", color: "#b8afa2", tiling: [4, 1] }),
  roof: tool.material("office_roof", { pbr: "RoofingTiles013A", color: "#6f4a3c", tiling: [3, 3] }),
  wood: tool.material("office_wood", { pbr: "Wood098", color: "#55392a", tiling: [1, 2] }),
  window: tool.material("office_window", { color: "#2a2622", roughness: 0.2, emission: "#ffc27a", emissionIntensity: 2500 }),
  sign: tool.material("office_sign", { texture: `asset:${sign}`, roughness: 0.6 }),
  iron: tool.material("office_iron", { pbr: "Metal049A", color: "#33322f", tiling: [1, 1] }),
  glow: tool.material("office_lamp_glow", { color: "#ffe2b0", roughness: 0.4, emission: "#ffc070", emissionIntensity: 20000 }),
  flagRed: tool.material("office_flag_red", { pbr: "Fabric085", shader: "physical", color: "#b8352a", sheen: 0.6, sheenColor: "#ffffff", tiling: [1, 1], doubleSided: true }),
  flagYellow: tool.material("office_flag_yellow", { pbr: "Fabric085", shader: "physical", color: "#e2b43a", sheen: 0.6, sheenColor: "#ffffff", tiling: [1, 1], doubleSided: true }),
  flagBlue: tool.material("office_flag_blue", { pbr: "Fabric085", shader: "physical", color: "#2c4f8c", sheen: 0.6, sheenColor: "#ffffff", tiling: [1, 1], doubleSided: true }),
  sail: tool.material("regatta_sail", { pbr: "Fabric085", shader: "physical", color: "#f1ece0", sheen: 0.7, sheenColor: "#ffffff", sheenRoughness: 0.5, tiling: [2, 2], doubleSided: true }),
  deck: tool.material("regatta_deck", { pbr: "Planks037A", color: "#a7784e", tiling: [1, 3] }),
  spar: tool.material("regatta_spar", { pbr: "Wood098", color: "#8a6142", tiling: [1, 4] }),
  markOrange: tool.material("regatta_mark", { shader: "physical", color: "#e8742a", roughness: 0.35, clearcoat: 0.6, clearcoatRoughness: 0.15 }),
  markLamp: tool.material("regatta_mark_lamp", { color: "#fff0c0", roughness: 1, emission: "#ffd070", emissionIntensity: 30000, fog: false }),
};
for (const b of BOATS) {
  b.hull = tool.material(`regatta_hull_${b.name.toLowerCase()}`, { shader: "physical", color: b.colour, roughness: 0.3, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.06 });
  b.glow = tool.material(`regatta_marker_${b.name.toLowerCase()}`, { color: b.colour, roughness: 1, emission: b.colour, emissionIntensity: 3000, fog: false });
}
tool.writeMaterials();

const box = (material, more) => mesh("builtin:cube", material, more);
const cyl = (material, more) => mesh("builtin:cylinder", material, more);
const ball = (material, more) => mesh("builtin:sphere", material, more);
const prefabNodes = () => {
  const nodes = [];
  const add = (id, name, parent, components, extra) => nodes.push(n(id, name, parent, components, extra));
  const part = (id, name, parent, pos, scale, components, rot = ID) => add(id, name, parent, [T(pos, rot, scale), ...components]);
  return { nodes, add, part };
};

// =====================================================================================================================
// The office (prefab, local frame: origin on the floor's centre, +X east, +Z north toward the yard)
// =====================================================================================================================

const WALL_H = 3, ROOF_S = (2 * HALF_X) / Math.SQRT2;
const BOARD = { x: -2.2, z: HALF_Z + 2.2, width: 800, height: 600, pixel: 0.003 }; // in front of the north wall, west of the door
// The board stands on the beach in front of the plinth: its feet follow the ground, not the floor.
BOARD.y = r3(heightAt(CX + BOARD.x, CZ + BOARD.z) - FLOOR);
const office = prefabNodes();
{
  const { add, part } = office;
  add("office", "Harbour Master's Office", null, [T()]);
  part("plinth", "Stone Plinth", "office", [0, -1.1, 0], [2 * HALF_X + 0.6, 2.2, 2 * HALF_Z + 0.6], [box(M.stone)]);
  part("walls", "Walls", "office", [0, WALL_H / 2, 0], [2 * HALF_X, WALL_H, 2 * HALF_Z], [box(M.plaster)]);
  // A plaster gable just inside the end walls and two roof slabs over it, as the village houses have: a single cube
  // turned 45° showed its lower half as a dark diamond where it overhung the end walls.
  part("gable", "Gable", "office", [0, WALL_H, 0], [ROOF_S, ROOF_S, 2 * HALF_Z - 0.02], [box(M.plaster)], qAxis([0, 0, 1], 45));
  for (const side of [1, -1]) {
    const eave = 0.3, pos = [side * (HALF_X / 2 + 0.07 * Math.SQRT1_2 + (eave / 2) * Math.SQRT1_2), WALL_H + HALF_X / 2 + 0.07 * Math.SQRT1_2 - (eave / 2) * Math.SQRT1_2, 0];
    part(`roof-${side > 0 ? "east" : "west"}`, side > 0 ? "Roof (east)" : "Roof (west)", "office", pos.map(r3), [r3(HALF_X * Math.SQRT2 + eave), 0.14, 2 * HALF_Z + 0.5], [box(M.roof)], qAxis([0, 0, 1], -side * 45));
  }
  part("door", "Door", "office", [1.2, 1.05, HALF_Z + 0.03], [1.0, 2.1, 0.08], [box(M.wood)]);
  part("door-step", "Door Step", "office", [1.2, -0.12, HALF_Z + 0.55], [1.4, 0.24, 1.0], [box(M.stone)]);
  for (const [i, x] of [-2.2, 0.0].entries()) part(`window-n-${i}`, `Window (north ${i + 1})`, "office", [x - 0.4, 1.7, HALF_Z + 0.03], [0.9, 1.0, 0.06], [box(M.window, { castShadows: false })]);
  for (const [i, z] of [-1.1, 1.1].entries()) part(`window-w-${i}`, `Window (west ${i + 1})`, "office", [-HALF_X - 0.03, 1.7, z], [0.06, 1.0, 0.9], [box(M.window, { castShadows: false })]);
  part("sign", "Sign", "office", [0, WALL_H + 0.9, HALF_Z + 0.32], [2.4, 0.6, 0.06], [box(M.sign)]);
  add("lantern", "Wall Lantern", "office", [T([2.1, 2.4, HALF_Z + 0.25])]);
  part("lantern-glass", "Glass", "lantern", [0, 0, 0], [0.16, 0.24, 0.16], [box(M.glow, { castShadows: false })]);
  part("lantern-cap", "Cap", "lantern", [0, 0.15, 0], [0.22, 0.05, 0.22], [cyl(M.iron)]);
  add("lantern-light", "Lantern Light", "lantern", [T(), C("engine.Light", { type: "point", unit: "lumen", intensity: 320, color: [1, 0.72, 0.42, 1], range: 7, volumetricIntensity: 0.6 })]);
  // The signal mast by the west wall, with a yard and three flags.
  add("mast", "Signal Mast", "office", [T([-HALF_X - 1.2, 0, -HALF_Z + 0.6])]);
  part("mast-pole", "Pole", "mast", [0, 4.5, 0], [0.16, 9, 0.16], [cyl(M.spar)]);
  part("mast-yard", "Yard", "mast", [0, 7.4, 0], [0.08, 2.6, 0.08], [cyl(M.spar)], qAxis([1, 0, 0], 90));
  for (const [i, [z, mat]] of [[-1.0, M.flagRed], [1.0, M.flagYellow], [0, M.flagBlue]].entries()) {
    part(`flag-${i}`, `Signal Flag ${i + 1}`, "mast", [0.45, i === 2 ? 8.6 : 6.9, z], [0.8, 0.55, 0.02], [box(mat, { castShadows: true })], yawQ(90));
  }
  // The harbour master's board: a frame on two posts, and the world-space UI on its face (it reads upright seen from
  // the node's +Z, here the north, where people come from the yard).
  add("board", "Harbour Board", "office", [T([BOARD.x, BOARD.y, BOARD.z])]);
  const w = BOARD.width * BOARD.pixel, h = BOARD.height * BOARD.pixel, mid = 1.0 + h / 2;
  for (const s of [-1, 1]) part(`board-post-${s < 0 ? "w" : "e"}`, "Post", "board", [s * (w / 2 + 0.1), (mid + h / 2 + 0.2) / 2 - 0.6, -0.05], [0.14, mid + h / 2 + 0.2 + 1.2, 0.14], [box(M.wood)]);
  part("board-back", "Backing", "board", [0, mid, -0.06], [w + 0.2, h + 0.2, 0.08], [box(M.wood)]);
  part("board-roof", "Hood", "board", [0, mid + h / 2 + 0.2, 0.05], [w + 0.5, 0.06, 0.4], [box(M.roof)]);
  add("board-ui", "Board UI", "board", [
    T([0, mid, -0.01]),
    C("engine.UIView", { component: "asset:ui/HarbourBoard.svelte", mode: "world", referenceResolution: [BOARD.width, BOARD.height], pixelSize: BOARD.pixel, maxUpdateRate: 10 }),
    C("techdemo.HarbourBoard", { refreshSeconds: 0.25 }),
    // The office's keys (L latency, P loss, B rebind), on whenever the office is.
    C("engine.InputContext", { context: "input/office.input.json", priority: 20 }),
  ]);
}
const officePrefab = tool.prefab("office/office", office.nodes, "station 12: the harbour master's office (shapes, sign, signal mast) and its world-space board (UIView world, input context)");

// =====================================================================================================================
// The bay's regatta props: display sailboats, server-truth markers and course marks (prefabs)
// =====================================================================================================================

const boatPrefabs = BOATS.map((b) => {
  const { nodes, add, part } = prefabNodes();
  add("boat", `${b.name} Sailboat`, null, [
    T(),
    C("engine.Buoyancy", { mode: "kinematic", points: [[-0.6, 0, -2], [0.6, 0, -2], [-0.8, 0, 0], [0.8, 0, 0], [0, 0, 2.2]], follow: 3 }),
    C("engine.WaterWake", { fullSpeed: 4.5, width: 1.8, life: 2.4, bow: 2.4, stern: -2.3, foam: 0.6, ripples: 0.7, draft: 0.35 }),
  ]);
  part("hull", "Hull", "boat", [0, 0.05, -0.3], [1.6, 0.6, 3.8], [box(b.hull)]);
  part("bow", "Bow", "boat", [0, 0.05, 1.6], [1.13, 0.6, 1.13], [box(b.hull)], yawQ(45));
  part("deck", "Deck", "boat", [0, 0.37, -0.3], [1.44, 0.05, 3.6], [box(M.deck)]);
  part("mast", "Mast", "boat", [0, 3.4, 0.6], [0.1, 6, 0.1], [cyl(M.spar)]);
  part("boom", "Boom", "boat", [0, 1.15, -0.55], [0.08, 2.3, 0.08], [cyl(M.spar)], qAxis([1, 0, 0], 90));
  part("main-low", "Mainsail (foot)", "boat", [0, 2.45, -0.5], [0.03, 2.6, 2.2], [box(M.sail)]);
  part("main-high", "Mainsail (head)", "boat", [0, 4.85, 0.0], [0.03, 2.2, 1.2], [box(M.sail)]);
  part("jib", "Jib", "boat", [0, 2.6, 1.55], [0.03, 2.8, 0.9], [box(M.sail)]);
  part("pennant", "Pennant", "boat", [0, 6.5, 0.4], [0.02, 0.25, 0.5], [box(b.hull)]);
  return tool.prefab(`office/sailboat_${b.name.toLowerCase()}`, nodes, `station 12: the ${b.name.toLowerCase()} regatta sailboat on the bay (shapes, kinematic Buoyancy, WaterWake; posed from the client World)`);
});
const markerPrefabs = BOATS.map((b) => {
  const { nodes, add, part } = prefabNodes();
  add("marker", `Server Marker (${b.name.toLowerCase()})`, null, [T(), C("engine.Buoyancy", { mode: "kinematic", points: [[-0.25, 0, 0], [0.25, 0, 0], [0, 0, 0.25], [0, 0, -0.25]], follow: 4 })]);
  part("float", "Float", "marker", [0, 0, 0], [0.5, 0.35, 0.5], [cyl(M.iron)]);
  part("pole", "Pole", "marker", [0, 4.5, 0], [0.05, 9, 0.05], [cyl(M.iron)]);
  part("cap", "Glow", "marker", [0, 9.1, 0], [0.4, 0.4, 0.4], [ball(b.glow, { castShadows: false })]);
  add("light", "Light", "marker", [T([0, 9.1, 0]), C("engine.Light", { type: "point", unit: "lumen", intensity: 160, color: b.colour, range: 8, volumetricIntensity: 0.4 })]);
  return tool.prefab(`office/server_marker_${b.name.toLowerCase()}`, nodes, `station 12: where the server has the ${b.name.toLowerCase()} boat (a glowing marker, posed from the server World)`);
});
const markPrefab = (() => {
  const { nodes, add, part } = prefabNodes();
  add("mark", "Course Mark", null, [T(), C("engine.Buoyancy", { mode: "kinematic", points: [[-0.5, 0, 0], [0.5, 0, 0], [0, 0, 0.5], [0, 0, -0.5]], follow: 3 })]);
  part("float", "Float", "mark", [0, 0.1, 0], [1.3, 1.1, 1.3], [cyl(M.markOrange)]);
  part("top", "Top", "mark", [0, 0.75, 0], [0.9, 0.9, 0.9], [ball(M.markOrange)]);
  part("pole", "Pole", "mark", [0, 2.1, 0], [0.07, 2.4, 0.07], [cyl(M.iron)]);
  part("flag", "Flag", "mark", [0.35, 2.95, 0], [0.7, 0.45, 0.02], [box(M.flagRed)]);
  return tool.prefab("office/course_mark", nodes, "station 12: a regatta course mark (shapes, kinematic Buoyancy)");
})();

// =====================================================================================================================
// The regatta scene, loaded by both regatta Worlds (no renderers: neither draws)
// =====================================================================================================================

const regatta = [n("regatta", "Regatta", null, [T()])];
for (const b of BOATS) {
  const yaw = (b.heading * Math.PI) / 180;
  regatta.push(n(`boat-${b.name.toLowerCase()}`, `${b.name} Boat`, "regatta", [
    T([b.start[0], 0, b.start[1]], yawQ(b.heading)),
    C("net.Replicated", { mode: b.mode, group: "regatta", importance: 2 }),
    C("techdemo.RegattaBoat", { lane: b.lane, heading: r3(yaw), mark: 0, speed: b.speed, turnRate: b.turnRate }),
  ]));
}
MARKS.forEach(([x, z], i) => {
  const far = i === MARKS.length - 1;
  regatta.push(n(`mark-${i}`, `Mark ${i + 1}`, "regatta", [
    T([x, 0, z]),
    C("techdemo.RegattaMark", { order: i }),
    // The far mark is a ghost the server sends only near the boat a connection owns (interest management, ADR 0121).
    ...(far ? [C("net.Replicated", { relevantDistance: FAR_MARK_RELEVANCE, replicateTransform: true })] : []),
  ]));
});
tool.write("scenes/regatta.scene.json", { format: FORMAT, nodes: regatta }, "station 12: the regatta scene both regatta Worlds load (Replicated sailboats and marks, interest)");

// =====================================================================================================================
// Input: the office's action set and context
// =====================================================================================================================

tool.write("input/office.actions.json", { id: "techdemo.Office", actions: [{ name: "toggleLatency", type: "button" }, { name: "toggleLoss", type: "button" }, { name: "rebindLatency", type: "button" }] }, "station 12: the harbour board's action set");
tool.write("input/office.input.json", {
  name: "office",
  mappings: [
    { action: "toggleLatency", control: "<Keyboard>/l" },
    { action: "toggleLatency", control: "<Gamepad>/dpadLeft" },
    { action: "toggleLoss", control: "<Keyboard>/p" },
    { action: "toggleLoss", control: "<Gamepad>/dpadRight" },
    { action: "rebindLatency", control: "<Keyboard>/b" },
    { action: "rebindLatency", control: "<Gamepad>/dpadUp" },
  ],
}, "station 12: the office's input context (L latency, P loss, B rebind)");

// =====================================================================================================================
// Strings (en, fr, de)
// =====================================================================================================================

const rows = [
  ["office.station.name", "Harbour Master’s Office", "Capitainerie", "Hafenmeisterei"],
  [
    "office.station.features",
    "Networking in one page: a regatta raced in a server World and watched through a client World over a loopback link, with predicted and interpolated boats, interest management and switchable latency and loss. A world-space UI board, input rebinding, the debug link.",
    "Le réseau dans une seule page : une régate courue dans un monde serveur et suivie par un monde client sur un lien local, avec bateaux prédits et interpolés, gestion de l’intérêt, latence et pertes réglables. Un tableau d’interface dans la scène, la réaffectation des touches, le lien de débogage.",
    "Netzwerk in einer Seite: eine Regatta, in einer Server-Welt gesegelt und über eine Loopback-Verbindung in einer Client-Welt gezeigt, mit vorhergesagten und interpolierten Booten, Interest-Management sowie umschaltbarer Latenz und Paketverlust. Eine UI-Tafel in der Szene, Tastenbelegung, der Debug-Link.",
  ],
  ["office.board.title", "Harbour Master · Regatta", "Capitainerie · Régate", "Hafenmeister · Regatta"],
  [
    "office.board.subtitle",
    "Two boats race in a server World. The bay shows them as a client World sees them, over a link inside this page.",
    "Deux bateaux courent dans un monde serveur. La baie les montre tels qu’un monde client les voit, par un lien dans cette page.",
    "Zwei Boote segeln in einer Server-Welt. Die Bucht zeigt sie so, wie eine Client-Welt sie sieht, über eine Verbindung in dieser Seite.",
  ],
  ["office.board.latency", "Latency: {ms} ms (± {jitter} ms)", "Latence : {ms} ms (± {jitter} ms)", "Latenz: {ms} ms (± {jitter} ms)"],
  ["office.board.loss", "Packet loss: {percent} %", "Pertes de paquets : {percent} %", "Paketverlust: {percent} %"],
  ["office.board.toggle", "Change [{key}]", "Changer [{key}]", "Ändern [{key}]"],
  ["office.board.switching", "Reconnecting the client World…", "Reconnexion du monde client…", "Client-Welt verbindet neu …"],
  ["office.board.connecting", "The client World is connecting…", "Le monde client se connecte…", "Die Client-Welt verbindet sich …"],
  ["office.board.rtt", "Round trip the client measures: {ms} ms", "Aller-retour mesuré par le client : {ms} ms", "Vom Client gemessene Umlaufzeit: {ms} ms"],
  [
    "office.board.blue.predicted",
    "Blue, the client’s own: predicted. It sails ahead of its server marker and snaps back when a snapshot disagrees.",
    "Bleu, celui du client : prédit. Il devance sa balise serveur et se recale quand un instantané le contredit.",
    "Blau, das eigene Boot des Clients: vorhergesagt. Es segelt seiner Server-Markierung voraus und springt zurück, wenn ein Snapshot widerspricht.",
  ],
  [
    "office.board.blue.waiting",
    "Blue, the client’s own: waiting for the server to hand it over…",
    "Bleu, celui du client : en attente que le serveur le lui confie…",
    "Blau, das eigene Boot des Clients: wartet darauf, dass der Server es übergibt …",
  ],
  [
    "office.board.red",
    "Red, the server’s: interpolated. It trails its marker by the latency plus a 100 ms buffer.",
    "Rouge, celui du serveur : interpolé. Il suit sa balise avec la latence plus un tampon de 100 ms.",
    "Rot, das Boot des Servers: interpoliert. Es folgt seiner Markierung um die Latenz plus 100 ms Puffer.",
  ],
  [
    "office.board.mark.seen",
    "Far mark: relevant. Interest management sends it while the blue boat is near (its lamp is lit).",
    "Bouée lointaine : pertinente. La gestion de l’intérêt l’envoie tant que le bateau bleu est proche (sa lampe est allumée).",
    "Ferne Tonne: relevant. Das Interest-Management sendet sie, solange das blaue Boot nah ist (ihre Lampe leuchtet).",
  ],
  [
    "office.board.mark.hidden",
    "Far mark: not relevant. The blue boat is out of range, so the server doesn’t send it (its lamp is dark).",
    "Bouée lointaine : non pertinente. Le bateau bleu est trop loin, le serveur ne l’envoie pas (sa lampe est éteinte).",
    "Ferne Tonne: nicht relevant. Das blaue Boot ist zu weit weg, also sendet der Server sie nicht (ihre Lampe ist dunkel).",
  ],
  [
    "office.board.rebind",
    "Rebind: press [{key}], then the key you want for latency (now [{latencyKey}]). Settings › Controls rebinds the rest.",
    "Réaffecter : appuyez sur [{key}], puis sur la touche voulue pour la latence (actuellement [{latencyKey}]). Paramètres › Commandes pour le reste.",
    "Neu belegen: [{key}] drücken, dann die gewünschte Taste für die Latenz (jetzt [{latencyKey}]). Einstellungen › Steuerung für den Rest.",
  ],
  ["office.board.rebind.waiting", "Press a key or button for latency… (Esc cancels)", "Appuyez sur une touche ou un bouton pour la latence… (Échap annule)", "Taste oder Knopf für die Latenz drücken … (Esc bricht ab)"],
  [
    "office.board.debug",
    "Debug link: export with Debugging on, run the build, then type the pairing code it shows (F8 shows it again) into the desktop editor’s Connect dialog to profile it live.",
    "Lien de débogage : exportez avec le débogage activé, lancez le jeu, puis saisissez le code d’appairage qu’il affiche (F8 le réaffiche) dans la fenêtre Connecter de l’éditeur de bureau pour le profiler en direct.",
    "Debug-Link: mit aktiviertem Debugging exportieren, den Build starten und den angezeigten Kopplungscode (F8 zeigt ihn erneut) im Verbinden-Dialog des Desktop-Editors eingeben, um ihn live zu profilieren.",
  ],
  [
    "office.board.splitscreen",
    "Two local players on split screen aren’t part of this demo: it has one camera and one view.",
    "Deux joueurs locaux en écran partagé ne font pas partie de cette démo : elle a une caméra et une vue.",
    "Zwei lokale Spieler im geteilten Bildschirm gehören nicht zu dieser Demo: Sie hat eine Kamera und eine Ansicht.",
  ],
];
const STRINGS_NOTE = "harbour master's office and board strings";
tool.write("strings/office.strings.json", { format: "myco.strings@1", language: "en", strings: rows.map(([key, en]) => ({ key, text: en })) }, STRINGS_NOTE);
for (const [col, code] of [[2, "fr"], [3, "de"]]) {
  tool.write(`strings/office.${code}.strings.json`, { format: "myco.translation@1", language: code, strings: Object.fromEntries(rows.map((r) => [r[0], { text: r[col], status: "translated", source: null }])) }, `${STRINGS_NOTE} (${code})`);
}

// =====================================================================================================================
// project.json: the Worlds (ADR 0032, 0256) and the office's action set
// =====================================================================================================================

const projectPath = join(SAMPLE, "project.json");
const project = JSON.parse(readFileSync(projectPath, "utf8"));
const regattaWorld = (name) => ({ name, tags: ["client"], renders: false, input: false, scenes: ["scenes/regatta.scene.json"] });
const linkOptions = (l) => ({ path: l.key, latencyMs: l.latencyMs, jitterMs: l.jitterMs, loss: l.loss });
project.bootstrap = {
  worlds: [
    // The game: its scenes are the editor's open scene, or a build's main scene (no `scenes` here).
    { name: "Main" },
    // The regatta: a server World and the client World the bay shows; neither draws nor takes input.
    { name: "RegattaServer", tags: ["server"], renders: false, input: false, scenes: ["scenes/regatta.scene.json"], replication: { sendRate: 20 } },
    regattaWorld("RegattaClient"),
  ],
  links: [
    { from: "RegattaClient", to: "RegattaServer", transport: "loopback", options: linkOptions(LINKS[0]) },
    ...LINKS.map((l) => ({ from: l.world, to: "RegattaServer", transport: "loopback", options: linkOptions(l) })),
  ],
  // The board recreates the client World from one of these to change the link's conditions.
  templates: Object.fromEntries(LINKS.map((l) => [l.world, (({ name: _n, ...rest }) => rest)(regattaWorld(l.world))])),
};
const sets = project.input?.actionSets ?? [];
if (!sets.includes("input/office.actions.json")) sets.push("input/office.actions.json");
project.input = { ...(project.input ?? {}), actionSets: sets };
writeFileSync(projectPath, JSON.stringify(project, null, 2) + "\n");

// =====================================================================================================================
// Scene
// =====================================================================================================================

tool.add(inst("h-office", "Harbour Master's Office", officePrefab, null, [CX, FLOOR, CZ]));
tool.add(n("h-regatta", "Regatta (bay)", null, [
  T(),
  C("techdemo.RegattaView", { blueBoat: ref("h-boat-blue"), redBoat: ref("h-boat-red"), blueMarker: ref("h-marker-blue"), redMarker: ref("h-marker-red"), farMarkLamp: ref("h-mark-2-lamp") }),
]));
BOATS.forEach((b, i) => {
  const id = b.name.toLowerCase();
  tool.add(inst(`h-boat-${id}`, `${b.name} Sailboat`, boatPrefabs[i], "h-regatta", [b.start[0], 0, b.start[1]], yawQ(b.heading)));
  tool.add(inst(`h-marker-${id}`, `Server Marker (${id})`, markerPrefabs[i], "h-regatta", [b.start[0], 0, b.start[1]]));
});
MARKS.forEach(([x, z], i) => tool.add(inst(`h-mark-${i}`, `Course Mark ${i + 1}`, markPrefab, "h-regatta", [x, 0, z])));
// The far mark's lamp: lit while the client World is sent that mark (RegattaView turns it on and off).
tool.add(n("h-mark-2-lamp", "Far Mark Lamp", "h-mark-2", [T([0, 3.5, 0])], { active: false }));
tool.add(n("h-mark-2-lamp-glow", "Glow", "h-mark-2-lamp", [T([0, 0, 0], ID, 0.35), ball(M.markLamp, { castShadows: false })]));
tool.add(n("h-mark-2-lamp-light", "Light", "h-mark-2-lamp", [T(), C("engine.Light", { type: "point", unit: "lumen", intensity: 400, color: [1, 0.85, 0.5, 1], range: 14, volumetricIntensity: 0.8 })]));
// The station's viewpoint: above the yard's south end, looking south-west over the board to the course on the bay.
tool.add(n("h-station-12", "Station 12: The Harbour Master's Office", "viewpoints", [T([CX - 2, FLOOR + 7, CZ + 15], viewQ(-158, -12))]));
tool.mergeScene();
tool.writeLicences("Harbour master's office and regatta (M7b)");
console.log(`${tool.written.length} files, ${tool.nodes.length} scene nodes; floor at ${FLOOR} m, board ${(BOARD.width * BOARD.pixel).toFixed(2)} × ${(BOARD.height * BOARD.pixel).toFixed(2)} m`);
