// The night city's generated textures (CC0, no source data): building facades (albedo, lit-window emission and
// packed occlusion/roughness/metalness, by facade style) and sign faces (neon glyph panels and holograms).
import { encodePng, rng, write } from "./lib.mjs";

/** A facade texture is FACADE_CELLS × FACADE_CELLS window cells of CELL_PX pixels: one cell is one bay of one floor. */
export const FACADE_CELLS = 8;
const CELL_PX = 128;
/** A bay's width and a floor's height in metres, so the texture tiles every FACADE_CELLS bays and floors. */
export const BAY_M = 3;
export const FLOOR_M = 3.5;

/**
 * The facade styles. `window`: the glass rectangle inside a cell (pixels, x0 y0 x1 y1, y down); `wall` and `glass` the
 * albedo; `lit` the share of lit windows; `palette` their colours; `wallRough`, `wallMetal` the wall's surface.
 */
export const FACADES = {
  office: { window: [8, 14, 120, 98], wall: [92, 96, 104], glass: [16, 20, 28], lit: 0.5, palette: [[220, 235, 255], [190, 215, 255], [240, 245, 255]], wallRough: 150, wallMetal: 40 },
  tenement: { window: [30, 22, 98, 100], wall: [96, 64, 58], glass: [18, 16, 20], lit: 0.42, palette: [[255, 190, 110], [255, 160, 80], [255, 210, 150], [255, 110, 170], [90, 230, 220]], wallRough: 210, wallMetal: 0 },
  neon: { window: [20, 18, 108, 96], wall: [40, 52, 60], glass: [10, 14, 20], lit: 0.38, palette: [[255, 70, 200], [60, 220, 255], [255, 180, 60], [160, 90, 255]], wallRough: 120, wallMetal: 80 },
  tower: { window: [3, 4, 125, 124], wall: [30, 40, 58], glass: [14, 22, 36], lit: 0.32, palette: [[170, 205, 255], [210, 230, 255], [120, 170, 255]], wallRough: 60, wallMetal: 200 },
};

/** An RGB image `size` square, `scale` times larger (each texel a `scale` × `scale` block). */
function upscale(px, size, scale) {
  const n = size * scale, out = new Uint8Array(n * n * 3);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const from = ((Math.floor(y / scale) * size) + Math.floor(x / scale)) * 3, to = (y * n + x) * 3;
      out[to] = px[from], out[to + 1] = px[from + 1], out[to + 2] = px[from + 2];
    }
  return out;
}

/** Write one facade style's three maps; returns their asset paths. */
export function facadeTextures(style, seed, { set = null, scale = 1 } = {}) {
  const f = FACADES[style];
  const rand = rng(seed);
  const size = FACADE_CELLS * CELL_PX;
  const albedo = new Uint8Array(size * size * 3), emission = new Uint8Array(size * size * 3), arm = new Uint8Array(size * size * 3);
  const [wx0, wy0, wx1, wy1] = f.window;
  for (let cy = 0; cy < FACADE_CELLS; cy++)
    for (let cx = 0; cx < FACADE_CELLS; cx++) {
      const lit = rand.chance(f.lit);
      const colour = rand.pick(f.palette);
      const level = lit ? rand.range(0.55, 1) : 0;
      const blinds = rand.chance(0.35); // horizontal slats over the light
      const half = rand.chance(0.2); // only part of the room lit
      for (let py = 0; py < CELL_PX; py++)
        for (let px = 0; px < CELL_PX; px++) {
          const x = cx * CELL_PX + px, y = cy * CELL_PX + py, o = (y * size + x) * 3;
          const inWindow = px >= wx0 && px < wx1 && py >= wy0 && py < wy1;
          // A thin mullion down the middle of wide windows.
          const mullion = inWindow && wx1 - wx0 > 90 && Math.abs(px - (wx0 + wx1) / 2) < 2;
          if (!inWindow || mullion) {
            const grain = (((x * 7 + y * 13) ^ (x * y)) & 7) - 3;
            for (let k = 0; k < 3; k++) albedo[o + k] = Math.max(0, Math.min(255, f.wall[k] + grain));
            arm[o] = 255, arm[o + 1] = f.wallRough, arm[o + 2] = f.wallMetal;
            continue;
          }
          for (let k = 0; k < 3; k++) albedo[o + k] = f.glass[k];
          arm[o] = 255, arm[o + 1] = 18, arm[o + 2] = 0; // glass: smooth, so it mirrors the street
          if (!lit) continue;
          const u = (px - wx0) / (wx1 - wx0), v = (py - wy0) / (wy1 - wy0);
          let k = level * (0.75 + 0.25 * Math.sin(u * Math.PI)) * (0.8 + 0.2 * v); // brighter low and mid-window
          if (blinds && (py - wy0) % 8 < 3) k *= 0.35;
          if (half && u > 0.55) k *= 0.15;
          for (let c = 0; c < 3; c++) emission[o + c] = Math.round(colour[c] * k);
        }
    }
  // The world mode's sets (ADR 0786 §1.10): a folder each, drawn at `scale` times the size (nearest), so a district's
  // facades are textures of its own and asset residency is exercised, not only rows.
  const base = set === null ? `textures/facade_${style}` : `textures/sets/${set}/facade_${style}`;
  const note = `generated facade (${style}): window grid, procedural`;
  const out = size * scale;
  const png = (px) => encodePng(out, out, 3, scale === 1 ? px : upscale(px, size, scale));
  return {
    albedo: write(`${base}_albedo.png`, png(albedo), note),
    emission: write(`${base}_emission.png`, png(emission), `${note}, lit windows`),
    arm: write(`${base}_arm.png`, png(arm), `${note}, occlusion/roughness/metalness`),
  };
}

// --- Signs -----------------------------------------------------------------------------------------------------------

/** A glyph: 5 × 7 strokes, seeded (an invented script: no language). */
function glyph(rand) {
  const g = Array.from({ length: 7 }, () => new Array(5).fill(0));
  const strokes = rand.int(3, 5);
  for (let s = 0; s < strokes; s++) {
    if (rand.chance(0.5)) {
      const y = rand.int(0, 6), x0 = rand.int(0, 2), x1 = rand.int(x0 + 1, 4);
      for (let x = x0; x <= x1; x++) g[y][x] = 1;
    } else {
      const x = rand.int(0, 4), y0 = rand.int(0, 3), y1 = rand.int(y0 + 2, 6);
      for (let y = y0; y <= y1; y++) g[y][x] = 1;
    }
  }
  return g;
}

/**
 * A sign face, `w` × `h` pixels: a bright border tube and rows of glyphs (`layout` "vertical", "horizontal" or
 * "emblem"); greyscale white on black (the material's emission colour tints it). `alpha`: RGBA with the strokes
 * opaque and a faint scanlined fill (holograms).
 */
function signImage(w, h, layout, seed, alpha) {
  const rand = rng(seed);
  const ch = alpha ? 4 : 3;
  const px = new Uint8Array(w * h * ch);
  const set = (x, y, v) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const o = (y * w + x) * ch;
    for (let k = 0; k < 3; k++) px[o + k] = Math.max(px[o + k], v);
    if (alpha) px[o + 3] = Math.max(px[o + 3], v);
  };
  const tube = Math.max(3, Math.round(Math.min(w, h) / 40));
  // Border tube with a soft glow.
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const d = Math.min(x, y, w - 1 - x, h - 1 - y);
      const t = Math.abs(d - tube * 2);
      if (t < tube) set(x, y, 255);
      else if (t < tube * 3) set(x, y, Math.round(90 * (1 - (t - tube) / (tube * 2))));
      if (alpha && d > tube * 3 && y % 4 < 2) set(x, y, 40); // hologram scanlines
    }
  const drawGlyph = (g, ox, oy, cell) => {
    for (let gy = 0; gy < 7; gy++)
      for (let gx = 0; gx < 5; gx++)
        if (g[gy][gx])
          for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) set(ox + gx * cell + x, oy + gy * cell + y, 255);
  };
  const pad = tube * 5;
  if (layout === "vertical") {
    const cell = Math.floor((w - pad * 2) / 5), rows = Math.floor((h - pad * 2) / (cell * 8));
    for (let r = 0; r < rows; r++) drawGlyph(glyph(rand), pad, pad + r * cell * 8 + cell, cell);
  } else if (layout === "horizontal") {
    const cell = Math.floor((h - pad * 2) / 8), cols = Math.floor((w - pad * 2) / (cell * 6));
    const ox = Math.floor((w - cols * cell * 6) / 2);
    for (let c = 0; c < cols; c++) drawGlyph(glyph(rand), ox + c * cell * 6, pad + cell / 2, cell);
  } else {
    // An emblem: a ring and a big glyph in it.
    const cx = w / 2, cy = h / 2, r = Math.min(w, h) / 2 - pad;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (Math.abs(Math.hypot(x - cx, y - cy) - r) < tube) set(x, y, 255);
    const cell = Math.floor((r * 1.1) / 7);
    drawGlyph(glyph(rand), Math.round(cx - cell * 2.5), Math.round(cy - cell * 3.5), cell);
  }
  return encodePng(w, h, ch, px);
}

/** The sign faces: shape (and its pixel size) by name. Each has a few seeded glyph variants. */
export const SIGN_SHAPES = {
  blade: { layout: "vertical", px: [128, 512], size: [1, 4] }, // a vertical blade sign, 1 × 4 m
  banner: { layout: "horizontal", px: [512, 128], size: [6, 1.5] }, // over a shopfront, 6 × 1.5 m
  emblem: { layout: "emblem", px: [256, 256], size: [2.4, 2.4] }, // a round logo, 2.4 m
};

export function signTexture(shape, variant, seed) {
  const s = SIGN_SHAPES[shape];
  return write(`textures/sign_${shape}_${variant}.png`, signImage(s.px[0], s.px[1], s.layout, seed, false), `generated sign face (${shape}): invented glyphs, procedural`);
}

export function hologramTexture(variant, seed) {
  return write(`textures/hologram_${variant}.png`, signImage(256, 512, variant % 2 ? "emblem" : "vertical", seed, true), "generated hologram face: invented glyphs and scanlines with alpha, procedural");
}

/** The rain drop sprite: a soft vertical streak with alpha. */
export function rainTexture() {
  const w = 16, h = 64, px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4, dx = Math.abs(x + 0.5 - w / 2) / (w / 2), dy = Math.abs(y + 0.5 - h / 2) / (h / 2);
      const a = Math.max(0, 1 - dx * dx) * Math.max(0, 1 - dy * dy * dy);
      px[o] = 220, px[o + 1] = 230, px[o + 2] = 255, px[o + 3] = Math.round(255 * a);
    }
  return write("textures/raindrop.png", encodePng(w, h, 4, px), "generated rain streak sprite, procedural");
}

// --- ADR 0785: light cookies and the street's decals (procedural, no random draws) -----------------------------------

const smooth = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** A floodlight's grille as a cookie (ADR 0785 §2): five louvres across a round lens, darker towards its rim. */
export function floodlightCookie() {
  const n = 128, px = new Uint8Array(n * n * 3);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = (x + 0.5) / n - 0.5, v = (y + 0.5) / n - 0.5, r = Math.hypot(u, v) * 2;
      const lens = 1 - smooth(0.82, 0.98, r);
      const louvre = Math.abs(((v + 0.5) * 6) % 1 - 0.5) * 2; // 0 at a louvre's centre line, 1 between
      const bars = smooth(0.12, 0.28, louvre);
      const k = Math.round(255 * lens * (0.25 + 0.75 * bars) * (0.85 + 0.15 * (1 - r)));
      px.set([k, k, Math.min(255, Math.round(k * 1.02))], (y * n + x) * 3);
    }
  return write("textures/cookies/floodlight_grille.png", encodePng(n, n, 3, px), "generated floodlight grille cookie, procedural");
}

/** A ceiling fan's shadow as a cookie: four blades and a hub dark over a soft disc of light. */
export function fanCookie() {
  const n = 128, px = new Uint8Array(n * n * 3);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = (x + 0.5) / n - 0.5, v = (y + 0.5) / n - 0.5, r = Math.hypot(u, v) * 2, a = Math.atan2(v, u);
      const disc = 1 - smooth(0.7, 1, r);
      // A blade every quarter turn, swept a little, from the hub to 0.8 of the radius.
      const phase = (((a + r * 0.6) / (Math.PI / 2)) % 1 + 1) % 1;
      const blade = r > 0.12 && r < 0.8 ? 1 - smooth(0.11, 0.14, Math.abs(phase - 0.5)) : 0;
      const hub = r < 0.12 ? 1 : 0;
      const k = Math.round(255 * disc * (1 - 0.9 * Math.max(blade, hub)));
      px.set([k, k, k], (y * n + x) * 3);
    }
  return write("textures/cookies/fan_blades.png", encodePng(n, n, 3, px), "generated ceiling fan cookie, procedural");
}

/**
 * A manhole cover's decal (ADR 0785 §6): its colour with alpha (iron, a rim and a grid of raised studs) and its normal
 * map (OpenGL convention, +Y up), so the decal changes the street's normal as well as its colour.
 */
export function manholeDecal() {
  const n = 128, colour = new Uint8Array(n * n * 4), normal = new Uint8Array(n * n * 3);
  // The cover's height: a raised rim, a recessed groove inside it, studs on a grid.
  const height = (u, v) => {
    const r = Math.hypot(u, v) * 2;
    const rim = smooth(0.84, 0.88, r) * (1 - smooth(0.94, 0.98, r));
    const groove = -0.5 * smooth(0.78, 0.8, r) * (1 - smooth(0.82, 0.84, r));
    const su = Math.abs(((u + 0.5) * 9) % 1 - 0.5), sv = Math.abs(((v + 0.5) * 9) % 1 - 0.5);
    const stud = r < 0.74 ? 0.6 * (1 - smooth(0.18, 0.3, Math.hypot(su, sv))) : 0;
    return rim + groove + stud;
  };
  const e = 1 / n;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = (x + 0.5) / n - 0.5, v = 0.5 - (y + 0.5) / n, r = Math.hypot(u, v) * 2;
      const inside = 1 - smooth(0.96, 1, r);
      const h = height(u, v);
      const grey = Math.round(48 + 40 * h);
      colour.set([grey, Math.round(grey * 0.92), Math.round(grey * 0.86), Math.round(255 * inside)], (y * n + x) * 4);
      const dx = (height(u + e, v) - height(u - e, v)) / (2 * e), dy = (height(u, v + e) - height(u, v - e)) / (2 * e);
      const k = 0.012; // metres of relief a unit of height: a few millimetres over the cover's metre
      const nx = -dx * k, ny = -dy * k, len = Math.hypot(nx, ny, 1);
      normal.set([Math.round((nx / len * 0.5 + 0.5) * 255), Math.round((ny / len * 0.5 + 0.5) * 255), Math.round((1 / len * 0.5 + 0.5) * 255)], (y * n + x) * 3);
    }
  return {
    colour: write("textures/decals/manhole_color.png", encodePng(n, n, 4, colour), "generated manhole cover decal, procedural"),
    normal: write("textures/decals/manhole_normal.png", encodePng(n, n, 3, normal), "generated manhole cover decal normal map, procedural"),
  };
}
