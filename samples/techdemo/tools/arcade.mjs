// Builds station 8, the arcade cabinet in the tavern's back corner and its 2D mini-game "Harbour Runner" (milestone M6,
// docs/design/techdemo/plan.md §1.10, §2.2 row 8). Run by hand, never by the build, after tavern.mjs:
//
//   node samples/techdemo/tools/arcade.mjs
//
// It writes:
// - pixel art, drawn here from seeded code (no source data): a tile atlas and a sprite atlas, each with a normal map (the
//   sidecar's `secondaryTextures`, ADR 0414), slice outlines for shadow casters, the runner's flipbooks and the gull's 2D
//   skin (bones, mesh, weights; ADR 0371); the full-frame dusk backdrop, a lamp cookie for the sprite light, the title
//   and prompt text and the cabinet's marquee;
// - the level, authored as an LDtk 1.5 project (`levels/harbour-runner.ldtk`: an IntGrid collision layer with its baked
//   auto-layer tiles, a decor tile layer and entities), then imported once through the engine's own Tiled/LDtk importer
//   (ADR 0438: `parseLdtkProject` + `writeNative`, bundled from src/ with esbuild) into a tileset, an IntGrid tileset and
//   a prefab per level. The importer puts every layer on the "Default" sorting layer and drops LDtk's layer parallax
//   (build log, engine gaps), so this tool then sets the imported layers' sorting layers, as one would in the Inspector;
// - the native harbour tileset (sea terrain with neighbour patterns, animated wave tiles, weighted variants; clouds and
//   a town skyline for the parallax sky) and its two Tilemaps, the sea painted with the engine's own auto-tiler;
// - the mini-game prefab (orthographic pixel-perfect camera into `textures/arcade/arcade.rendertexture.json`, 2D lights of
//   every kind, shadow casters, the runner, crates, gulls, decals), placed high above and far off the bay (build log,
//   spike 1: sky and fog reach render-texture cameras), and the gull's flap clip;
// - the cabinet prefab (built-in shapes, the CRT screen material on `shaders/crt.shader.json`, the Arcade input context)
//   and the arcade's input action set and context, and sound generators (ADR 0360) for the bleeps;
// - scene nodes with ids starting "a-" (re-running replaces them) and its block of LICENSES.md.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { C, ID, T, Tool, cube, cylinder, inst, mesh, n, qAxis, r3, ref, seeded, sphere, viewQ, yawQ } from "./scenekit.mjs";
import { REPO, SAMPLE, encodePng } from "./lib.mjs";

const tool = new Tool("arcade", "a-");
const sceneNow = JSON.parse(readFileSync(join(SAMPLE, "scenes/main.scene.json"), "utf8"));
if (!sceneNow.nodes.some((x) => x.id === "t-tavern")) throw new Error("run tavern.mjs first: the cabinet stands in the tavern");

// The engine's importer, auto-tiler, scene formatter and sound generator presets, bundled from src/ (no copies).
const bundle = await build({
  stdin: {
    contents: [
      'export { parseLdtkProject } from "./src/plugins/tilemaps/editor/import/ldtk";',
      'export { writeNative, intGridKey } from "./src/plugins/tilemaps/editor/import/nativeWriter";',
      'export { encodeLayer } from "./src/plugins/tilemaps/editor/import/nativeFiles";',
      'export { paintTerrain } from "./src/plugins/tilemaps/runtime/autotile";',
      'export { Tileset, parseTileset } from "./src/plugins/tilemaps/runtime/tileset";',
      'export { formatSceneJSON } from "./src/editor/document/format";',
      'export { applyBlipPreset } from "./src/engine/audio/generators/blipPresets";',
      'export { emptyGeneratorBody, formatGenerator } from "./src/engine/audio/generators/format";',
    ].join("\n"),
    resolveDir: REPO,
    loader: "ts",
  },
  bundle: true,
  format: "esm",
  platform: "node",
  target: "es2022", // lowers the components' standard decorators
  write: false,
  logLevel: "error",
  // nativeFiles.ts takes `formatSceneJSON` from the editor SDK barrel; point it at the module that defines it.
  plugins: [{ name: "sdk", setup: (b) => b.onResolve({ filter: /editor\/sdk$/ }, () => ({ path: join(REPO, "src/editor/document/format.ts") })) }],
});
const E = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`);

// =====================================================================================================================
// Pixel art
// =====================================================================================================================

const PPU = 16;
const hex = (s) => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16), s.length > 7 ? parseInt(s.slice(7, 9), 16) : 255];
const P = Object.fromEntries(
  Object.entries({
    ink: "#1a1226", stoneD: "#3f3550", stone: "#5e5170", stoneL: "#7f7193", stoneH: "#a395b0",
    mossD: "#3d6b3a", moss: "#5f9a48", mossL: "#93c45c",
    woodD: "#4a2c22", wood: "#7a4a30", woodL: "#a8703f", woodH: "#cf9a5a",
    waterD: "#173a5e", water: "#23608a", waterL: "#3f8fb5", foam: "#d8f2ee",
    cloud: "#f6c3b0", cloudL: "#ffe2cf", cloudD: "#d6909a",
    town: "#4a2f5e", townL: "#63407a", window: "#ffcf6a",
    rope: "#c8a26a", iron: "#2e2a36", ironL: "#57506a", lamp: "#ffe08a", lampH: "#fff6d0",
    skin: "#f2c08f", shirtW: "#eef0f6", shirtB: "#3a5fb0", scarf: "#d8404a", pants: "#2b2f48", hat: "#f4f4f8", hatB: "#2a3f8a", boot: "#3a2420",
    gullW: "#f4f2ee", gullG: "#b8bcc8", gullD: "#6a6e7e", beak: "#f0a030",
    tar: "#2a1e30", tarL: "#4b3a55", paint: "#e05a8a", flag: "#e8483c", gold: "#ffd24a",
  }).map(([k, v]) => [k, hex(v)]),
);

class Img {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.d = new Uint8Array(w * h * 4);
  }
  set(x, y, c) {
    if (!c || x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const o = (y * this.w + x) * 4;
    this.d.set(c.length === 4 ? c : [...c, 255], o);
  }
  get(x, y) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return [0, 0, 0, 0];
    const o = (y * this.w + x) * 4;
    return [...this.d.subarray(o, o + 4)];
  }
  alpha(x, y) {
    return this.get(x, y)[3];
  }
  rect(x, y, w, h, c) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c);
  }
  /** A filled ellipse centred on (cx, cy) with radii (rx, ry). */
  oval(cx, cy, rx, ry, c) {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++)
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) if (((x + 0.5 - cx) / rx) ** 2 + ((y + 0.5 - cy) / ry) ** 2 <= 1) this.set(x, y, c);
  }
  /** An ink outline round the opaque pixels of a box (inside the box). */
  outline(x0, y0, w, h, c = P.ink) {
    const mark = [];
    for (let y = y0; y < y0 + h; y++)
      for (let x = x0; x < x0 + w; x++) {
        if (this.alpha(x, y)) continue;
        const near = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => {
          const nx = x + dx, ny = y + dy;
          return nx >= x0 && ny >= y0 && nx < x0 + w && ny < y0 + h && this.alpha(nx, ny) && this.get(nx, ny).join() !== c.join();
        });
        if (near) mark.push([x, y]);
      }
    for (const [x, y] of mark) this.set(x, y, c);
  }
  png() {
    return new Uint8Array(encodePng(this.w, this.h, 4, 8, this.d));
  }
}

/**
 * A tangent-space normal map (OpenGL, +Y up, ADR 0414) from the image: height from luminance, plus a bevel inside each
 * sprite's alpha edge; neighbours are read within each rect so tiles and sprites don't bleed into each other.
 */
function normalMap(img, rects, { bevel = [], strength = 2.2 } = {}) {
  const out = new Img(img.w, img.h);
  out.rect(0, 0, img.w, img.h, [128, 128, 255, 255]);
  for (const [rx, ry, rw, rh] of rects) {
    const isBevel = bevel.some(([bx, by, bw, bh]) => bx === rx && by === ry && bw === rw && bh === rh);
    const h = (x, y) => {
      x = Math.min(rx + rw - 1, Math.max(rx, x));
      y = Math.min(ry + rh - 1, Math.max(ry, y));
      const [r, g, b, a] = img.get(x, y);
      if (!a) return 0;
      let v = (0.3 * r + 0.55 * g + 0.15 * b) / 255;
      if (isBevel) {
        let d = 3;
        for (let k = 1; k < 3 && d === 3; k++) if (!img.alpha(x + k, y) || !img.alpha(x - k, y) || !img.alpha(x, y + k) || !img.alpha(x, y - k)) d = k;
        v = 0.45 * v + 0.55 * (d / 3);
      }
      return v;
    };
    for (let y = ry; y < ry + rh; y++)
      for (let x = rx; x < rx + rw; x++) {
        if (!img.alpha(x, y)) continue;
        const nx = (h(x - 1, y) - h(x + 1, y)) * strength, ny = (h(x, y + 1) - h(x, y - 1)) * strength;
        const l = Math.hypot(nx, ny, 1);
        out.set(x, y, [Math.round((nx / l * 0.5 + 0.5) * 255), Math.round((ny / l * 0.5 + 0.5) * 255), Math.round((1 / l * 0.5 + 0.5) * 255), 255]);
      }
  }
  return out;
}

// --- A 5×7 pixel font --------------------------------------------------------------------------------------------------
const GLYPHS = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};
/** Text at (x, y), `scale` pixels per font pixel, coloured by row (`colour(row)`), with a one-pixel ink shadow. */
function text(img, x, y, s, colour, scale = 1) {
  for (const pass of ["shadow", "fill"])
    [...s].forEach((ch, i) => {
      GLYPHS[ch].forEach((row, j) =>
        [...row].forEach((bit, k) => {
          if (bit !== "1") return;
          const ox = pass === "shadow" ? scale : 0;
          img.rect(x + (i * 6 + k) * scale + ox, y + j * scale + ox, scale, scale, pass === "shadow" ? P.ink : colour(j));
        }),
      );
    });
}
const textWidth = (s, scale = 1) => (s.length * 6 - 1) * scale + scale;

// --- The tile atlas (16 px tiles, 8 columns × 6 rows) -------------------------------------------------------------------
const TILE = 16, TCOLS = 8, TROWS = 6;
const tiles = new Img(TCOLS * TILE, TROWS * TILE);
const tileNames = [];
const tileAt = (i) => [(i % TCOLS) * TILE, Math.floor(i / TCOLS) * TILE];
const named = (i, name) => (tileNames[i] = name);

// Quay stone, 16 tiles by which sides have stone beside them (N 1, E 2, S 4, W 8): LDtk's auto-layer rules pick these.
for (let mask = 0; mask < 16; mask++) {
  const [ox, oy] = tileAt(mask);
  const N = mask & 1, Ee = mask & 2, S = mask & 4, W = mask & 8;
  const rand = seeded(100 + mask);
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 16; x++) {
      const row = Math.floor(y / 4), joint = (x + (row % 2) * 4) % 8 === 7;
      let c = y % 4 === 3 || joint ? P.stoneD : (x + (row % 2) * 4) % 8 === 0 && y % 4 === 0 ? P.stoneL : P.stone;
      if (c === P.stone && rand() < 0.08) c = rand() < 0.5 ? P.stoneL : P.stoneD;
      tiles.set(ox + x, oy + y, c);
    }
  if (!N) {
    for (let x = 0; x < 16; x++) {
      tiles.set(ox + x, oy, P.mossL);
      tiles.set(ox + x, oy + 1, P.moss);
      tiles.set(ox + x, oy + 2, (x * 7) % 5 === 0 ? P.moss : P.mossD);
      if ((x * 5) % 7 === 0) tiles.set(ox + x, oy + 3, P.mossD);
    }
  }
  if (!W) for (let y = 0; y < 16; y++) tiles.set(ox, oy + y, P.ink), tiles.set(ox + 1, oy + y, y < 3 && !N ? P.moss : P.stoneD);
  if (!Ee) for (let y = 0; y < 16; y++) tiles.set(ox + 15, oy + y, P.ink), tiles.set(ox + 14, oy + y, y < 3 && !N ? P.mossD : P.stoneD);
  if (!S) for (let x = 0; x < 16; x++) tiles.set(ox + x, oy + 15, P.ink);
  if (!N && !W) tiles.set(ox, oy, [0, 0, 0, 0]);
  if (!N && !Ee) tiles.set(ox + 15, oy, [0, 0, 0, 0]);
  named(mask, `quay_${mask}`);
}
// Planks: one-way platforms (left end, middle, right end, single), with posts at the ends.
for (let k = 0; k < 4; k++) {
  const [ox, oy] = tileAt(16 + k);
  for (let x = 0; x < 16; x++) {
    tiles.set(ox + x, oy, P.woodH);
    for (let y = 1; y < 4; y++) tiles.set(ox + x, oy + y, x % 8 === 7 ? P.woodD : y === 1 ? P.woodL : P.wood);
    tiles.set(ox + x, oy + 4, P.woodD);
    tiles.set(ox + x, oy + 5, P.ink);
  }
  tiles.set(ox + 3, oy + 2, P.ironL), tiles.set(ox + 12, oy + 2, P.ironL);
  const posts = k === 0 ? [2] : k === 2 ? [12] : k === 3 ? [2, 12] : [];
  for (const px of posts) for (let y = 5; y < 16; y++) tiles.set(ox + px, oy + y, P.ink), tiles.set(ox + px + 1, oy + y, P.woodD), tiles.set(ox + px + 2, oy + y, P.ink);
  named(16 + k, ["plank_l", "plank_m", "plank_r", "plank_single"][k]);
}
// Decor: barrel, bollard, rope coil, net.
{
  let [ox, oy] = tileAt(20);
  tiles.oval(ox + 8, oy + 9, 6, 7, P.wood);
  for (let y = 3; y < 16; y++) for (let x = 3; x < 13; x++) if (tiles.alpha(ox + x, oy + y) && x % 4 === 1) tiles.set(ox + x, oy + y, P.woodD);
  for (const y of [5, 12]) for (let x = 2; x < 14; x++) if (tiles.alpha(ox + x, oy + y)) tiles.set(ox + x, oy + y, P.ironL);
  tiles.outline(ox, oy, 16, 16);
  named(20, "barrel");
  [ox, oy] = tileAt(21);
  tiles.rect(ox + 5, oy + 6, 6, 10, P.iron);
  tiles.oval(ox + 8, oy + 6, 4, 2.5, P.ironL);
  tiles.rect(ox + 4, oy + 9, 8, 2, P.rope);
  tiles.outline(ox, oy, 16, 16);
  named(21, "bollard");
  [ox, oy] = tileAt(22);
  tiles.oval(ox + 8, oy + 12, 7, 4, P.rope);
  tiles.oval(ox + 8, oy + 12, 4, 2, P.woodL);
  tiles.oval(ox + 8, oy + 12, 2, 1, P.rope);
  tiles.outline(ox, oy, 16, 16);
  named(22, "rope");
  [ox, oy] = tileAt(23);
  for (let y = 4; y < 16; y++) for (let x = 1; x < 15; x++) if ((x + y) % 4 === 0 || (x - y + 16) % 4 === 0) tiles.set(ox + x, oy + y, P.rope);
  for (let x = 1; x < 15; x++) tiles.set(ox + x, oy + 4, P.woodL);
  named(23, "net");
}
// Water: four frames of the surface's swell and two body frames in two variants (plain, weed and bubbles).
for (let f = 0; f < 4; f++) {
  const [ox, oy] = tileAt(24 + f);
  for (let x = 0; x < 16; x++) {
    const s = Math.sin(((x + f * 4) / 16) * Math.PI * 2), crest = 5 + Math.round(1.6 * s);
    for (let y = crest; y < 16; y++) tiles.set(ox + x, oy + y, y < crest + 2 ? P.waterL : y > 11 && (x + y) % 2 ? P.waterD : P.water);
    if (s > 0.55) tiles.set(ox + x, oy + crest - 1, P.foam);
    if (s > 0.2) tiles.set(ox + x, oy + crest, P.foam);
  }
  named(24 + f, `water_top_${f}`);
}
for (let v = 0; v < 2; v++)
  for (let f = 0; f < 2; f++) {
    const [ox, oy] = tileAt(28 + v * 2 + f);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) tiles.set(ox + x, oy + y, (x + y + f) % 2 && y > 6 ? P.waterD : P.water);
    const sparkle = [[3, 4], [11, 9], [7, 13]];
    for (const [sx, sy] of sparkle) tiles.set(ox + ((sx + f * 3) % 16), oy + sy, P.waterL);
    if (v === 1) {
      for (let y = 6; y < 16; y++) tiles.set(ox + 4 + Math.round(Math.sin(y / 2 + f) * 1), oy + y, P.mossD), tiles.set(ox + 11 + Math.round(Math.cos(y / 2 + f)), oy + y + 2, P.mossD);
      tiles.set(ox + 8, oy + 8 - f * 3, P.foam), tiles.set(ox + 9, oy + 5 - f * 3, P.waterL);
    }
    named(28 + v * 2 + f, `water_body_${v ? "b" : "a"}${f}`);
  }
// Sky: cloud pieces (two middles) and a town skyline (three roofs and the lighthouse).
{
  const cloud = (i, parts) => {
    const [ox, oy] = tileAt(i);
    for (const [cx, cy, rx, ry] of parts) tiles.oval(ox + cx, oy + cy, rx, ry, P.cloud);
    for (let y = 0; y < 16; y++)
      for (let x = 0; x < 16; x++) {
        if (!tiles.alpha(ox + x, oy + y)) continue;
        if (!tiles.alpha(ox + x, oy + y - 2)) tiles.set(ox + x, oy + y, P.cloudL);
        else if (!tiles.alpha(ox + x, oy + y + 1)) tiles.set(ox + x, oy + y, P.cloudD);
      }
  };
  cloud(32, [[14, 10, 7, 4], [10, 12, 5, 3]]);
  cloud(33, [[4, 10, 6, 4], [11, 8, 6, 5], [8, 12, 9, 3]]);
  cloud(34, [[2, 10, 7, 4], [6, 12, 5, 3]]);
  cloud(35, [[5, 11, 6, 3], [12, 9, 5, 4], [8, 12, 9, 3]]);
  ["cloud_l", "cloud_m", "cloud_r", "cloud_m2"].forEach((name, k) => named(32 + k, name));
  const house = (i, draw) => {
    const [ox, oy] = tileAt(i);
    draw((x, y, w, h, c = P.town) => tiles.rect(ox + x, oy + y, w, h, c));
  };
  house(36, (r) => {
    r(1, 8, 14, 8);
    for (let k = 0; k < 7; k++) r(1 + k, 8 - k, 14 - 2 * k, 1);
    r(4, 11, 2, 2, P.window), r(10, 11, 2, 2, P.window);
  });
  house(37, (r) => {
    r(0, 6, 16, 10, P.townL);
    r(11, 2, 3, 4, P.townL);
    r(3, 9, 2, 2, P.window), r(8, 9, 2, 2, P.window), r(12, 12, 2, 2, P.window);
  });
  house(38, (r) => {
    r(0, 10, 7, 6), r(8, 7, 8, 9);
    for (let k = 0; k < 3; k++) r(k, 10 - k, 7 - 2 * k, 1), r(8 + k, 7 - k, 8 - 2 * k, 1);
    r(2, 12, 2, 2, P.window), r(11, 10, 2, 2, P.window);
  });
  house(39, (r) => {
    r(6, 4, 4, 12), r(5, 2, 6, 2), r(7, 0, 2, 2, P.lamp), r(7, 7, 2, 1, P.window), r(7, 11, 2, 1, P.window);
  });
  ["roof_a", "roof_b", "roof_c", "lighthouse"].forEach((name, k) => named(36 + k, name));
}
// Lamp post (top, pole), sign, grass tuft, goal flag.
{
  let [ox, oy] = tileAt(40);
  tiles.rect(ox + 7, oy + 10, 2, 6, P.iron);
  tiles.rect(ox + 4, oy + 2, 8, 9, P.iron);
  tiles.rect(ox + 5, oy + 4, 6, 6, P.lamp);
  tiles.rect(ox + 7, oy + 5, 2, 3, P.lampH);
  tiles.rect(ox + 3, oy + 1, 10, 2, P.ironL);
  tiles.rect(ox + 7, oy, 2, 1, P.iron);
  named(40, "lamp_top");
  [ox, oy] = tileAt(41);
  tiles.rect(ox + 7, oy, 2, 16, P.iron);
  tiles.rect(ox + 7, oy, 1, 16, P.ironL);
  tiles.rect(ox + 5, oy + 14, 6, 2, P.iron);
  named(41, "lamp_pole");
  [ox, oy] = tileAt(42);
  tiles.rect(ox + 7, oy + 8, 2, 8, P.woodD);
  tiles.rect(ox + 1, oy + 2, 14, 7, P.woodL);
  tiles.rect(ox + 2, oy + 3, 12, 5, P.wood);
  tiles.rect(ox + 7, oy + 4, 2, 3, P.gold), tiles.rect(ox + 5, oy + 5, 6, 1, P.gold);
  tiles.outline(ox, oy, 16, 16);
  named(42, "sign");
  [ox, oy] = tileAt(43);
  for (const [x, h] of [[3, 3], [5, 5], [6, 4], [9, 6], [10, 3], [12, 4]]) tiles.rect(ox + x, oy + 16 - h, 1, h, h > 4 ? P.mossL : P.moss);
  named(43, "grass");
  [ox, oy] = tileAt(44);
  tiles.rect(ox + 3, oy, 2, 16, P.ironL);
  tiles.rect(ox + 5, oy + 1, 9, 6, P.flag);
  tiles.rect(ox + 5, oy + 1, 9, 1, P.gold);
  named(44, "flag");
}

// --- The sprite atlas (128 × 64) ----------------------------------------------------------------------------------------
const sprites = new Img(128, 64);
const RUNNER = ["idle_0", "idle_1", "run_0", "run_1", "run_2", "run_3", "jump", "fall"];
RUNNER.forEach((name, i) => {
  const ox = i * 16, oy = 0, bob = name === "idle_1" || name === "run_1" || name === "run_3" ? 1 : 0;
  const r = (x, y, w, h, c) => sprites.rect(ox + x, oy + y + bob, w, h, c);
  // Legs and boots first (the body covers their tops).
  const legs = { idle_0: [[5, 0], [9, 0]], idle_1: [[5, 0], [9, 0]], run_0: [[3, 0], [10, -1]], run_1: [[6, 0], [8, 0]], run_2: [[9, -1], [4, 0]], run_3: [[7, 0], [7, 0]], jump: [[4, -2], [9, -3]], fall: [[3, 0], [11, 0]] }[name];
  for (const [lx, lift] of legs) {
    r(lx, 17 + lift, 2, 5, P.pants);
    r(lx - (name.startsWith("run") ? 0 : 0), 21 + lift, 3, 2, P.boot);
  }
  r(4, 10, 8, 8, P.shirtW);
  for (const y of [11, 13, 15]) r(4, y, 8, 1, P.shirtB);
  r(4, 10, 8, 1, P.scarf), r(10, 11, 2, 3, P.scarf);
  const arms = { idle_0: [2, 12], idle_1: [2, 12], run_0: [1, 11], run_1: [2, 12], run_2: [3, 13], run_3: [2, 12], jump: [1, 8], fall: [1, 7] }[name];
  r(arms[0], arms[1], 2, 4, P.shirtB), r(arms[0], arms[1] + 4, 2, 1, P.skin);
  r(12, arms[1], 2, 4, P.shirtB), r(12, arms[1] + 4, 2, 1, P.skin);
  r(5, 3, 7, 7, P.skin);
  r(10, 5, 1, 2, P.ink); // eye (facing right)
  r(11, 8, 1, 1, P.scarf);
  r(4, 1, 9, 3, P.hat), r(4, 3, 9, 1, P.hatB), r(12, 3, 2, 1, P.hatB);
  sprites.outline(ox, oy, 16, 24);
});
// Crate.
{
  const [ox, oy] = [0, 24];
  sprites.rect(ox + 1, oy + 1, 14, 14, P.wood);
  for (const y of [5, 10]) sprites.rect(ox + 1, oy + y, 14, 1, P.woodD);
  for (let k = 0; k < 12; k++) sprites.set(ox + 2 + k, oy + 2 + k, P.woodL), sprites.set(ox + 13 - k, oy + 2 + k, P.woodL);
  sprites.rect(ox + 1, oy + 1, 14, 1, P.woodH);
  for (const [x, y] of [[1, 1], [13, 1], [1, 13], [13, 13]]) sprites.rect(ox + x, oy + y, 2, 2, P.ironL);
  sprites.outline(ox, oy, 16, 16);
}
// The gull: body (24 × 16) and two wings (16 × 8) for its 2D skeleton.
{
  const [ox, oy] = [16, 24];
  sprites.oval(ox + 11, oy + 9, 8, 4.5, P.gullW);
  sprites.oval(ox + 18, oy + 6, 3.5, 3.5, P.gullW);
  for (let k = 0; k < 5; k++) sprites.rect(ox + 1 + k, oy + 8 + Math.floor(k / 2), 3, 1, P.gullG);
  sprites.rect(ox + 6, oy + 12, 9, 1, P.gullG);
  sprites.rect(ox + 21, oy + 6, 3, 1, P.beak), sprites.rect(ox + 21, oy + 7, 2, 1, P.beak);
  sprites.set(ox + 19, oy + 5, P.ink);
  sprites.rect(ox + 10, oy + 14, 1, 1, P.beak), sprites.rect(ox + 13, oy + 14, 1, 1, P.beak);
  sprites.outline(ox, oy, 24, 16);
  for (const [wy, base, tip] of [[24, P.gullG, P.gullD], [32, P.gullD, P.ink]]) {
    const wx = 40;
    for (let x = 0; x < 15; x++) {
      const half = Math.max(1, Math.round(3.2 * (1 - x / 16)));
      for (let y = 4 - half; y < 4 + half - (x > 9 ? 1 : 0); y++) sprites.set(wx + x, wy + y, x > 10 ? tip : y === 4 - half ? P.gullW : base);
    }
    sprites.outline(wx, wy, 16, 8);
  }
}
// Splats (tar, ink, gull mess) for the 2D decals.
for (let k = 0; k < 3; k++) {
  const [ox, oy] = [56 + k * 16, 24];
  const rand = seeded(500 + k);
  const c = [P.tar, P.paint, P.gullW][k], c2 = [P.tarL, P.scarf, P.gullG][k];
  sprites.oval(ox + 8, oy + 8, 4 + rand() * 2, 3 + rand() * 2, c);
  for (let d = 0; d < 7; d++) {
    const a = rand() * Math.PI * 2, rr = 5 + rand() * 2.5;
    sprites.oval(ox + 8 + Math.cos(a) * rr, oy + 8 + Math.sin(a) * rr, 0.8 + rand(), 0.8 + rand(), c);
  }
  sprites.set(ox + 7, oy + 7, c2), sprites.set(ox + 9, oy + 6, c2);
}

// --- Backdrop, lamp cookie, text, marquee ---------------------------------------------------------------------------------
const BAYER = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]];
const backdrop = new Img(480, 270);
{
  const bands = ["#1d1538", "#2b1d4a", "#4a2462", "#7a2e6e", "#b0446e", "#d8646a", "#f08a5c", "#f8b060"].map(hex);
  const horizon = 205;
  for (let y = 0; y < 270; y++)
    for (let x = 0; x < 480; x++) {
      const t = Math.min(0.999, Math.max(0, y / horizon)) * (bands.length - 1);
      const i = Math.floor(t), f = t - i;
      backdrop.set(x, y, f * 16 > BAYER[y % 4][x % 4] + 0.5 ? bands[Math.min(bands.length - 1, i + 1)] : bands[i]);
    }
  const sun = hex("#ffe0a0"), sunEdge = hex("#ffc070");
  for (let y = 150; y < horizon; y++)
    for (let x = 300; x < 400; x++) {
      const d = Math.hypot(x - 350, y - 190);
      if (d < 40 && !(y > 182 && (y - 182) % 6 < (y - 182) / 6)) backdrop.set(x, y, d > 36 ? sunEdge : sun);
    }
  for (let y = horizon; y < 270; y++) for (let x = 0; x < 480; x++) backdrop.set(x, y, (x + y) % 2 ? P.waterD : P.water);
  const rand = seeded(9);
  for (let k = 0; k < 70; k++) backdrop.set(Math.floor(rand() * 480), Math.floor(rand() * 90), rand() < 0.3 ? P.lampH : hex("#c8b8e8"));
}
const cookie = new Img(32, 32);
for (let y = 0; y < 32; y++)
  for (let x = 0; x < 32; x++) {
    const d = Math.hypot(x - 15.5, y - 15.5) / 16;
    const frame = Math.abs(x - 15.5) < 1.2 || Math.abs(y - 15.5) < 1.2;
    const a = Math.max(0, 1 - d) ** 1.5 * (frame ? 0.25 : 1);
    cookie.set(x, y, [255, 230, 180, Math.round(a * 255)]);
  }
const textImg = new Img(96, 20);
text(textImg, 1, 1, "HARBOUR RUNNER", (j) => (j < 3 ? P.gold : P.beak));
text(textImg, 1, 11, "PRESS ENTER", () => P.foam);
const marquee = new Img(128, 32);
{
  for (let y = 0; y < 32; y++) for (let x = 0; x < 128; x++) marquee.set(x, y, (x + y) % 2 && (y < 2 || y > 29) ? P.gold : P.town);
  const colour = (j) => [P.lampH, P.gold, P.gold, P.beak, P.beak, P.flag, P.flag][j];
  text(marquee, Math.floor((128 - textWidth("HARBOUR", 2)) / 2), 1, "HARBOUR", colour, 2);
  text(marquee, Math.floor((128 - textWidth("RUNNER", 1)) / 2) + 20, 17, "RUNNER", colour, 2);
}

// --- Writing the images and their sidecars ----------------------------------------------------------------------------
const TEX = "textures/arcade";
const tileRects = tileNames.map((_, i) => [...tileAt(i), TILE, TILE]);
tool.write(`${TEX}/harbour_tiles.png`, tiles.png(), "Harbour Runner's tile atlas (pixel art drawn by the tool)");
tool.write(`${TEX}/harbour_tiles_n.png`, normalMap(tiles, tileRects.filter((_, i) => tileNames[i])).png(), "the tile atlas's normal map (from its luminance)");
const tileSlices = tileNames.flatMap((name, i) => (name ? [{ name, rect: tileRects[i], pivot: [0.5, 0.5] }] : []));
tool.write(`${TEX}/harbour_tiles.png.meta.json`, { format: "myco.import@1", pixelsPerUnit: PPU, filter: "point", mipmaps: false, secondaryTextures: { normalMap: `asset:${TEX}/harbour_tiles_n.png` }, sprites: tileSlices }, "slices of the tile atlas (the LDtk import reuses them), its normal map");

const SPR = {
  ...Object.fromEntries(RUNNER.map((name, i) => [name, [i * 16, 0, 16, 24]])),
  crate: [0, 24, 16, 16],
  gull_body: [16, 24, 24, 16],
  wing_near: [40, 24, 16, 8],
  wing_far: [40, 32, 16, 8],
  splat_tar: [56, 24, 16, 16],
  splat_paint: [72, 24, 16, 16],
  splat_gull: [88, 24, 16, 16],
};
const sprRects = Object.values(SPR);
tool.write(`${TEX}/harbour_sprites.png`, sprites.png(), "Harbour Runner's sprite atlas: runner, crate, gull, splats (pixel art drawn by the tool)");
tool.write(`${TEX}/harbour_sprites_n.png`, normalMap(sprites, sprRects, { bevel: sprRects }).png(), "the sprite atlas's normal map (luminance and an alpha bevel)");
// Outlines in slice pixels, y up (ADR 0414): the runner's body, the crate's box; shadow casters follow them.
const runnerOutline = [[[4, 0], [12, 0], [13, 8], [13, 22], [11, 23], [5, 23], [3, 22], [3, 8]]];
const RAD = Math.PI / 180;
const flap = (a) => [0, 0, +Math.sin((a * RAD) / 2).toFixed(6), +Math.cos((a * RAD) / 2).toFixed(6)];
const GULL_BONES = [
  { name: "body", position: [12, 8], length: 8 },
  { name: "wing_far", parent: "body", position: [1, 4], rotation: 120, length: 13 },
  { name: "wing_near", parent: "body", position: [-1, 3], rotation: 110, length: 14 },
];
const rectMesh = (w, h) => ({ vertices: [0, 0, w, 0, w, h, 0, h], triangles: [0, 1, 2, 0, 2, 3] });
const spriteSlices = Object.entries(SPR).map(([name, rect]) => {
  const s = { name, rect, pivot: [0.5, 0.5] };
  if (RUNNER.includes(name)) s.outline = runnerOutline;
  if (name === "crate") s.outline = [[[1, 1], [15, 1], [15, 15], [1, 15]]];
  if (name === "gull_body") s.skin = { bones: GULL_BONES, mesh: rectMesh(24, 16), weights: [[0, 1], [0, 1], [0, 1], [0, 1]] };
  if (name === "wing_near" || name === "wing_far") s.skin = { bones: [{ name, position: [1, 4], length: 14 }], mesh: rectMesh(16, 8), weights: [[0, 1], [0, 1], [0, 1], [0, 1]] };
  return s;
});
tool.write(
  `${TEX}/harbour_sprites.png.meta.json`,
  {
    format: "myco.import@1",
    pixelsPerUnit: PPU,
    filter: "point",
    mipmaps: false,
    secondaryTextures: { normalMap: `asset:${TEX}/harbour_sprites_n.png` },
    sprites: spriteSlices,
    flipbooks: { idle: { slices: ["idle_0", "idle_1"], fps: 3 }, run: { slices: ["run_0", "run_1", "run_2", "run_3"], fps: 10 }, jump: { slices: ["jump"] }, fall: { slices: ["fall"] } },
  },
  "slices, outlines, the runner's flipbooks and the gull's 2D skin",
);
const unlitSidecar = (rel, more = {}) => tool.write(`${rel}.meta.json`, { format: "myco.import@1", pixelsPerUnit: PPU, filter: "point", mipmaps: false, ...more }, "import settings (16 px a unit, point filter)");
tool.write(`${TEX}/backdrop.png`, backdrop.png(), "the mini-game's full-frame dusk backdrop (it also hides the skybox from the arcade camera)");
unlitSidecar(`${TEX}/backdrop.png`);
tool.write(`${TEX}/lamp_cookie.png`, cookie.png(), "the sprite light's shape: a lamp seen through a window frame");
unlitSidecar(`${TEX}/lamp_cookie.png`, { filter: "linear" });
tool.write(`${TEX}/text.png`, textImg.png(), "the title and the PRESS ENTER prompt (a 5×7 pixel font drawn by the tool)");
unlitSidecar(`${TEX}/text.png`, { sprites: [{ name: "title", rect: [0, 0, 96, 10], pivot: [0.5, 0.5] }, { name: "press_enter", rect: [0, 10, 72, 10], pivot: [0.5, 0.5] }] });
tool.write(`${TEX}/marquee.png`, marquee.png(), "the cabinet's marquee");
unlitSidecar(`${TEX}/marquee.png`, { wrap: "clamp" });

// =====================================================================================================================
// The level, in LDtk's format, imported through the engine's importer
// =====================================================================================================================

const LW = 120, LH = 18; // tiles; level coordinates: x right, y up from the bottom row
const solid = new Uint8Array(LW * LH), platform = new Uint8Array(LW * LH);
const fill = (grid, x0, x1, y0, y1) => {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) grid[y * LW + x] = 1;
};
fill(solid, 0, 1, 0, LH - 1); // the west wall
fill(solid, LW - 2, LW - 1, 0, LH - 1); // the east wall
fill(solid, 0, 23, 0, 4); // quay A
fill(solid, 28, 47, 0, 4); // quay B
fill(solid, 37, 38, 5, 9); // B's warehouse wall
fill(solid, 54, 79, 0, 5); // quay C (higher)
fill(solid, 73, 74, 6, 10); // C's wall
fill(solid, 86, 119, 0, 4); // quay D
fill(solid, 92, 95, 9, 10); // a stone ledge over D
for (const [x0, x1, y] of [[22, 29, 8], [33, 36, 8], [48, 53, 7], [64, 69, 9], [80, 85, 8], [100, 105, 8]]) fill(platform, x0, x1, y, y);
const isSolid = (x, y) => (x < 0 || x >= LW || y < 0 || y >= LH ? true : solid[y * LW + x] === 1);
const isPlank = (x, y) => x >= 0 && x < LW && platform[y * LW + x] === 1 && !solid[y * LW + x];
const row = (y) => LH - 1 - y; // LDtk rows count from the top

const LDTK_PATH = "levels/harbour-runner.ldtk";
const TS_UID = 10;
const autoTiles = [], decorTiles = [];
for (let y = 0; y < LH; y++)
  for (let x = 0; x < LW; x++) {
    let t = -1;
    if (isSolid(x, y)) t = (isSolid(x, y + 1) ? 1 : 0) | (isSolid(x + 1, y) ? 2 : 0) | (isSolid(x, y - 1) ? 4 : 0) | (isSolid(x - 1, y) ? 8 : 0);
    else if (isPlank(x, y)) {
      const l = isPlank(x - 1, y), r = isPlank(x + 1, y);
      t = 16 + (l && r ? 1 : l ? 2 : r ? 0 : 3);
    }
    if (t < 0) continue;
    const [sx, sy] = tileAt(t);
    autoTiles.push({ px: [x * TILE, row(y) * TILE], src: [sx, sy], f: 0, t, d: [isSolid(x, y) ? 101 : 102, row(y) * LW + x], a: 1 });
  }
const LAMPS = [[9, 5], [43, 5], [66, 6], [108, 5]];
const decor = [[12, 5, 20], [31, 5, 20], [57, 6, 20], [90, 5, 20], [91, 5, 20], [5, 5, 21], [45, 5, 21], [78, 6, 21], [88, 5, 21], [20, 5, 22], [99, 5, 22], [34, 5, 42], [114, 5, 44], [16, 11, 23]];
for (const [x, y] of LAMPS) decor.push([x, y, 41], [x, y + 1, 41], [x, y + 2, 40]);
{
  const rand = seeded(61);
  for (let x = 2; x < LW - 2; x++) {
    const top = [5, 6].find((y) => !isSolid(x, y) && isSolid(x, y - 1));
    if (top !== undefined && rand() < 0.25 && !decor.some(([dx, dy]) => dx === x && dy === top)) decor.push([x, top, 43]);
  }
}
for (const [x, y, t] of decor) {
  const [sx, sy] = tileAt(t);
  decorTiles.push({ px: [x * TILE, row(y) * TILE], src: [sx, sy], f: 0, t, d: [row(y) * LW + x], a: 1 });
}

// Entities: where the runner starts, the crates, the gulls' patrols, the lamps and the goal (pivot: bottom centre).
const ENTITIES = {
  PlayerStart: [[3, 5]],
  Crate: [[14, 5], [15, 5], [14.5, 6], [60, 6], [61, 6], [60.5, 7], [96, 5], [97, 5]],
  Gull: [[26, 12, 50], [70, 13, 100]],
  Lamp: LAMPS.map(([x, y]) => [x, y + 3]),
  Goal: [[114.5, 5]],
};
const ENTITY_UIDS = { PlayerStart: 20, Crate: 21, Gull: 22, Lamp: 23, Goal: 24 };
const iid = (k) => `a7c0de00-0000-4000-8000-${k.toString(16).padStart(12, "0")}`;
let iidNext = 1;
const entityInstances = Object.entries(ENTITIES).flatMap(([name, list]) =>
  list.map(([x, y, to]) => ({
    __identifier: name,
    __grid: [Math.floor(x), row(y)],
    __pivot: [0.5, 1],
    __tags: [],
    __tile: null,
    __smartColor: "#ffcf6a",
    iid: iid(0x100 + iidNext++),
    width: 16,
    height: 16,
    defUid: ENTITY_UIDS[name],
    px: [Math.round((x + 0.5) * TILE), (LH - y) * TILE],
    fieldInstances: to !== undefined ? [{ __identifier: "patrolTo", __type: "Int", __value: to, __tile: null, defUid: 30, realEditorValues: [] }] : [],
    __worldX: Math.round((x + 0.5) * TILE),
    __worldY: (LH - y) * TILE,
  })),
);
const LEVEL_IID = iid(1), L_ENT = iid(2), L_DECOR = iid(3), L_COLL = iid(4);
const layerInstance = (identifier, type, uid, layerIid, extra) => ({
  __identifier: identifier,
  __type: type,
  __cWid: LW,
  __cHei: LH,
  __gridSize: TILE,
  __opacity: 1,
  __pxTotalOffsetX: 0,
  __pxTotalOffsetY: 0,
  __tilesetDefUid: type === "Entities" ? null : TS_UID,
  __tilesetRelPath: type === "Entities" ? null : `../${TEX}/harbour_tiles.png`,
  iid: layerIid,
  levelId: 0,
  layerDefUid: uid,
  pxOffsetX: 0,
  pxOffsetY: 0,
  visible: true,
  optionalRules: [],
  intGridCsv: [],
  autoLayerTiles: [],
  seed: 4321,
  overrideTilesetUid: null,
  gridTiles: [],
  entityInstances: [],
  ...extra,
});
const intGridCsv = [];
for (let r = 0; r < LH; r++) for (let x = 0; x < LW; x++) intGridCsv.push(solid[(LH - 1 - r) * LW + x] ? 1 : isPlank(x, LH - 1 - r) ? 2 : 0);
const ldtk = {
  __header__: { fileType: "LDtk Project JSON", app: "LDtk", doc: "https://ldtk.io/json", schema: "https://ldtk.io/files/JSON_SCHEMA.json", appAuthor: "Sebastien 'deepnight' Benard", appVersion: "1.5.3", url: "https://ldtk.io" },
  iid: iid(0),
  jsonVersion: "1.5.3",
  appBuildId: 473703,
  nextUid: 200,
  identifierStyle: "Capitalize",
  toc: [],
  worldLayout: "Free",
  worldGridWidth: 256,
  worldGridHeight: 256,
  defaultLevelWidth: LW * TILE,
  defaultLevelHeight: LH * TILE,
  defaultPivotX: 0,
  defaultPivotY: 0,
  defaultGridSize: TILE,
  defaultEntityWidth: 16,
  defaultEntityHeight: 16,
  bgColor: "#2b1d4a",
  defaultLevelBgColor: "#2b1d4a",
  minifyJson: false,
  externalLevels: false,
  exportTiled: false,
  simplifiedExport: false,
  imageExportMode: "None",
  exportLevelBg: false,
  pngFilePattern: null,
  backupOnSave: false,
  backupLimit: 10,
  backupRelPath: null,
  levelNamePattern: "Level_%idx",
  tutorialDesc: null,
  customCommands: [],
  flags: [],
  defs: {
    layers: [
      { __type: "Entities", identifier: "Entities", type: "Entities", uid: 1, doc: null, gridSize: TILE, guideGridWid: 0, guideGridHei: 0, displayOpacity: 1, parallaxFactorX: 0, parallaxFactorY: 0, parallaxScaling: true, pxOffsetX: 0, pxOffsetY: 0, intGridValues: [], intGridValuesGroups: [], autoRuleGroups: [], autoSourceLayerDefUid: null, tilesetDefUid: null, tilePivotX: 0, tilePivotY: 0 },
      { __type: "Tiles", identifier: "Decor", type: "Tiles", uid: 2, doc: "Barrels, bollards, lamps, the goal flag", gridSize: TILE, guideGridWid: 0, guideGridHei: 0, displayOpacity: 1, parallaxFactorX: 0, parallaxFactorY: 0, parallaxScaling: true, pxOffsetX: 0, pxOffsetY: 0, intGridValues: [], intGridValuesGroups: [], autoRuleGroups: [], autoSourceLayerDefUid: null, tilesetDefUid: TS_UID, tilePivotX: 0, tilePivotY: 0 },
      {
        __type: "IntGrid",
        identifier: "Collision",
        type: "IntGrid",
        uid: 3,
        doc: "1 Solid quay stone (auto-tiled by its sides), 2 one-way planks",
        gridSize: TILE,
        guideGridWid: 0,
        guideGridHei: 0,
        displayOpacity: 1,
        parallaxFactorX: 0,
        parallaxFactorY: 0,
        parallaxScaling: true,
        pxOffsetX: 0,
        pxOffsetY: 0,
        intGridValues: [
          { value: 1, identifier: "Solid", color: "#5E5170", tile: null, groupUid: 0 },
          { value: 2, identifier: "Platform", color: "#A8703F", tile: null, groupUid: 0 },
        ],
        intGridValuesGroups: [],
        autoRuleGroups: [{ uid: 100, name: "Quay and planks (baked)", color: null, icon: null, active: true, isOptional: false, rules: [], usesWizard: false, biomeRequirementMode: 0, requiredBiomeValues: [] }],
        autoSourceLayerDefUid: null,
        tilesetDefUid: TS_UID,
        tilePivotX: 0,
        tilePivotY: 0,
      },
    ],
    entities: Object.entries(ENTITY_UIDS).map(([identifier, uid]) => ({
      identifier,
      uid,
      tags: [],
      exportToToc: false,
      doc: null,
      width: 16,
      height: 16,
      resizableX: false,
      resizableY: false,
      keepAspectRatio: false,
      tileOpacity: 1,
      fillOpacity: 0.08,
      lineOpacity: 0,
      hollow: false,
      color: "#FFCF6A",
      renderMode: "Rectangle",
      showName: true,
      tilesetId: null,
      tileRenderMode: "FitInside",
      tileRect: null,
      nineSliceBorders: [],
      maxCount: 0,
      limitScope: "PerLevel",
      limitBehavior: "MoveLastOne",
      pivotX: 0.5,
      pivotY: 1,
      fieldDefs: identifier === "Gull" ? [{ identifier: "patrolTo", doc: "the patrol's far end, in tiles", __type: "Int", uid: 30, type: "F_Int", isArray: false, canBeNull: false, defaultOverride: null }] : [],
    })),
    tilesets: [
      {
        __cWid: TCOLS,
        __cHei: TROWS,
        identifier: "HarbourTiles",
        uid: TS_UID,
        relPath: `../${TEX}/harbour_tiles.png`,
        embedAtlas: null,
        pxWid: TCOLS * TILE,
        pxHei: TROWS * TILE,
        tileGridSize: TILE,
        spacing: 0,
        padding: 0,
        tags: [],
        tagsSourceEnumUid: null,
        enumTags: [],
        customData: [],
        savedSelections: [],
        cachedPixelData: null,
      },
    ],
    enums: [],
    externalEnums: [],
    levelFields: [],
  },
  levels: [
    {
      identifier: "Quay",
      iid: LEVEL_IID,
      uid: 0,
      worldX: 0,
      worldY: 0,
      worldDepth: 0,
      pxWid: LW * TILE,
      pxHei: LH * TILE,
      __bgColor: "#2B1D4A",
      bgColor: null,
      useAutoIdentifier: false,
      bgRelPath: null,
      bgPos: null,
      bgPivotX: 0.5,
      bgPivotY: 0.5,
      __smartColor: "#8E86A0",
      __bgPos: null,
      externalRelPath: null,
      fieldInstances: [],
      layerInstances: [
        layerInstance("Entities", "Entities", 1, L_ENT, { entityInstances }),
        layerInstance("Decor", "Tiles", 2, L_DECOR, { gridTiles: decorTiles }),
        layerInstance("Collision", "IntGrid", 3, L_COLL, { intGridCsv, autoLayerTiles: autoTiles }),
      ],
      __neighbours: [],
    },
  ],
  worlds: [],
  dummyWorldIid: iid(9),
};
tool.write(LDTK_PATH, JSON.stringify(ldtk, null, 2) + "\n", "the level, authored as an LDtk 1.5 project (IntGrid collision with baked auto-layer tiles, decor, entities)");

// The import (ADR 0438), as the editor's Import dialog runs it: Solid collides fully, Platform one-way.
const existingText = (p) => {
  try {
    return readFileSync(join(SAMPLE, p), "utf8");
  } catch {
    return null;
  }
};
let uuidNext = 1;
const stableUuid = () => `a7c0de00-0000-4000-9000-${(uuidNext++).toString(16).padStart(12, "0")}`;
const source = await E.parseLdtkProject(readFileSync(join(SAMPLE, LDTK_PATH), "utf8"), LDTK_PATH, async (p) => existingText(p));
const imported = E.writeNative(source, { folder: "levels", intGridCollision: { [E.intGridKey("Collision", 1)]: "full", [E.intGridKey("Collision", 2)]: "oneWay" } }, existingText, stableUuid);
if (imported.warnings.length) console.warn("import warnings:\n  " + imported.warnings.join("\n  "));
const LEVEL_PREFAB = "levels/harbour-runner/Quay.prefab.json";
const INTGRID_NODE = `${L_COLL}-intgrid`;
for (const f of imported.files) {
  let textOut = f.text;
  if (f.path === LEVEL_PREFAB) {
    // The importer writes every layer on "Default" (no option for another): give the level its arcade sorting layers.
    const prefab = JSON.parse(f.text);
    for (const node of prefab.nodes)
      for (const c of node.components ?? [])
        if (c.type === "engine.Tilemap") for (const layer of c.data.layers) layer.sortingLayer = layer.name === "Decor" ? "ArcadeActors" : "ArcadeWorld";
    textOut = E.formatSceneJSON(prefab);
    if (!prefab.nodes.some((x) => x.id === INTGRID_NODE)) throw new Error(`the import has no node ${INTGRID_NODE}`);
  }
  if (f.path.endsWith(".meta.json")) continue; // every tile's rectangle is already a slice of the atlas's sidecar
  tool.write(f.path, textOut, f.path.endsWith(".tileset.json") ? "tileset written by the LDtk import (ADR 0438)" : "prefab written by the LDtk import (ADR 0438); sorting layers set by the tool");
}
const tilesetFile = imported.files.find((f) => f.path.endsWith("HarbourTiles.tileset.json"));
if (!tilesetFile) throw new Error("the import wrote no HarbourTiles tileset");

// =====================================================================================================================
// The native harbour tileset: the sea (auto-tiled, animated, variants) and the parallax sky
// =====================================================================================================================

const spr = (name) => `asset:${TEX}/harbour_tiles.png#${name}`;
const HT = "levels/harbour.tileset.json";
const htUuid = (k) => `a7c0de00-0000-4000-a000-${k.toString(16).padStart(12, "0")}`;
const water = (f) => ({ sprite: spr(`water_top_${f}`), duration: 0.18 });
const body = (v, f) => ({ sprite: spr(`water_body_${v}${f}`), duration: 0.5 });
const harbourTiles = [
  { id: 1, uuid: htUuid(1), name: "Sea surface", sprite: spr("water_top_0"), collision: "none", terrain: "Sea", pattern: "0*******", animation: { frames: [0, 1, 2, 3].map(water) } },
  { id: 2, uuid: htUuid(2), name: "Sea", sprite: spr("water_body_a0"), collision: "none", terrain: "Sea", pattern: "1*******", weight: 3, animation: { frames: [body("a", 0), body("a", 1)], start: "random" } },
  { id: 3, uuid: htUuid(3), name: "Sea (weed)", sprite: spr("water_body_b0"), collision: "none", terrain: "Sea", pattern: "1*******", weight: 1, animation: { frames: [body("b", 0), body("b", 1)], start: "random" } },
  ...["cloud_l", "cloud_m", "cloud_r", "cloud_m2", "roof_a", "roof_b", "roof_c", "lighthouse"].map((name, k) => ({ id: 10 + k, uuid: htUuid(10 + k), name, sprite: spr(name), collision: "none" })),
];
const harbourTileset = { format: "myco.tileset@1", tileSize: [TILE, TILE], terrains: [{ name: "Sea", color: "#23608a" }], tiles: harbourTiles };
tool.write(HT, harbourTileset, "the native harbour tileset: the sea terrain (neighbour patterns, animated waves, weighted variants), clouds and skyline");

/** A layer's cells, painted by `paint(set)` with tile ids, encoded as the scene format stores them. */
function nativeLayer(name, sortingLayer, order, paint, extra = {}) {
  const cells = new Map();
  paint({ get: (x, y) => cells.get(`${x},${y}`) ?? 0, set: (x, y, id) => (id ? cells.set(`${x},${y}`, id) : cells.delete(`${x},${y}`)) });
  const list = [...cells].map(([k, id]) => {
    const [x, y] = k.split(",").map(Number);
    return { x, y, uuid: harbourTiles.find((t) => t.id === id).uuid, flags: 0 };
  });
  const layer = E.encodeLayer(name, { visible: true, opacity: extra.opacity ?? 1, offset: [0, 0], parallax: extra.parallax ?? [1, 1], locked: false }, order, list);
  return { ...layer, sortingLayer, collision: false };
}
const seaTileset = new E.Tileset(harbourTileset);
const SEA_TOP = 3;
const seaLayer = nativeLayer("Sea", "ArcadeFront", 0, (access) => {
  const cells = [];
  for (let x = -2; x < LW + 2; x++) for (let y = 0; y <= SEA_TOP; y++) cells.push([x, y]);
  E.paintTerrain(seaTileset, access, cells, "Sea", 0); // the engine's auto-tiler: surface on top, weighted body variants below
}, { opacity: 0.88 });
const skyRand = seeded(23);
const cloudsLayer = nativeLayer("Clouds", "ArcadeSky", 0, (a) => {
  for (let x = -24; x < 60; x += 5 + Math.floor(skyRand() * 6)) {
    const y = 11 + Math.floor(skyRand() * 5), len = 1 + Math.floor(skyRand() * 3);
    a.set(x, y, 10);
    for (let k = 1; k <= len; k++) a.set(x + k, y, skyRand() < 0.5 ? 11 : 13);
    a.set(x + len + 1, y, 12);
  }
}, { parallax: [0.3, 1] });
const townLayer = nativeLayer("Town", "ArcadeSky", 1, (a) => {
  for (let x = -20; x < 90; x++) if (skyRand() < 0.7) a.set(x, 5 + (skyRand() < 0.3 ? 1 : 0), skyRand() < 0.06 ? 17 : 14 + Math.floor(skyRand() * 3));
}, { parallax: [0.55, 1] });

// =====================================================================================================================
// Materials, the render texture, the CRT shader
// =====================================================================================================================

const RT = `${TEX}/arcade.rendertexture.json`;
tool.write(RT, { width: 480, height: 270, format: "ldr", depth: false, filter: "point", wrap: "clamp" }, "the arcade camera's render texture (480 × 270, ADR 0109)");
tool.write("materials/arcade_sprite_unlit.material.json", { format: "myco.material@1", shader: "sprite-unlit" }, "Sprite Unlit (ADR 0399): the backdrop, sky and text ignore the 2D lights");
tool.write(
  "shaders/crt.shader.json",
  {
    format: "myco.shader@1",
    target: "lit",
    properties: [
      { name: "Screen", type: "texture", value: `asset:${RT}` },
      { name: "Resolution", type: "vector2", value: [480, 270] },
      { name: "Curvature", type: "float", value: 0.12 },
      { name: "Scanlines", type: "float", value: 0.45 },
      { name: "Mask", type: "float", value: 0.3 },
      { name: "Brightness", type: "float", value: 5.5 },
      { name: "Vignette", type: "float", value: 0.35 },
      { name: "FlipY", type: "float", value: 0 },
    ],
    wgsl: "asset:shaders/crt.wgsl",
    glsl: "asset:shaders/crt.glsl",
  },
  "the cabinet screen's hand-written CRT shader (ADR 0106)",
);
tool.list("shaders/crt.wgsl", "the CRT shader's WGSL code (written by hand)");
tool.list("shaders/crt.glsl", "the CRT shader's GLSL ES 3.0 code (written by hand)");
tool.write("materials/arcade_crt.material.json", { format: "myco.material@1", shader: "asset:shaders/crt.shader.json" }, "the cabinet screen: the CRT shader sampling the arcade's render texture");
const M = {
  body: tool.material("arcade_body", { color: "#1f2a52", roughness: 0.45, metalness: 0 }),
  side: tool.material("arcade_side", { pbr: "Wood098", color: "#3a2a5e", tiling: [1, 2] }),
  trim: tool.material("arcade_trim", { color: "#ffcf6a", roughness: 0.3, metalness: 0.8 }),
  bezel: tool.material("arcade_bezel", { color: "#0c0a12", roughness: 0.6 }),
  panel: tool.material("arcade_panel", { color: "#2b1d4a", roughness: 0.5 }),
  stick: tool.material("arcade_stick", { color: "#d8404a", roughness: 0.25, emission: "#d8404a", emissionIntensity: 200 }),
  buttonA: tool.material("arcade_button_a", { color: "#ffd24a", roughness: 0.3, emission: "#ffb030", emissionIntensity: 1500 }),
  buttonB: tool.material("arcade_button_b", { color: "#3fb5c8", roughness: 0.3, emission: "#3fb5c8", emissionIntensity: 1500 }),
  coin: tool.material("arcade_coin", { color: "#d8404a", roughness: 0.4, emission: "#ff4040", emissionIntensity: 1500 }),
  marquee: tool.material("arcade_marquee", { color: "#ffffff", texture: `asset:${TEX}/marquee.png`, emission: "#ffffff", emissionMap: `asset:${TEX}/marquee.png`, emissionIntensity: 3000, roughness: 0.4 }),
};
tool.writeMaterials();

// =====================================================================================================================
// Input and sounds
// =====================================================================================================================

tool.write(
  "input/arcade.actions.json",
  { id: "techdemo.Arcade", actions: [{ name: "arcadeMove", type: "axis" }, { name: "arcadeJump", type: "button" }, { name: "arcadeDown", type: "button" }, { name: "arcadeStart", type: "button" }, { name: "arcadeLeave", type: "button" }] },
  "the arcade's action set (ADR 0433)",
);
tool.write(
  "input/arcade.input.json",
  {
    name: "arcade",
    mappings: [
      { action: "arcadeMove", composite: "axis", negative: "<Keyboard>/arrowleft", positive: "<Keyboard>/arrowright" },
      { action: "arcadeMove", composite: "axis", negative: "<Keyboard>/a", positive: "<Keyboard>/d" },
      { action: "arcadeMove", control: "<Gamepad>/leftStickX", modifiers: [{ deadzone: { min: 0.25 } }] },
      { action: "arcadeMove", composite: "axis", negative: "<Gamepad>/dpadLeft", positive: "<Gamepad>/dpadRight" },
      { action: "arcadeJump", control: "<Keyboard>/space" },
      { action: "arcadeJump", control: "<Keyboard>/arrowup" },
      { action: "arcadeJump", control: "<Gamepad>/buttonSouth" },
      { action: "arcadeDown", control: "<Keyboard>/arrowdown" },
      { action: "arcadeDown", control: "<Keyboard>/s" },
      { action: "arcadeDown", control: "<Gamepad>/dpadDown" },
      { action: "arcadeStart", control: "<Keyboard>/enter" },
      { action: "arcadeStart", control: "<Gamepad>/start" },
      { action: "arcadeLeave", control: "<Keyboard>/escape" },
      { action: "arcadeLeave", control: "<Keyboard>/backspace" },
      { action: "arcadeLeave", control: "<Gamepad>/buttonEast" },
    ],
  },
  "the Arcade input context (ADR 0336): on at the cabinet; Enter plays, Esc leaves, arrows/WASD run, Space jumps",
);
const SOUNDS = { jump: ["jump", 31], coin: ["coin", 7], hit: ["hit", 12], splash: ["explosion", 3], start: ["powerUp", 5], land: ["blip", 41] };
for (const [name, [preset, seed]] of Object.entries(SOUNDS)) {
  const g = E.applyBlipPreset(E.emptyGeneratorBody("blip"), preset, seed);
  g.note = `Harbour Runner: ${name}`;
  tool.write(`audio/arcade/${name}.generator.json`, E.formatGenerator(g), `sound generator (ADR 0360, blip preset "${preset}", seed ${seed}): no samples, synthesised as it plays`);
}

// =====================================================================================================================
// The gull's flap clip (bone tracks on its Skeleton2D)
// =====================================================================================================================

const FLAP = 0.42;
const flapKeys = (rest, amp, phase) =>
  Array.from({ length: 9 }, (_, k) => {
    const t = (k / 8) * FLAP;
    return [r3(t), ...flap(rest + amp * Math.cos((k / 8) * Math.PI * 2 + phase))];
  });
tool.write(
  "clips/arcade_gull_flap.anim.json",
  {
    format: "myco.anim-source@1",
    name: "Flap",
    rate: 30,
    duration: FLAP,
    loop: true,
    rotation: "slerp",
    tracks: [
      { kind: "bone", target: { bone: "wing_near" }, rotation: flapKeys(70, 60, 0) },
      { kind: "bone", target: { bone: "wing_far" }, rotation: flapKeys(80, 55, 0.4) },
    ],
  },
  "the arcade gull's wing beat: rotation tracks on its 2D bones",
);

// =====================================================================================================================
// The mini-game prefab
// =====================================================================================================================

const SORT = ["ArcadeWorld", "ArcadeActors", "ArcadeFront"];
const SHADOW = ["Arcade"];
const S = (sprite) => `asset:${TEX}/harbour_sprites.png#${sprite}`;
const UNLIT = "asset:materials/arcade_sprite_unlit.material.json";
const VIEW_H = 270 / PPU / 2; // 8.4375: the render texture's height in units, halved
const CAM_Y = 8.6, CAM_X0 = 15;
const game = [];
const g = (id, name, parent, components, extra) => game.push(n(id, name, parent, components, extra));
const gullIds = ENTITIES.Gull.map((_, i) => `gull-${i}`);
const crateIds = ENTITIES.Crate.map((_, i) => `crate-${i}`);
const start = ENTITIES.PlayerStart[0];
g("game", "Harbour Runner", null, [
  T(),
  C("techdemo.HarbourRunner", {
    runner: ref("runner"),
    camera: ref("camera"),
    prompt: ref("prompt"),
    title: ref("title"),
    gulls: gullIds.map(ref),
    crates: crateIds.map(ref),
    minCameraX: CAM_X0,
    maxCameraX: LW - CAM_X0,
    cameraY: CAM_Y,
    goalX: ENTITIES.Goal[0][0],
    killY: SEA_TOP - 0.4,
  }),
]);
g("camera", "Arcade Camera", "game", [
  T([CAM_X0, CAM_Y, -10]),
  C("engine.Camera", { projection: "orthographic", orthographicSize: VIEW_H, near: 0.5, far: 20, depth: 10, backgroundColor: "#2b1d4a", pixelPerfect: true, pixelSnapping: true, targetTexture: `asset:${RT}`, occlusionCulling: false }),
]);
// The backdrop fills the frame, opaque: it hides the skybox, which reaches every camera (spike 1).
g("backdrop", "Backdrop", "camera", [T([0, 0, 15]), C("engine.SpriteRenderer", { sprite: `asset:${TEX}/backdrop.png`, size: [30.25, 17], sortingLayer: "ArcadeBackdrop", material: UNLIT })]);
g("title", "Title", "camera", [T([0, 6.2, 6]), C("engine.SpriteRenderer", { sprite: `asset:${TEX}/text.png#title`, sortingLayer: "ArcadeFront", orderInLayer: 10, material: UNLIT })]);
g("prompt", "Press Enter", "camera", [T([0, -1.5, 6]), C("engine.SpriteRenderer", { sprite: `asset:${TEX}/text.png#press_enter`, sortingLayer: "ArcadeFront", orderInLayer: 10, material: UNLIT })]);
g("sky", "Sky (parallax)", "game", [T([0, 0, 3]), C("engine.Tilemap", { tileset: `asset:${HT}`, cellSize: [1, 1], material: UNLIT, layers: [cloudsLayer, townLayer] })]);
game.push({
  id: "level",
  name: "Level (LDtk import)",
  parent: "game",
  prefab: LEVEL_PREFAB,
  overrides: [
    // The quay walls shadow the lamps as one outline (ADR 0415's composite), on the arcade's shadow layer.
    { addComponent: C("engine.CompositeShadowCaster2D", { castShadows: true, selfShadows: false, targetSortingLayers: SORT, shadowMask: SHADOW }) },
    { target: [INTGRID_NODE], addComponent: C("engine.ShadowCaster2D", { shape: "collider", shadowMask: SHADOW, targetSortingLayers: SORT }) },
  ],
});
g("sea", "Sea (auto-tiled)", "game", [T([0, 0, -1]), C("engine.Tilemap", { tileset: `asset:${HT}`, cellSize: [1, 1], layers: [seaLayer] })]);

// 2D lights: a global dusk fill, the lamps (point, shadowed, normal-mapped), a window's freeform glow, a sprite light.
g("lights", "2D Lights", "game", [T()]);
g("light-global", "Dusk (global)", "lights", [T(), C("engine.Light2D", { type: "global", color: "#ffb48a", intensity: 0.42, targetSortingLayers: SORT })]);
LAMPS.forEach(([x, y], i) =>
  g(`light-lamp-${i}`, `Lamp ${i + 1} (point)`, "lights", [
    T([x + 0.5, y + 2.45, 0]),
    C("engine.Light2D", { type: "point", color: "#ffd27a", intensity: 1.7, targetSortingLayers: SORT, innerRadius: 0.4, outerRadius: 6.5, falloff: 0.55, normalMaps: "accurate", height: 1.4, volumeIntensity: 0.18, shadows: true, shadowStrength: 0.85, shadowMask: SHADOW, shadowSoftness: 0.35 }),
    C("techdemo.ArcadeFlicker", { amount: 0.12, speed: 7 + i }),
  ]),
);
g("light-window", "Warehouse Window (freeform)", "lights", [
  T([39, 5, 0]),
  C("engine.Light2D", { type: "freeform", color: "#ffcf8a", intensity: 0.9, targetSortingLayers: SORT, shape: [[0, 4.6], [0, 3.4], [5.5, 0], [8, 0]].map(([x, y]) => [x, y]), falloffSize: 1.4, overlap: "additive" }),
]);
g("light-cookie", "Lamp Cookie (sprite)", "lights", [T([66.5, 7.3, 0], ID, [3, 3, 1]), C("engine.Light2D", { type: "sprite", sprite: `asset:${TEX}/lamp_cookie.png`, color: "#ffe2a0", intensity: 1.1, targetSortingLayers: SORT })]);

g("runner", "Runner", "game", [
  T([start[0] + 0.5, start[1] + 0.75, 0]),
  C("engine.SpriteRenderer", { sprite: S("idle_0"), sortingLayer: "ArcadeActors", orderInLayer: 2 }),
  C("engine.Animator", { defaultClip: `asset:${TEX}/harbour_sprites.png#Flip/idle` }),
  C("engine.CharacterController2D", { radius: 0.34, height: 1.4, slopeLimit: 50, stepOffset: 0.2, snapToGround: 0.1, pushBodies: true, mass: 3 }),
  C("engine.ShadowCaster2D", { shape: "sprite", shadowMask: SHADOW, targetSortingLayers: SORT }),
]);
g("runner-lantern", "Runner's Lantern", "runner", [T([0.3, 0.1, 0]), C("engine.Light2D", { type: "point", color: "#9fd8ff", intensity: 0.6, targetSortingLayers: SORT, outerRadius: 2.6, falloff: 0.4, normalMaps: "fast", height: 0.8 })]);
g("crates", "Crates", "game", [T()]);
ENTITIES.Crate.forEach(([x, y], i) =>
  g(crateIds[i], `Crate ${i + 1}`, "crates", [
    T([x + 0.5, y + 0.5, 0]),
    C("engine.SpriteRenderer", { sprite: S("crate"), sortingLayer: "ArcadeActors", orderInLayer: 1 }),
    C("engine.RigidBody2D", { bodyType: "dynamic", mass: 1, gravityScale: 2.5, angularDrag: 0.5 }),
    C("engine.BoxCollider2D", { size: [0.9, 0.9], material: { friction: 0.6, bounciness: 0.05 } }),
    C("engine.ShadowCaster2D", { shape: "sprite", shadowMask: SHADOW, targetSortingLayers: SORT }),
  ]),
);
g("gulls", "Gulls", "game", [T()]);
ENTITIES.Gull.forEach(([x, y, to], i) => {
  const id = gullIds[i];
  g(id, `Gull ${i + 1}`, "gulls", [
    T([x, y, 0]),
    C("engine.Skeleton2D", { bones: S("gull_body") }),
    C("engine.Animator", { defaultClip: "asset:clips/arcade_gull_flap.anim.json" }),
    C("techdemo.ArcadeGull", { fromX: x, toX: to, speed: 2.6 + i * 0.6, bob: 0.6 }),
  ]);
  g(`${id}-wing-far`, "Far Wing", id, [T(), C("engine.SpriteRenderer", { sprite: S("wing_far"), sortingLayer: "ArcadeActors", orderInLayer: 3 })]);
  g(`${id}-body`, "Body", id, [T(), C("engine.SpriteRenderer", { sprite: S("gull_body"), sortingLayer: "ArcadeActors", orderInLayer: 4 })]);
  g(`${id}-wing-near`, "Near Wing", id, [T(), C("engine.SpriteRenderer", { sprite: S("wing_near"), sortingLayer: "ArcadeActors", orderInLayer: 5 })]);
});
g("decals", "Splats (Decal2D)", "game", [T()]);
[[20.5, 4.4, "splat_tar", 0.3], [57.5, 5.4, "splat_paint", -0.4], [90.5, 4.5, "splat_tar", 1.2], [37.5, 7.5, "splat_paint", 0.1], [74, 9, "splat_gull", 0]].forEach(([x, y, s, a], i) =>
  g(`decal-${i}`, `Splat ${i + 1}`, "decals", [T([x, y, 0], qAxis([0, 0, 1], a * 57.3)), C("engine.Decal2D", { sprite: S(s), opacity: 0.9, sortingLayer: "ArcadeWorld", orderInLayer: 5 })]),
);
const gamePrefab = tool.prefab("arcade/harbour_runner", game, "station 8: the Harbour Runner mini-game (arcade camera into a render texture, tilemaps, 2D lights and shadows, 2D physics, Skeleton2D gulls, decals)");

// =====================================================================================================================
// The cabinet prefab (local frame: origin on the floor under its front, +Z behind it, the screen faces -Z)
// =====================================================================================================================

const cab = [];
const k = (id, name, parent, components) => cab.push(n(id, name, parent, components));
const box = (id, name, parent, pos, scale, material, rot = ID) => k(id, name, parent, [T(pos, rot, scale), cube(material)]);
k("cabinet", "Arcade Cabinet", null, [T(), C("techdemo.ArcadeCabinet", { controls: ref("controls"), playRadius: 1.8, wakeRadius: 22 })]);
box("side-l", "Side (left)", "cabinet", [-0.36, 0.9, 0.35], [0.04, 1.8, 0.8], M.side);
box("side-r", "Side (right)", "cabinet", [0.36, 0.9, 0.35], [0.04, 1.8, 0.8], M.side);
box("back", "Back", "cabinet", [0, 0.9, 0.73], [0.68, 1.8, 0.04], M.body);
box("base", "Base", "cabinet", [0, 0.42, 0.33], [0.68, 0.84, 0.66], M.body);
box("coin-door", "Coin Door", "cabinet", [0, 0.45, -0.005], [0.26, 0.3, 0.02], M.bezel);
box("coin-slot", "Coin Slot", "cabinet", [0, 0.52, -0.02], [0.05, 0.08, 0.02], M.coin);
box("panel", "Control Panel", "cabinet", [0, 0.95, 0.06], [0.7, 0.06, 0.34], M.panel, qAxis([1, 0, 0], -12));
k("stick", "Joystick", "cabinet", [T([-0.16, 1.0, 0.03]), cylinder(M.bezel, {})]);
cab[cab.length - 1].components[0].data.scale = [0.025, 0.06, 0.025];
k("stick-ball", "Joystick Ball", "cabinet", [T([-0.16, 1.07, 0.03], ID, 0.05), sphere(M.stick)]);
k("button-a", "Jump Button", "cabinet", [T([0.08, 0.99, 0.02], ID, [0.05, 0.015, 0.05]), cylinder(M.buttonA)]);
k("button-b", "Start Button", "cabinet", [T([0.19, 0.99, 0.05], ID, [0.05, 0.015, 0.05]), cylinder(M.buttonB)]);
box("screen-housing", "Screen Housing", "cabinet", [0, 1.32, 0.3], [0.68, 0.62, 0.5], M.body);
box("bezel", "Bezel", "cabinet", [0, 1.32, 0.04], [0.66, 0.46, 0.02], M.bezel, qAxis([1, 0, 0], -8));
k("screen", "CRT Screen", "cabinet", [T([0, 1.32, 0.025], qAxis([1, 0, 0], -8), [0.56, 0.315, 1]), mesh("builtin:quad", null, { material: "asset:materials/arcade_crt.material.json", castShadows: false })]);
k("screen-glow", "Screen Glow", "cabinet", [T([0, 1.3, -0.25]), C("engine.Light", { type: "point", color: "#7fd8ff", intensity: 0.35, range: 3, castShadows: false })]);
box("marquee-box", "Marquee Box", "cabinet", [0, 1.74, 0.25], [0.7, 0.2, 0.42], M.body);
k("marquee", "Marquee", "cabinet", [T([0, 1.74, 0.035], ID, [0.64, 0.16, 1]), mesh("builtin:quad", M.marquee, { castShadows: false })]);
box("trim-top", "Trim", "cabinet", [0, 1.85, 0.33], [0.72, 0.02, 0.82], M.trim);
k("controls", "Arcade Controls", "cabinet", [T(), C("engine.InputContext", { context: "input/arcade.input.json", priority: 20, player: 0 })]);
cab[cab.length - 1].active = false; // the cabinet's script switches it on when the player stands at the cabinet
const cabinetPrefab = tool.prefab("arcade/cabinet", cab, "station 8: the arcade cabinet (built-in shapes, CRT screen, marquee, the Arcade input context)");

// =====================================================================================================================
// Scene nodes
// =====================================================================================================================

/** Far off and high above the bay: out of the main camera's view, above the height fog (build log, spike 1). */
const GAME_AT = [2400, 1100, 2400];
// The tavern's north-west corner, against the north wall (the tavern is at x 38–52, z −34…−22; its interior's NW
// corner is at local (−6.6, 5.6)); the screen faces into the room (−Z).
const CAB_LOCAL = [-5.35, 0, 5.05];
const add = (node) => tool.add(node);
add(
  inst("a-cabinet", "Arcade Cabinet", cabinetPrefab, "t-tavern", CAB_LOCAL, ID, undefined, [
    { component: "techdemo.ArcadeCabinet", field: "game", value: ref("a-minigame") },
    { component: "techdemo.ArcadeCabinet", field: "viewer", value: ref("camera") },
  ]),
);
// Asleep until the viewer comes near the cabinet (the cabinet's script wakes it): no camera, lights or bodies till then.
const minigame = inst("a-minigame", "Harbour Runner (mini-game)", gamePrefab, null, GAME_AT);
minigame.overrides.push({ active: false });
add(minigame);
const tavernAt = [45, 4.8, -28];
add(n("a-station-8", "Station 8: The Arcade", "viewpoints", [T([tavernAt[0] + CAB_LOCAL[0] + 0.4, tavernAt[1] + 1.55, tavernAt[2] + CAB_LOCAL[2] - 1.5], viewQ(-12, -10))]));
tool.mergeScene();
tool.writeLicences("The arcade (M6)");
console.log(`arcade: ${tool.written.length} files, level ${LW}×${LH}, ${autoTiles.length} auto tiles, ${decorTiles.length} decor tiles, ${entityInstances.length} entities`);
