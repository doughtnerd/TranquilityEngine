/**
 * The GPU wake field's kernels (ADR 0665), in KSL (ADR 0250): one source for WGSL, GLSL and the JavaScript the tests
 * run. Each is a fragment kernel `FN(KV4, name, KV2 uv)` over the field's grid (uv at a texel's centre, cell (i, j) at
 * uv = ((i, j) + 0.5) / n), drawn into a render target of the field's size. They are the CPU `WakeField`'s step, cell
 * for cell, except the occupancy, which comes from zero-sum stamps (`WAKE_STAMP`) instead of 0663's spreading.
 *
 * State texels are (height, previous height, foam, 0); stamp texels (body below rest level, rim, foam weight, 0).
 * - `WAKE_SHIFT` moves a texture by whole cells (`wfShift`: di, dj), reading 0 from outside.
 * - `WAKE_STAMP` draws the frame's footprints from the bodies texture (`wakeFieldPlan.ts` packs it).
 * - `WAKE_TILE` draws a hull's footprint image, feathered, into its tile of the footprint atlas (ADR 0665); the wave
 *   kernel's press reads the tile in place of the ellipse.
 * - `WAKE_WAVE` is one step: the occupancy's share, the wave equation (walls, sponge), occupancy and churn foam, and
 *   the hulls' press. `WAKE_FOAM` then spreads and fades the foam. `WAKE_PACK` writes what the water shader reads.
 *
 * Uniforms: `wfGrid` (n, cell, origin x, origin z) everywhere; `wfStep` (c², keep, settle, dt) and `wfFlags` (source
 * on, 1 / steps, first step, frame time) and `wfCounts` (hulls, footprints, pulse, solid mask new) where named.
 */
import { fl, shaderSource } from "../shaderSource/shaderSource";
import {
  BOW_PRESS, BOW_WIDTH, DAMPING, FOAM_CHURN, FOAM_LIFE, FOAM_SPREAD, OCC_FOAM_RANGE, OCC_FOAM_RATE, PRESS, SETTLE, SPONGE,
  WAKE_FIELD_STEP, WAKE_FIELD_WAVE_SPEED,
} from "./wakeField";
import { WAKE_GPU_ATLAS, WAKE_GPU_BODIES_WIDTH, WAKE_GPU_BODY_TEXELS, WAKE_GPU_FOOTPRINTS, WAKE_GPU_HULLS, WAKE_GPU_TILE, type WakeFieldPlan } from "./wakeFieldPlan";

/** The texel of `tex` at cell (i, j) of the grid. */
const fetch = (tex: string) => /* KSL */ `
FN(KV4, ${tex}At, KF i, KF j) {
  return KTEX(${tex}, (KV2(i, j) + KV2(0.5)) / UNI(wfGrid).x);
}
`;

/** Texel `k` of body `q` in row `row` of the bodies texture. */
const BODY = /* KSL */ `
FN(KV4, wfBody, KI q, KI k, KF row) {
  return KTEX(wfBodies, KV2((KF(q * ${WAKE_GPU_BODY_TEXELS} + k) + 0.5) / ${fl(WAKE_GPU_BODIES_WIDTH)}, (row + 0.5) * 0.5));
}
FN(KF, wfSmooth, KF a, KF b, KF x) {
  VAR(KF, t) = clamp((x - a) / (b - a), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}
`;

const GRID = /* KSL */ `
UNIFORM(KV4, wfGrid);
FN(KV2, wfCell, KV2 uv) {
  return floor(uv * UNI(wfGrid).x);
}
`;

export const WAKE_SHIFT = shaderSource(GRID, /* KSL */ `
UNIFORM(KV4, wfShift);
TEXTURE2D(wfSource);
${fetch("wfSource")}
FN(KV4, wakeShift, KV2 uv) {
  VAR(KV2, c) = wfCell(uv) + UNI(wfShift).xy;
  VAR(KF, n) = UNI(wfGrid).x;
  if (c.x < 0.0 || c.y < 0.0 || c.x > n - 1.0 || c.y > n - 1.0) { return KV4(0.0); }
  return wfSourceAt(c.x, c.y);
}
`);

export const WAKE_STAMP = shaderSource(GRID, /* KSL */ `
UNIFORM(KV4, wfCounts);
TEXTURE2D(wfBodies);
${BODY}
FN(KV4, wakeStamp, KV2 uv) {
  VAR(KV4, g) = UNI(wfGrid);
  VAR(KV2, c) = wfCell(uv);
  VAR(KV2, p) = KV2(g.z, g.w) + (c + KV2(0.5)) * g.y;
  VAR(KF, body) = 0.0;
  VAR(KF, rim) = 0.0;
  VAR(KF, foam) = 0.0;
  VAR(KI, count) = KI(UNI(wfCounts).y + 0.5);
  for (VAR(KI, q) = 0; q < ${WAKE_GPU_FOOTPRINTS}; q++) {
    if (q >= count) { break; }
    VAR(KV4, t0) = wfBody(q, 0, 1.0);
    VAR(KV4, t1) = wfBody(q, 1, 1.0);
    VAR(KV4, t2) = wfBody(q, 2, 1.0);
    VAR(KV2, d) = p - t0.xy;
    VAR(KF, along) = d.x * t0.z + d.y * t0.w;
    VAR(KF, across) = d.y * t0.z - d.x * t0.w;
    VAR(KF, u) = along / t1.x;
    VAR(KF, v) = across / t1.y;
    VAR(KF, r2) = u * u + v * v;
    if (r2 < 1.0) {
      VAR(KF, held) = t1.z;
      if (t1.w < 0.5) { held = t1.z * sqrt(1.0 - r2); }
      body = body + held;
      foam = max(foam, t2.x);
      continue;
    }
    // The rim: a hump 4t(1 − t) from the ellipse (ρ = 1) out to ρ = S.
    VAR(KF, t) = (sqrt(r2) - 1.0) / (t2.z - 1.0);
    if (t < 1.0) { rim = rim + t2.y * 4.0 * t * (1.0 - t); }
  }
  return KV4(body, rim, foam, 0.0);
}
`);

const TILE = fl(WAKE_GPU_TILE);
const TILES_PER_ROW = fl(WAKE_GPU_ATLAS / WAKE_GPU_TILE);

/**
 * The footprint atlas (8-bit, filtered): a footprint's mask (0–1) at uv in its tile, one bilinear read, kept half a
 * texel inside the tile so its neighbours never blend in; 0 outside it.
 */
const ATLAS = /* KSL */ `
TEXTURE2D(wfFootprints);
FN(KF, wfFootprintAt, KF slot, KV2 uv) {
  if (uv.x <= 0.0 || uv.y <= 0.0 || uv.x >= 1.0 || uv.y >= 1.0) { return 0.0; }
  VAR(KF, ty) = floor(slot / ${TILES_PER_ROW});
  VAR(KF, tx) = slot - ty * ${TILES_PER_ROW};
  VAR(KV2, c) = clamp(uv * ${TILE}, KV2(0.5), KV2(${TILE} - 0.5));
  return KTEX(wfFootprints, (KV2(tx, ty) * ${TILE} + c) / ${fl(WAKE_GPU_ATLAS)}).x;
}
`;

export const WAKE_WAVE = shaderSource(GRID, /* KSL */ `
UNIFORM(KV4, wfStep);
UNIFORM(KV4, wfFlags);
UNIFORM(KV4, wfCounts);
TEXTURE2D(wfState);
TEXTURE2D(wfStampNow);
TEXTURE2D(wfStampPrev);
TEXTURE2D(wfSolid);
TEXTURE2D(wfBodies);
${ATLAS}
${fetch("wfState")}
${fetch("wfStampNow")}
${fetch("wfStampPrev")}
${fetch("wfSolid")}
${BODY}
FN(KF, wfSourceAt, KF i, KF j) {
  if (UNI(wfFlags).x < 0.5) { return 0.0; }
  VAR(KV4, a) = wfStampNowAt(i, j);
  VAR(KV4, b) = wfStampPrevAt(i, j);
  return ((a.x - a.y) - (b.x - b.y)) * UNI(wfFlags).y;
}
FN(KF, wfNeighbour, KF i, KF j, KF hk) {
  VAR(KF, n) = UNI(wfGrid).x;
  if (i < 0.0 || j < 0.0 || i > n - 1.0 || j > n - 1.0) { return 0.0; }
  if (wfSolidAt(i, j).x > 0.5) { return hk; }
  return wfStateAt(i, j).x - wfSourceAt(i, j);
}
FN(KV4, wakeWave, KV2 uv) {
  VAR(KV4, g) = UNI(wfGrid);
  VAR(KF, n) = g.x;
  VAR(KV2, c) = wfCell(uv);
  VAR(KF, i) = c.x;
  VAR(KF, j) = c.y;
  VAR(KV4, k) = UNI(wfStep);
  VAR(KV4, flags) = UNI(wfFlags);
  // Solid cells hold still. Their foam is only what spreads in, cleared when the mask is sampled again (as the CPU's).
  if (wfSolidAt(i, j).x > 0.5) {
    if (UNI(wfCounts).w > 0.5) { return KV4(0.0); }
    return KV4(0.0, 0.0, wfStateAt(i, j).z, 0.0);
  }
  VAR(KV4, st) = wfStateAt(i, j);
  VAR(KF, s) = wfSourceAt(i, j);
  VAR(KF, hk) = st.x - s;
  VAR(KF, pk) = st.y - s;
  VAR(KF, foam) = st.z;
  // Foam where a body moves the water fast (entering, leaving, its edges): once a frame, before the step's churn.
  if (flags.x > 0.5 && flags.z > 0.5) {
    VAR(KV4, now) = wfStampNowAt(i, j);
    VAR(KF, rate) = abs(now.x - wfStampPrevAt(i, j).x) / flags.w - ${fl(OCC_FOAM_RATE)};
    if (rate > 0.0) { foam = max(foam, now.z * min(1.0, rate / ${fl(OCC_FOAM_RANGE)})); }
  }
  VAR(KF, lap) = wfNeighbour(i - 1.0, j, hk) + wfNeighbour(i + 1.0, j, hk) + wfNeighbour(i, j - 1.0, hk) + wfNeighbour(i, j + 1.0, hk) - 4.0 * hk;
  VAR(KF, v) = (hk + (hk - pk) * k.y + k.x * lap) * k.z;
  VAR(KF, edge) = min(min(i, j), min(n - 1.0 - i, n - 1.0 - j));
  if (edge < ${fl(SPONGE)}) {
    VAR(KF, sp) = (${fl(SPONGE)} - edge) / ${fl(SPONGE)};
    v = v * (1.0 - 0.2 * sp * sp);
  }
  // Foam where the water moves fast (crests breaking at the bow and the sides).
  VAR(KF, churn) = abs(v - hk) / k.w - ${fl(FOAM_CHURN)};
  if (churn > 0.0) { foam = foam + churn * 0.25 * k.w; }
  // The hulls, in order: pull the water under each toward its pressed shape, heap a ridge along its bow, lay foam.
  VAR(KF, cx) = g.z + (i + 0.5) * g.y;
  VAR(KF, cz) = g.w + (j + 0.5) * g.y;
  VAR(KV4, counts) = UNI(wfCounts);
  VAR(KI, hulls) = KI(counts.x + 0.5);
  for (VAR(KI, q) = 0; q < ${WAKE_GPU_HULLS}; q++) {
    if (q >= hulls) { break; }
    VAR(KV4, t0) = wfBody(q, 0, 0.0);
    VAR(KV4, t1) = wfBody(q, 1, 0.0);
    VAR(KV4, t2) = wfBody(q, 2, 0.0);
    // The cells the CPU press visits: its reach around the hull's middle, floored and ceiled to cells.
    if (i < floor((t0.x - t2.w - g.z) / g.y) || i > ceil((t0.x + t2.w - g.z) / g.y)) { continue; }
    if (j < floor((t0.y - t2.w - g.w) / g.y) || j > ceil((t0.y + t2.w - g.w) / g.y)) { continue; }
    VAR(KF, x) = cx - t0.x;
    VAR(KF, z) = cz - t0.y;
    VAR(KF, alongM) = x * t0.z + z * t0.w;
    VAR(KF, acrossM) = x * (0.0 - t0.w) + z * t0.z;
    VAR(KF, along) = alongM / t1.x;
    VAR(KF, across) = acrossM / t1.y;
    VAR(KF, r2) = along * along + across * across;
    VAR(KV4, t4) = wfBody(q, 4, 0.0);
    if (t4.x > 0.5) {
      // ADR 0665: the footprint image, in the node's frame (x across: the forward turned right, (hz, -hx); z along).
      VAR(KV4, t3) = wfBody(q, 3, 0.0);
      VAR(KF, nx) = x + t0.z * t4.w;
      VAR(KF, nz) = z + t0.w * t4.w;
      VAR(KF, lx) = nx * t0.w - nz * t0.z;
      VAR(KF, lz) = nx * t0.z + nz * t0.w;
      VAR(KF, m) = wfFootprintAt(t4.x - 1.0, KV2((lx - t3.z) / t3.x + 0.5, (lz - t3.w) / t3.y + 0.5));
      if (m > 0.004) {
        v = v + (0.0 - t4.y * t4.z * counts.z * m - v) * ${fl(PRESS)};
        VAR(KF, aftF) = clamp(0.6 - along, 0.0, 1.0);
        foam = max(foam, t2.z * min(1.0, 2.0 * m) * aftF);
        continue;
      }
    } else {
      if (r2 < 1.0) {
        VAR(KF, w) = (1.0 - r2) * (1.0 - r2);
        v = v + (0.0 - t2.y * counts.z * w - v) * ${fl(PRESS)};
        VAR(KF, aft) = clamp(0.6 - along, 0.0, 1.0);
        foam = max(foam, t2.z * min(1.0, 2.0 * w) * aft);
        continue;
      }
    }
    VAR(KF, back) = t1.x - alongM;
    if (back < -0.3 || back > t1.w) { continue; }
    VAR(KF, outside) = abs(acrossM) - (max(back, 0.0) * t1.z + 0.1);
    VAR(KF, e) = (outside - 0.15) / ${fl(BOW_WIDTH)};
    VAR(KF, crest) = exp(0.0 - e * e);
    if (crest < 0.02) { continue; }
    VAR(KF, along01) = back / t1.w;
    VAR(KF, taper) = wfSmooth(-0.3, 0.25, back) * (1.0 - wfSmooth(0.55, 1.0, along01));
    VAR(KF, goal) = t2.x * crest * taper;
    if (goal > v) { v = v + (goal - v) * ${fl(BOW_PRESS)}; }
    foam = max(foam, 0.7 * t2.z * crest * taper * (1.0 - wfSmooth(0.15, 0.45, along01)));
  }
  return KV4(v, hk, foam, 0.0);
}
`);

/**
 * A footprint tile: the image (its red channel) at the tile's uv, blurred by the feather (`wfTile`: the tile's slot,
 * and the blur radius in the image's uv), black outside the image; every other texel keeps the previous atlas's.
 */
export const WAKE_TILE = shaderSource(/* KSL */ `
UNIFORM(KV4, wfTile);
TEXTURE2D(wfImage);
TEXTURE2D(wfAtlasPrev);
FN(KF, wfImageAt, KV2 uv) {
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { return 0.0; }
  return KTEX(wfImage, uv).x;
}
FN(KV4, wakeTile, KV2 uv) {
  VAR(KV4, t) = UNI(wfTile);
  VAR(KF, ty) = floor(t.x / ${TILES_PER_ROW});
  VAR(KF, tx) = t.x - ty * ${TILES_PER_ROW};
  VAR(KV2, local) = uv * ${TILES_PER_ROW} - KV2(tx, ty);
  if (local.x < 0.0 || local.y < 0.0 || local.x >= 1.0 || local.y >= 1.0) { return KTEX(wfAtlasPrev, uv); }
  // A 7 x 7 Gaussian over the feather's radius (sigma a third of it): the edge softens over about the feather.
  VAR(KF, sum) = 0.0;
  VAR(KF, weight) = 0.0;
  for (VAR(KI, j) = -3; j <= 3; j++) {
    for (VAR(KI, i) = -3; i <= 3; i++) {
      VAR(KV2, o) = KV2(KF(i), KF(j)) / 3.0;
      VAR(KF, w) = exp(0.0 - 4.5 * dot(o, o));
      sum = sum + wfImageAt(local + o * t.yz) * w;
      weight = weight + w;
    }
  }
  return KV4(sum / weight, 0.0, 0.0, 0.0);
}
`);

export const WAKE_FOAM = shaderSource(GRID, /* KSL */ `
UNIFORM(KV4, wfFade);
TEXTURE2D(wfState);
${fetch("wfState")}
FN(KF, wfFoamAt, KF i, KF j) {
  VAR(KF, n) = UNI(wfGrid).x;
  if (i < 0.0 || j < 0.0 || i > n - 1.0 || j > n - 1.0) { return 0.0; }
  return wfStateAt(i, j).z;
}
FN(KV4, wakeFoam, KV2 uv) {
  VAR(KV2, c) = wfCell(uv);
  VAR(KV4, st) = wfStateAt(c.x, c.y);
  VAR(KF, avg) = (wfFoamAt(c.x - 1.0, c.y) + wfFoamAt(c.x + 1.0, c.y) + wfFoamAt(c.x, c.y - 1.0) + wfFoamAt(c.x, c.y + 1.0)) * 0.25;
  return KV4(st.x, st.y, min(1.5, (st.z + (avg - st.z) * ${fl(FOAM_SPREAD)}) * UNI(wfFade).x), 0.0);
}
`);

export const WAKE_PACK = shaderSource(GRID, /* KSL */ `
TEXTURE2D(wfState);
${fetch("wfState")}
FN(KV4, wakePack, KV2 uv) {
  VAR(KV4, g) = UNI(wfGrid);
  VAR(KF, n) = g.x;
  VAR(KV2, c) = wfCell(uv);
  VAR(KV4, st) = wfStateAt(c.x, c.y);
  // Central differences inside, one-sided (over one cell) at the border, as WakeField.pack.
  VAR(KF, r) = min(c.x + 1.0, n - 1.0);
  VAR(KF, l) = max(c.x - 1.0, 0.0);
  VAR(KF, u) = min(c.y + 1.0, n - 1.0);
  VAR(KF, d) = max(c.y - 1.0, 0.0);
  VAR(KF, dx) = (wfStateAt(r, c.y).x - wfStateAt(l, c.y).x) / ((r - l) * g.y);
  VAR(KF, dz) = (wfStateAt(c.x, u).x - wfStateAt(c.x, d).x) / ((u - d) * g.y);
  return KV4(st.x, dx, dz, min(1.0, st.z));
}
`);

/** Every kernel: its source and the function it draws. */
export const WAKE_KERNELS = {
  shift: { source: WAKE_SHIFT, entry: "wakeShift" },
  stamp: { source: WAKE_STAMP, entry: "wakeStamp" },
  wave: { source: WAKE_WAVE, entry: "wakeWave" },
  foam: { source: WAKE_FOAM, entry: "wakeFoam" },
  pack: { source: WAKE_PACK, entry: "wakePack" },
  tile: { source: WAKE_TILE, entry: "wakeTile" },
} as const;

export type WakeKernel = keyof typeof WAKE_KERNELS;

/**
 * The field's textures: two state targets and two stamp targets (ping-pong), the packed target the water shader reads,
 * two footprint atlases (`WAKE_GPU_ATLAS` a side, ping-pong), two uploaded textures (bodies, RGBA float
 * `WAKE_GPU_BODIES_WIDTH` × 2; solid, one channel, 1 = solid), and footprint images by asset reference (`image:…`).
 */
export type WakeTexture = "state0" | "state1" | "stamp0" | "stamp1" | "packed" | "atlas0" | "atlas1" | "bodies" | "solid" | `image:${string}`;

/** What runs the kernels: the renderer, or a test's JavaScript device. Every target is the field's size, RGBA. */
export interface WakeFieldDevice {
  /** Draw `kernel` over the whole of `target`, its textures bound to `textures` and its uniforms set. */
  draw(kernel: WakeKernel, target: WakeTexture, uniforms: Readonly<Record<string, readonly number[]>>, textures: Readonly<Record<string, WakeTexture>>): void;
  /** Set `target` to 0 everywhere. */
  clear(target: WakeTexture): void;
  /** Upload the bodies texels, and the solid texels (null: no mask, read as open water everywhere). */
  uploadBodies(texels: Float32Array): void;
  uploadSolid(texels: Uint8Array | null, n: number): void;
  /** Whether a footprint image (an asset reference) has loaded, so it can be bound as `image:<reference>`. */
  imageReady(image: string): boolean;
}

/**
 * Runs a `WakeFieldPlan`'s frame on a device: the pass sequence of ADR 0665 (shift, stamp, a wave and a foam pass per
 * step, pack), keeping which state and stamp target is current. One per field.
 */
export class WakeFieldRunner {
  private state = 0;
  private stamp = 0;
  private atlas = 0;

  constructor(private readonly device: WakeFieldDevice) {}

  /** Runs `plan.frame` and tells the plan it ran. Returns whether the packed texture changed. */
  run(plan: WakeFieldPlan): boolean {
    const f = plan.frame, d = this.device;
    const n = plan.resolution, cell = plan.cell;
    let changed = false;
    if (f.clear) {
      for (const t of ["state0", "state1", "stamp0", "stamp1", "packed"] as const) d.clear(t);
      changed = true;
    }
    if (f.solid || (f.clear && !f.solidOn) || (!f.solidOn && this.solidOn)) {
      d.uploadSolid(f.solidOn ? f.solid : null, n);
      this.solidFresh = f.solid !== null;
    }
    this.solidOn = f.solidOn;
    // The grid as it is after this frame's shift: the stamps and the press are in the new place.
    const grid = [n, cell, plan.originX, plan.originZ];
    if (f.shift) {
      const shift = [f.shift[0], f.shift[1], 0, 0];
      d.draw("shift", this.stateName(1), { wfGrid: grid, wfShift: shift }, { wfSource: this.stateName(0) });
      this.state ^= 1;
      d.draw("shift", this.stampName(1), { wfGrid: grid, wfShift: shift }, { wfSource: this.stampName(0) });
      this.stamp ^= 1;
      changed = true;
    }
    if (f.steps > 0) {
      d.uploadBodies(f.bodies);
      const counts = [f.hulls, f.footprints, 1, 0];
      // Footprint tiles whose images have loaded: each drawn into the other atlas, which then becomes current.
      for (const job of f.tileJobs) {
        if (!d.imageReady(job.image)) continue;
        d.draw("tile", this.atlasName(1), { wfTile: [job.slot, job.blur[0], job.blur[1], 0] }, { wfImage: `image:${job.image}`, wfAtlasPrev: this.atlasName(0) });
        this.atlas ^= 1;
        plan.tileFilled(job.slot);
      }
      if (f.stamp) {
        d.draw("stamp", this.stampName(1), { wfGrid: grid, wfCounts: counts }, { wfBodies: "bodies" });
        this.stamp ^= 1; // the new stamp is current; the other target holds last frame's, which the change is measured from
      }
      const dt = WAKE_FIELD_STEP;
      const step = [(WAKE_FIELD_WAVE_SPEED * dt / cell) ** 2, Math.exp(-DAMPING * dt), Math.exp(-SETTLE * dt), dt];
      const fade = [Math.exp(-dt / FOAM_LIFE), 0, 0, 0];
      for (let s = 0; s < f.steps; s++) {
        counts[2] = f.pulses[s]!;
        counts[3] = this.solidFresh ? 1 : 0;
        this.solidFresh = false;
        const flags = [f.stamp ? 1 : 0, 1 / f.steps, s === 0 ? 1 : 0, f.steps * dt];
        d.draw("wave", this.stateName(1), { wfGrid: grid, wfStep: step, wfFlags: flags, wfCounts: counts }, {
          wfState: this.stateName(0), wfStampNow: this.stampName(0), wfStampPrev: this.stampName(1), wfSolid: "solid", wfBodies: "bodies", wfFootprints: this.atlasName(0),
        });
        this.state ^= 1;
        d.draw("foam", this.stateName(1), { wfGrid: grid, wfFade: fade }, { wfState: this.stateName(0) });
        this.state ^= 1;
      }
      changed = true;
    }
    if (changed) d.draw("pack", "packed", { wfGrid: grid }, { wfState: this.stateName(0) });
    plan.ran();
    return changed;
  }

  private solidOn = false;
  /** The solid mask was sampled again since the last step: the next step clears the solid cells' foam. */
  private solidFresh = false;

  /** The current state target (0) or the other one (1). */
  private stateName(which: 0 | 1): WakeTexture {
    return (this.state ^ which) === 0 ? "state0" : "state1";
  }

  /** The current footprint atlas (0) or the other one (1). */
  private atlasName(which: 0 | 1): WakeTexture {
    return (this.atlas ^ which) === 0 ? "atlas0" : "atlas1";
  }

  /** The current stamp target (0) or the other one (1). */
  private stampName(which: 0 | 1): WakeTexture {
    return (this.stamp ^ which) === 0 ? "stamp0" : "stamp1";
  }
}
