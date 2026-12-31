// ADR 0782 §2–§4: the VSM kernels' rules, run as the JavaScript of the very KSL the kernels compile (`VSM_RULES.js()`),
// against hand cases: marking at stride 1 and 2, the pixel's position, tiles against lights, coarse pages, what an entry
// becomes at a frame's start, its list, allocation from the free stack then the oldest reclaimable pages (with the pool's
// initial contents from `pool.ts`), the render order and cut, dispatch sizes, invalidation, and which casters a page takes.
import { describe, expect, it } from "vitest";
import { VIRTUAL_SHADOW_TIERS } from "../lights/virtualShadowRules";
import { CASTER_FLAGS, CASTER_LEVELS, DIRTY_KIND, ENTRY_FLAGS, LISTS, MAP_KIND, NO_PAGE, NONE, PAIR_POOL, PHYSICAL } from "./layout";
import { EVICT_FRAMES, levelTexel, LOCAL_ENTRIES, LOCAL_NEAR, LOCAL_RANK_BASE, localTexel, MIP_START, PAGE_TEXELS, PAGES, slotPage, spotClip } from "./pageMath";
import { initialPages, initialPhysical, poolLayout } from "./pool";
import { VSM_CACHE, VSM_RULES } from "./rules";
import { DEPTH_DISTRIBUTION_SCALE, sliceDepth } from "../volumetricGrid";

const ksl = VSM_RULES.js();
const fn = (name: string) => ksl.fn(name) as (...a: unknown[]) => never;
const { ALLOCATED, VALID, RENDERED, MOVER, MOVER_LAST } = ENTRY_FLAGS;

describe("marking rules (ADR 0782 §2)", () => {
  const marked = fn("vsmMarked") as (x: number, y: number, frame: number, stride: number) => boolean;

  it("marks every pixel at stride 1", () => {
    for (let frame = 0; frame < 4; frame++) for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) expect(marked(x, y, frame, 1)).toBe(true);
  });

  it("marks one pixel of each 2 × 2 cell at stride 2, every pixel of it once over 4 frames, in the order (0,0) (1,0) (1,1) (0,1)", () => {
    const order: string[] = [];
    for (let frame = 0; frame < 4; frame++) {
      const hits: string[] = [];
      for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) if (marked(x, y, frame, 2)) hits.push(`${x},${y}`);
      expect(hits).toHaveLength(1);
      order.push(hits[0]!);
    }
    expect(order).toEqual(["0,0", "1,0", "1,1", "0,1"]);
    // The same in every cell, and the rotation repeats.
    expect(marked(6, 10, 0, 2)).toBe(true);
    expect(marked(7, 11, 2, 2)).toBe(true);
    expect(marked(7, 11, 6, 2)).toBe(true);
    expect(marked(7, 11, 5, 2)).toBe(false);
  });

  it("takes only depths in front of the far value as surfaces", () => {
    const surface = fn("vsmIsSurface") as (z: number, far: number) => boolean;
    expect(surface(10, 1000)).toBe(true);
    expect(surface(0, 1000)).toBe(false);
    expect(surface(1000, 1000)).toBe(false);
  });

  it("rebuilds a pixel's forward position as contactShadowMarch does (ndc from the viewport, rows up from the bottom)", () => {
    const ndc = fn("vsmPixelNdc") as (p: number, origin: number, size: number) => number;
    expect(ndc(0, 0, 4)).toBe(-0.75); // row 0 is the bottom of the view (Babylon's WebGPU render targets, ADR 0810)
    expect(ndc(3, 0, 4)).toBe(0.75);
    expect(ndc(13, 10, 4)).toBe(0.75); // the viewport's origin
    const forward = fn("vsmForward") as (z: number, n: number, k: number[]) => number;
    // z (k0 + k1 n) + k2 + k3 n: a symmetric perspective (k1 = tan) at depth 10 and ndc 0.5.
    expect(forward(10, 0.5, [0, 1, 0, 0])).toBe(5);
    expect(forward(10, 0.5, [0.2, 1, 0.5, 2])).toBe(10 * 0.7 + 0.5 + 1);
    expect(fn("vsmFootprint")(10, 0.002, 0.001)).toBeCloseTo(0.021, 9);
  });

  it("puts a froxel slice where volumetric fog's grid does, and spans a froxel's column at its depth (ADR 0812)", () => {
    const slice = fn("vsmSliceDepth") as (w: number, slices: number, start: number, end: number, distribution: number) => number;
    for (const w of [0, 0.5, 17, 64, 127.5, 128]) expect(slice(w, 128, 0.1, 180, DEPTH_DISTRIBUTION_SCALE)).toBeCloseTo(sliceDepth(w, 128, 0.1, 180), 4);
    // The same depth from the grid's scale worked out once (a column's walk over its slices).
    const scale = (fn("vsmSliceScale") as (slices: number, start: number, end: number, distribution: number) => number)(128, 0.1, 180, DEPTH_DISTRIBUTION_SCALE);
    const at = fn("vsmSliceAt") as (w: number, start: number, distribution: number, scale: number) => number;
    for (const w of [0, 0.5, 17, 64, 127.5, 128]) expect(at(w, 0.1, DEPTH_DISTRIBUTION_SCALE, scale)).toBe(slice(w, 128, 0.1, 180, DEPTH_DISTRIBUTION_SCALE));
    const froxel = fn("vsmFroxelFootprint") as (z: number, k: number[], columns: number) => number;
    // A symmetric 90° perspective (x = z·n): 20 m across at depth 10, so 0.125 m a column of 160.
    expect(froxel(10, [0, 1, 0, 0], 160)).toBeCloseTo(0.125, 9);
    // An orthographic view 40 m across (x = 20 n), at any depth.
    expect(froxel(10, [0, 0, 0, 20], 160)).toBeCloseTo(0.25, 9);
  });

  it("gives a tile a light when its rectangle and depth range meet the tile's", () => {
    const hit = fn("vsmTileHit") as (rect: number[], tile: number[], near: number, far: number, dMin: number, dMax: number) => boolean;
    const tile = [8, 8, 16, 16];
    expect(hit([0, 0, 9, 9], tile, 5, 6, 0, 10)).toBe(true);
    expect(hit([0, 0, 8, 100], tile, 5, 6, 0, 10)).toBe(false); // ends where the tile starts
    expect(hit([16, 0, 30, 30], tile, 5, 6, 0, 10)).toBe(false);
    expect(hit([0, 0, 30, 30], tile, 5, 6, 7, 10)).toBe(false); // the tile's surfaces are nearer than the light's range
    expect(hit([0, 0, 30, 30], tile, 5, 6, 0, 4.9)).toBe(false);
    expect(hit([0, 0, 30, 30], tile, 5, 6, 6, 9)).toBe(true);
  });

  it("marks the coarse level's 8 × 8 pages from −4 to +3 around the window's centre, one a lane", () => {
    const off = fn("vsmCoarseOffset") as (lane: number, axis: number) => number;
    const seen = new Set<string>();
    for (let lane = 0; lane < 64; lane++) seen.add(`${off(lane, 0)},${off(lane, 1)}`);
    expect(seen.size).toBe(64);
    expect([off(0, 0), off(0, 1), off(63, 0), off(63, 1)]).toEqual([-4, -4, 3, 3]);
  });

  it("picks a spot's map, or the point face the direction lies in", () => {
    const map = fn("vsmLocalMap") as (first: number, kind: number, d: number[]) => number;
    expect(map(20, MAP_KIND.SPOT, [0, -1, 0])).toBe(20);
    expect(map(20, MAP_KIND.POINT, [1, 0.1, 0])).toBe(20);
    expect(map(20, MAP_KIND.POINT, [-1, 0.1, 0])).toBe(21);
    expect(map(20, MAP_KIND.POINT, [0, -1, 0])).toBe(22);
    expect(map(20, MAP_KIND.POINT, [0, 0, -1])).toBe(25);
  });
});

describe("page management rules (ADR 0782 §3)", () => {
  const after = fn("vsmAfterFrame") as (word: number, invalidate: boolean) => number;

  it("starts a frame: drops RENDERED, shifts MOVER into MOVER_LAST, drops VALID only when the map is invalidated", () => {
    const page = 7;
    expect(after(ALLOCATED | VALID | RENDERED | page, false)).toBe(ALLOCATED | VALID | page);
    expect(after(ALLOCATED | VALID | MOVER | page, false)).toBe(ALLOCATED | VALID | MOVER_LAST | page);
    expect(after(ALLOCATED | VALID | MOVER_LAST | page, false)).toBe(ALLOCATED | VALID | page);
    expect(after(ALLOCATED | VALID | page, true)).toBe(ALLOCATED | page);
    expect(after(NO_PAGE, true)).toBe(NO_PAGE);
  });

  it("frees a sun level's slot when the window's scroll moved the page under it", () => {
    const out = fn("vsmScrolledOut") as (slot: number, origin: number, previous: number) => boolean;
    // Window origin 100 → 101: the slot of page 36 (100 − 64) now holds page 164.
    const left = ((100 - 64) % PAGES + PAGES) % PAGES;
    expect(slotPage(left, 101)).toBe(164);
    expect(out(left, 101, 100)).toBe(true);
    expect(out((left + 1) % PAGES, 101, 100)).toBe(false);
    expect(out(5, 100, 100)).toBe(false);
    // A jump of a whole window frees every slot.
    for (let s = 0; s < PAGES; s += 17) expect(out(s, 300, 100)).toBe(true);
  });

  it("lists a requested entry: NEED without a page, DRAW when invalid and not drawn this frame, none when valid", () => {
    const list = fn("vsmEntryList") as (word: number) => number;
    expect(list(NO_PAGE)).toBe(LISTS.NEED);
    expect(list(NO_PAGE | MOVER_LAST)).toBe(LISTS.NEED);
    expect(list(ALLOCATED | 3)).toBe(LISTS.DRAW);
    expect(list(ALLOCATED | VALID | 3)).toBe(-1);
    expect(list(ALLOCATED | RENDERED | 3)).toBe(-1); // an earlier view drew it this frame
    const composes = fn("vsmComposes") as (word: number) => boolean;
    const composable = fn("vsmComposable") as (word: number) => boolean;
    expect([composes(ALLOCATED | MOVER), composes(ALLOCATED | MOVER_LAST), composes(ALLOCATED | VALID)]).toEqual([true, true, false]);
    expect([composable(ALLOCATED | VALID | MOVER), composable(ALLOCATED | MOVER), composable(NO_PAGE | VALID)]).toEqual([true, false, false]);
  });

  it("allocates keeping the movers' flags, and evicts keeping them too", () => {
    expect(fn("vsmAllocated")(NO_PAGE | MOVER | VALID, 42)).toBe(ALLOCATED | MOVER | 42);
    expect(fn("vsmEvicted")(ALLOCATED | VALID | MOVER_LAST | 42)).toBe(MOVER_LAST | NO_PAGE);
    expect(fn("vsmFreeAfter")(10, 4)).toBe(6);
    expect(fn("vsmFreeAfter")(3, 8)).toBe(0);
  });

  /**
   * One view's allocation as the kernels run it, through the rules: ages into buckets (`AGE_*`), the reclaim list oldest
   * first, then `ALLOCATE`'s item `i` from the free stack's top, then the reclaim list, then a failure.
   */
  function allocateView(state: { pages: Uint32Array; free: number; physical: Uint32Array; owners: Map<number, number> }, need: readonly number[], frame: number, staticPages: number) {
    const age = fn("vsmAgeBucket") as (a: number, e: number) => number;
    const takeFree = fn("vsmTakeFree") as (i: number, free: number) => number;
    const takeReclaim = fn("vsmTakeReclaim") as (i: number, free: number, reclaim: number) => number;
    const buckets: number[][] = Array.from({ length: 8 }, () => []);
    for (let p = 0; p < staticPages; p++) {
      if (state.physical[p * PHYSICAL.WORDS + PHYSICAL.OWNER] === NONE) continue;
      const b = age(frame - state.physical[p * PHYSICAL.WORDS + PHYSICAL.USED]!, EVICT_FRAMES);
      if (b >= 0) buckets[b]!.push(p);
    }
    const reclaim = buckets.flat();
    const got: (number | null)[] = [];
    for (let i = 0; i < need.length; i++) {
      const f = takeFree(i, state.free);
      let page: number;
      if (f >= 0) page = state.pages[f]!;
      else {
        const r = takeReclaim(i, state.free, reclaim.length);
        if (r < 0) {
          got.push(null);
          continue;
        }
        page = reclaim[r]!;
        state.owners.delete(state.physical[page * PHYSICAL.WORDS + PHYSICAL.OWNER]!);
      }
      state.physical[page * PHYSICAL.WORDS + PHYSICAL.OWNER] = need[i]!;
      state.physical[page * PHYSICAL.WORDS + PHYSICAL.USED] = frame;
      state.owners.set(need[i]!, page);
      got.push(page);
    }
    state.free = fn("vsmFreeAfter")(state.free, need.length);
    return got;
  }

  it("allocates under pressure: the free pages first (page 0 first), then the least recently used reclaimable pages, else failures", () => {
    const tier = { ...VIRTUAL_SHADOW_TIERS.medium, staticPages: 4 };
    const layout = poolLayout(tier, { localLights: 0, casters: 1, dirty: 1, bins: 1, views: 1, tiles: 1 });
    const state = { pages: initialPages(layout), free: layout.staticPages, physical: initialPhysical(layout), owners: new Map<number, number>() };
    // Frame 1: six entries want pages; the pool has four.
    expect(allocateView(state, [100, 101, 102, 103, 104, 105], 1, 4)).toEqual([0, 1, 2, 3, null, null]);
    expect(state.free).toBe(0);
    // Entry 102 and 103 are requested again at frame 60 (their pages touched); 100 and 101 are not.
    for (const e of [102, 103]) state.physical[state.owners.get(e)! * PHYSICAL.WORDS + PHYSICAL.USED] = 60;
    // Frame 70: 100 and 101's pages are 69 frames old (reclaimable), 102 and 103's 10 (not).
    expect(allocateView(state, [200, 201, 202], 70, 4)).toEqual([0, 1, null]);
    expect(state.owners.has(100)).toBe(false);
    // Frame 100: 103 is 80 frames old, 102 40, 200 and 201 30: all reclaimable, the oldest first. Ages within one
    // doubling of EVICT_FRAMES share a bucket (30–59 here), in any order on the GPU.
    state.physical[state.owners.get(103)! * PHYSICAL.WORDS + PHYSICAL.USED] = 20;
    const got = allocateView(state, [300, 301, 302, 303], 100, 4);
    expect(got[0]).toBe(3);
    expect(got.slice(1).sort()).toEqual([0, 1, 2]);
  });

  it("orders pages to draw coarsest first: a sun level by its level, a local mip from the local rank base", () => {
    const rank = fn("vsmRenderRank") as (kind: number, base: number, index: number) => number;
    expect(rank(MAP_KIND.SUN, 15, 1234)).toBe(15);
    expect(rank(MAP_KIND.SUN, 2, 0)).toBe(2);
    expect(rank(MAP_KIND.SPOT, LOCAL_RANK_BASE, 5)).toBe(LOCAL_RANK_BASE);
    expect(rank(MAP_KIND.POINT, LOCAL_RANK_BASE, MIP_START[3]!)).toBe(LOCAL_RANK_BASE + 3);
    expect(rank(MAP_KIND.POINT, LOCAL_RANK_BASE, LOCAL_ENTRIES - 1)).toBe(LOCAL_RANK_BASE + 7);
    const taken = fn("vsmRenderTaken") as (at: number, ppf: number) => boolean;
    expect([taken(63, 64), taken(64, 64)]).toEqual([true, false]);
  });

  it("sizes a list's dispatch: 64 items a workgroup, rows past 65535 workgroups, nothing for an empty list", () => {
    const x = fn("vsmGroupsX") as (n: number) => number;
    const y = fn("vsmGroupsY") as (n: number) => number;
    expect([x(0), y(0)]).toEqual([0, 1]);
    expect([x(1), y(1)]).toEqual([1, 1]);
    expect([x(64), x(65), y(65)]).toEqual([1, 2, 1]);
    expect([x(64 * 70000), y(64 * 70000)]).toEqual([65535, 2]);
  });
});

describe("invalidation and culling rules (ADR 0782 §3–§4)", () => {
  it("clears VALID under a still caster's box and sets MOVER under a mover's", () => {
    const keep = fn("vsmDirtyKeep") as (kind: number) => number;
    const add = fn("vsmDirtyAdd") as (kind: number) => number;
    const word = ALLOCATED | VALID | 9;
    expect(((word & keep(DIRTY_KIND.STILL)) | add(DIRTY_KIND.STILL)) >>> 0).toBe(ALLOCATED | 9);
    expect(((word & keep(DIRTY_KIND.MOVER)) | add(DIRTY_KIND.MOVER)) >>> 0).toBe(ALLOCATED | VALID | MOVER | 9);
  });

  it("draws still casters into the static pool and movers into the composite pool; never hidden or non-casting ones", () => {
    const takes = fn("vsmCasterTakes") as (flags: number, pool: number) => boolean;
    const { LIVE, CASTS, MOVER: M, HIDDEN, CUTOUT } = CASTER_FLAGS;
    expect(takes(LIVE | CASTS, PAIR_POOL.STATIC)).toBe(true);
    expect(takes(LIVE | CASTS | CUTOUT, PAIR_POOL.STATIC)).toBe(true);
    expect(takes(LIVE | CASTS, PAIR_POOL.COMPOSITE)).toBe(false);
    expect(takes(LIVE | CASTS | M, PAIR_POOL.COMPOSITE)).toBe(true);
    expect(takes(LIVE | CASTS | M, PAIR_POOL.STATIC)).toBe(false);
    expect(takes(LIVE | CASTS | HIDDEN, PAIR_POOL.STATIC)).toBe(false);
    expect(takes(LIVE, PAIR_POOL.STATIC)).toBe(false);
    expect(takes(CASTS, PAIR_POOL.STATIC)).toBe(false);
  });

  it("draws a caster into sun levels no finer than its minLevel, and into every local light's map (ADR 0786 §2.4)", () => {
    const takes = fn("vsmLevelTakes") as (minLevel: number, kind: number, level: number) => boolean;
    expect(takes(0, MAP_KIND.SUN, 2)).toBe(true);
    expect(takes(12, MAP_KIND.SUN, 11)).toBe(false);
    expect(takes(12, MAP_KIND.SUN, 12)).toBe(true);
    expect(takes(12, MAP_KIND.SUN, 15)).toBe(true);
    expect(takes(12, MAP_KIND.SPOT, 0)).toBe(true);
    expect(takes(12, MAP_KIND.POINT, 0)).toBe(true);
  });

  it("draws a caster that stands for a range of sun levels into those alone", () => {
    const takes = fn("vsmLevelTakes") as (levels: number, kind: number, level: number) => boolean;
    const range = 9 | (12 << CASTER_LEVELS.PAST_SHIFT);
    expect([8, 9, 11, 12, 15].map((level) => takes(range, MAP_KIND.SUN, level))).toEqual([false, true, true, false, false]);
    expect(takes(range, MAP_KIND.SPOT, 0)).toBe(true);
    expect(takes(range | CASTER_LEVELS.SUN_ALONE, MAP_KIND.POINT, 0)).toBe(false);
    expect(takes(range | CASTER_LEVELS.SUN_ALONE, MAP_KIND.SUN, 10)).toBe(true);
  });

  it("neither reads nor keeps a page some of whose pairs had no room, and draws it again when it is asked for", () => {
    const [unfilled, list, composable] = ["vsmUnfilled", "vsmEntryList", "vsmComposable"].map(fn) as ((word: number) => number | boolean)[];
    const drawn = ALLOCATED | VALID | RENDERED | MOVER | 41;
    const word = unfilled!(drawn) as number;
    expect(word).toBe(ALLOCATED | MOVER | 41); // (its page and its movers stay)
    expect(composable!(word)).toBe(false);
    expect(list!(drawn)).toBe(-1);
    expect(list!(word)).toBe(LISTS.DRAW);
  });

  describe("how far off its page's texels an error of a surface puts its shadow", () => {
    const texels = fn("vsmErrorTexels") as (c0: number[], c1: number[], c2: number[], c3: number[], kind: number, texel: number, mip: number, centre: number[], radius: number, error: number) => number;
    const columns = (m: number[]) => [m.slice(0, 4), m.slice(4, 8), m.slice(8, 12), m.slice(12, 16)] as const;

    it("is the error in the level's texels across a sun level, wherever the caster is", () => {
      const turned = [0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 5, 6, 7, 1];
      for (const level of [3, 10, 15]) expect(texels(...columns(turned), MAP_KIND.SUN, levelTexel(level), 0, [40, -7, 300], 2, 0.5)).toBeCloseTo(0.5 / levelTexel(level), 9);
    });

    it("is at least what a point of the sphere, moved so far, moves by in a local map, and little more in the middle of it", () => {
      const angle = 1.4, far = 50, size = PAGES * PAGE_TEXELS;
      const m = new Array<number>(16).fill(0);
      spotClip([1, 9, -3, 0.3, -1, 0.2, angle, far], LOCAL_NEAR, m, 0);
      const at = (p: number[]) => [0, 1, 3].map((r) => m[r]! * p[0]! + m[4 + r]! * p[1]! + m[8 + r]! * p[2]! + m[12 + r]!) as [number, number, number];
      let seen = 0;
      for (const [centre, radius] of [[[1.5, 4, -2.8], 0.6], [[3.9, 0, -1], 1.5], [[-2, 2, -1], 1], [[1.2, 7, -2.7], 1.2], [[2, 8.2, -2], 1]] as [number[], number][]) {
        for (const mip of [0, 3]) {
          const bound = texels(...columns(m), MAP_KIND.SPOT, localTexel(angle), mip, centre, radius, 0.02);
          let most = 0;
          for (let i = 0; i < 3000; i++) {
            const up = 1 - (2 * (i + 0.5)) / 3000, turn = i * 2.399963229728653, round = Math.sqrt(1 - up * up);
            const p = [centre[0]! + radius * round * Math.cos(turn), centre[1]! + radius * up, centre[2]! + radius * round * Math.sin(turn)];
            const [x, y, w] = at(p);
            if (w < LOCAL_NEAR || Math.abs(x) > w || Math.abs(y) > w) continue; // (no page has it)
            // a short move across the ray, away from the axis: what the map stretches most
            const h = 1e-5, away = [p[0]! - 1, p[1]! - 9, p[2]! + 3], d = Math.hypot(...away);
            for (const way of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
              const along = (way[0]! * away[0]! + way[1]! * away[1]! + way[2]! * away[2]!) / d;
              const across = way.map((v, k) => v - (along * away[k]!) / d), length = Math.hypot(...across);
              const [qx, qy, qw] = at(p.map((v, k) => v + (across[k]! / length) * h));
              most = Math.max(most, ((Math.hypot(qx / qw - x / w, qy / qw - y / w) * size) / 2 / h / 2 ** mip) * 0.02);
              seen++;
            }
          }
          expect(most).toBeLessThanOrEqual(bound * 1.001);
          if (radius === 0.6) expect(most).toBeGreaterThan(bound * 0.8);
        }
      }
      expect(seen).toBeGreaterThan(10_000);
    });
  });

  it("skips casters smaller than minSize from the eye (ADR 0710), and none when it is 0", () => {
    const big = fn("vsmBigEnough") as (lo: number[], hi: number[], eye: number[], min: number) => boolean;
    // Half-diagonal √3 · 0.5 ≈ 0.87 at 100 m: 0.0087.
    expect(big([99.5, -0.5, -0.5], [100.5, 0.5, 0.5], [0, 0, 0], 0.008)).toBe(true);
    expect(big([99.5, -0.5, -0.5], [100.5, 0.5, 0.5], [0, 0, 0], 0.009)).toBe(false);
    expect(big([99.5, -0.5, -0.5], [100.5, 0.5, 0.5], [0, 0, 0], 0)).toBe(true);
  });

  it("pairs a caster with a page its bounds overlap, not one they only touch", () => {
    const over = fn("vsmOverlaps") as (a: number[], b: number[]) => boolean;
    expect(over([0, 0, 2, 2], [1, 1, 3, 3])).toBe(true);
    expect(over([0, 0, 1, 1], [1, 0, 2, 1])).toBe(false);
    expect(over([0, 0, 4, 4], [1, 1, 2, 2])).toBe(true);
    expect(over([5, 5, 6, 6], [1, 1, 2, 2])).toBe(false);
  });
});

describe("SMRT rules (ADR 0782 §5, wave 3 T16)", () => {
  it("turns the noise each frame, repeats every 64 frames and stays in [0, 1)", () => {
    const noise = fn("vsmNoise") as (x: number, y: number, frame: number) => number;
    const seen = new Set<number>();
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++) {
        const n = noise(x, y, 3);
        expect(n).toBeGreaterThanOrEqual(0);
        expect(n).toBeLessThan(1);
        seen.add(Math.round(n * 16));
      }
    // Spread over the range, not one value.
    expect(seen.size).toBeGreaterThan(10);
    expect(noise(5, 7, 1)).not.toBeCloseTo(noise(5, 7, 2), 3);
    expect(noise(5, 7, 1)).toBeCloseTo(noise(5, 7, 65), 6);
  });

  it("traces only with rays and a cone", () => {
    const traces = fn("vsmTraces") as (rays: number, tanHalf: number) => boolean;
    expect(traces(4, 0.01)).toBe(true);
    expect(traces(0, 0.01)).toBe(false);
    expect(traces(4, 0)).toBe(false);
  });

  it("spreads the rays over the sun's disc: every offset inside it, at distinct angles, turned by the noise", () => {
    const offset = fn("vsmRayOffset") as (ray: number, rays: number, noise: number, tanHalf: number) => number[];
    const tanHalf = Math.tan((2 * Math.PI) / 360);
    const angles = new Set<number>();
    for (let r = 0; r < 8; r++) {
      const [x, y] = offset(r, 8, 0, tanHalf);
      expect(Math.hypot(x!, y!)).toBeLessThanOrEqual(tanHalf + 1e-9);
      expect(Math.hypot(x!, y!)).toBeGreaterThan(0);
      angles.add(Math.round(Math.atan2(y!, x!) * 100));
    }
    expect(angles.size).toBe(8);
    // Rays at equal areas: radius √((r + ½) / n).
    expect(Math.hypot(...offset(3, 4, 0, 1))).toBeCloseTo(Math.sqrt(3.5 / 4), 5);
    // The noise turns the spiral (a quarter turn), keeping the radius.
    const a = offset(1, 4, 0, 1), b = offset(1, 4, 0.25, 1);
    expect(Math.hypot(...b)).toBeCloseTo(Math.hypot(...a), 6);
    expect(b[0]).toBeCloseTo(-a[1]!, 5);
    expect(b[1]).toBeCloseTo(a[0]!, 5);
  });

  it("marches from the shortest step to the casters' nearest depth, geometrically, never shorter than the first step", () => {
    const length = fn("vsmRayLength") as (height: number, shortest: number) => number;
    const step = fn("vsmRayStep") as (k: number, steps: number, jitter: number, shortest: number, longest: number) => number;
    expect(length(40, 0.1)).toBe(40);
    expect(length(-3, 0.1)).toBe(0.1);
    const at = [0, 1, 2, 3].map((k) => step(k, 4, 0, 0.1, 25.6));
    expect(at[0]).toBeCloseTo(0.1, 6);
    // Each step 4× the last: (25.6 / 0.1)^(1/4) = 4.
    for (let k = 1; k < 4; k++) expect(at[k]! / at[k - 1]!).toBeCloseTo(4, 4);
    // The jitter moves a step within its interval, the last never past the longest.
    expect(step(0, 4, 0.5, 0.1, 25.6)).toBeCloseTo(0.2, 5);
    expect(step(3, 4, 0.999, 0.1, 25.6)).toBeLessThan(25.6);
  });

  it("blocks a ray behind the stored depth; reaches tanHalf × length in texels; skips when every block is behind the receiver", () => {
    const blocked = fn("vsmRayBlocked") as (rayDepth: number, stored: number) => boolean;
    expect(blocked(0.5, 0.4)).toBe(true);
    expect(blocked(0.4, 0.4)).toBe(false);
    expect(blocked(0.3, 0.4)).toBe(false);
    const reach = fn("vsmRayReach") as (tanHalf: number, longest: number, texel: number) => number;
    expect(reach(0.02, 30, 0.05)).toBeCloseTo(12, 6);
    const clear = fn("vsmRaysClear") as (receiver: number, nearest: number) => boolean;
    expect(clear(0.3, 0.4)).toBe(true);
    expect(clear(0.5, 0.4)).toBe(false);
  });

  it("lights a pixel by the share of rays not blocked", () => {
    const lit = fn("vsmRaysLit") as (blocked: number, rays: number) => number;
    expect(lit(0, 4)).toBe(1);
    expect(lit(1, 4)).toBe(0.75);
    expect(lit(4, 4)).toBe(0);
    expect(lit(0, 0)).toBe(1);
  });

  it("shoots the rim's rays first and the rest only where they disagree (ADR 0821 gap 28)", () => {
    const probes = fn("vsmRayProbes") as (rays: number) => number;
    expect([1, 2, 4, 8].map((n) => probes(n))).toEqual([1, 2, 2, 3]);
    // The order runs from the spiral's last ray (the rim) inward, each ray once.
    const order = fn("vsmRayOrder") as (k: number, rays: number) => number;
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((k) => order(k, 8))).toEqual([7, 6, 5, 4, 3, 2, 1, 0]);
    const offset = fn("vsmRayOffset") as (ray: number, rays: number, noise: number, tanHalf: number) => number[];
    const radius = (k: number) => Math.hypot(...(offset(order(k, 8), 8, 0, 1) as [number, number]));
    expect(radius(0)).toBeGreaterThan(radius(1));
    expect(radius(2)).toBeGreaterThan(0.8);
    // Settled: the probes are shot and all agree. Not before the last probe, not in a penumbra, not without spare rays.
    const settled = fn("vsmRaysSettled") as (shot: number, blocked: number, rays: number) => boolean;
    expect(settled(3, 0, 8)).toBe(true);
    expect(settled(3, 3, 8)).toBe(true);
    expect(settled(2, 0, 8)).toBe(false);
    expect(settled(3, 1, 8)).toBe(false);
    expect(settled(5, 1, 8)).toBe(false);
    expect(settled(2, 2, 4)).toBe(true);
    expect(settled(2, 0, 2)).toBe(false);
    expect(settled(1, 0, 1)).toBe(false);
    // A settled pixel's visibility is that of the rays shot: 1 or 0.
    const lit = fn("vsmRaysLit") as (blocked: number, rays: number) => number;
    expect(lit(0, 3)).toBe(1);
    expect(lit(3, 3)).toBe(0);
  });
});

describe("debug view rules (ADR 0782, wave 3 T18)", () => {
  it("tells a composite page, a static page drawn this frame and one kept from earlier", () => {
    const state = fn("vsmCacheState") as (word: number, composite: boolean) => number;
    expect(state(ALLOCATED | VALID | 7, false)).toBe(VSM_CACHE.CACHED);
    expect(state(ALLOCATED | VALID | RENDERED | 7, false)).toBe(VSM_CACHE.DRAWN);
    expect(state(ALLOCATED | VALID | RENDERED | 7, true)).toBe(VSM_CACHE.COMPOSITE);
    expect(state(ALLOCATED | VALID, true)).toBe(VSM_CACHE.COMPOSITE);
  });

  it("packs the state and a hash of the physical page in a byte; neighbouring pages hash apart", () => {
    const code = fn("vsmDebugCode") as (state: number, page: number) => number;
    for (const page of [0, 1, 2, 63, 64, 500, 4095])
      for (const s of [1, 2, 3]) {
        const c = code(s, page);
        expect(c).toBeLessThan(256);
        expect(c & 3).toBe(s);
        expect(c >> 2).toBe((page * 37) % 64);
      }
    const hashes = new Set(Array.from({ length: 64 }, (_, p) => code(1, p) >> 2));
    expect(hashes.size).toBe(64);
  });
});

describe("local-light rules (ADR 0782 §5, wave 4 T23)", () => {
  const pack = fn("vsmLocalPack") as (word: number, nibble: number, v: number) => number;
  const unpack = fn("vsmLocalUnpack") as (word: number, nibble: number) => number;

  it("packs a slot's visibility into its 4 bits, rounded to fifteenths, and leaves the other slots", () => {
    let word = 0xffffffff;
    word = pack(word, 3, 0);
    expect(word >>> 0).toBe(0xffff0fff);
    expect(unpack(word, 3)).toBe(0);
    expect(unpack(word, 2)).toBe(1);
    word = pack(word, 3, 0.5);
    expect(unpack(word, 3)).toBeCloseTo(8 / 15, 6); // 7.5 rounds half to even
    word = pack(word, 7, 2); // clamped to lit
    expect(unpack(word, 7)).toBe(1);
    // Slot 11 is nibble 3 of the second word: the nibble wraps at 8.
    expect(pack(0xffffffff, 11, 0) >>> 0).toBe(0xffff0fff);
    expect(unpack(0x00000fff, 0)).toBe(1);
  });

  it("sizes a local texel by the distance and the mip", () => {
    const texel = fn("vsmLocalTexel") as (t: number, w: number, mip: number) => number;
    expect(texel(0.001, 4, 0)).toBeCloseTo(0.004, 9);
    expect(texel(0.001, 4, 3)).toBeCloseTo(0.032, 9);
  });

  it("traces a cone the light's sphere subtends, clamped to the widest, none for a point source", () => {
    const tanHalf = fn("vsmLocalTanHalf") as (r: number, d: number, widest: number) => number;
    expect(tanHalf(0.1, 2, 0.5)).toBeCloseTo(0.05, 9);
    expect(tanHalf(1, 1, 0.5)).toBe(0.5);
    expect(tanHalf(0, 2, 0.5)).toBe(0);
    expect(tanHalf(0.1, 0, 0.5)).toBe(0);
  });

  it("marches a local ray to the light's near plane, never shorter than the first step", () => {
    const length = fn("vsmLocalRayLength") as (d: number, near: number, shortest: number) => number;
    expect(length(5, 0.05, 0.01)).toBeCloseTo(4.95, 9);
    expect(length(0.05, 0.05, 0.01)).toBe(0.01);
  });
});

describe("the forward lookup's local rules (ADR 0782 §5 \"Forward lookups\", after wave 4)", () => {
  it("shadows a point only from a light with maps this frame, within its range: a light without maps reads lit", () => {
    const reaches = fn("vsmLocalReaches") as (firstMap: number, d: number[], range: number) => boolean;
    expect(reaches(14, [3, 0, 4], 6)).toBe(true);
    expect(reaches(14, [3, 0, 4], 5)).toBe(true); // on the range's sphere
    expect(reaches(14, [3, 0, 4.01], 5)).toBe(false);
    expect(reaches(NONE, [0, 0, 0], 6)).toBe(false); // refused maps, or no row: lit, never black
    expect(reaches(0, [0, 1, 0], 6)).toBe(true); // map row 0 is a map
  });

  it("places an ndc point in its page of a mip, in texels from the page's top-left (rows run down)", () => {
    const at = fn("vsmLocalPageTexel") as (ndc: number[], mip: number, x: number, y: number) => number[];
    const page = fn("vsmNdcPage") as (ndc: number, pages: number) => number;
    // Mip 0: 128 pages a side. The map's centre is page (64, 64)'s bottom-left corner: texel (0, 128).
    expect(at([0, 0], 0, page(0, 128), page(0, 128))).toEqual([0, 128]);
    // A quarter page right and up from there.
    const q = 2 / 128 / 4;
    const t = at([q, q], 0, page(q, 128), page(q, 128));
    expect(t[0]).toBeCloseTo(32, 6);
    expect(t[1]).toBeCloseTo(96, 6);
    // The last mip is one page: ndc (−1, 1), the map's top-left, is the page's top-left; (1, −1) its bottom-right.
    expect(at([-1, 1], 7, page(-1, 1), page(1, 1))).toEqual([0, 0]);
    expect(at([1, -1], 7, page(1, 1), page(-1, 1))).toEqual([128, 128]);
  });

  it("weights a 2 × 2 compare bilinearly by the fraction past the first texel", () => {
    const bilinear = fn("vsmBilinear") as (lit: number[], f: number[]) => number;
    expect(bilinear([1, 1, 1, 1], [0.3, 0.7])).toBe(1);
    expect(bilinear([0, 0, 0, 0], [0.3, 0.7])).toBe(0);
    expect(bilinear([1, 0, 1, 0], [0.25, 0.5])).toBeCloseTo(0.75, 9);
    expect(bilinear([1, 1, 0, 0], [0.25, 0.5])).toBeCloseTo(0.5, 9);
    expect(bilinear([0, 0, 0, 1], [1, 1])).toBe(1);
  });
});

describe("cluster pair rules (ADR 0782 §4 \"The cluster path\", wave 5 T25)", () => {
  const slot = fn("vsmClusterPairSlot") as (x: number, y: number, rendered: number, stillFirst: number, stillCount: number, movingFirst: number, movingCount: number) => number;
  const pool = fn("vsmClusterPairPool") as (y: number, rendered: number) => number;
  const at = fn("vsmClusterPairAt") as (pool: number, reserved: number, capacity: number) => number;
  const drawn = fn("vsmClusterPairDrawn") as (reserved: number, capacity: number) => number;
  const groups = fn("vsmClusterPairGroups") as (still: number, moving: number) => number;
  const rows = fn("vsmClusterPairRows") as (rendered: number, composed: number, still: number, moving: number) => number;

  it("crosses a render-list page with the still clusters and a compose-list page with the moving ones", () => {
    // 3 render items, still clusters at slots 100…104, moving at 200…201.
    expect(slot(0, 0, 3, 100, 5, 200, 2)).toBe(100);
    expect(slot(4, 2, 3, 100, 5, 200, 2)).toBe(104);
    expect(slot(5, 2, 3, 100, 5, 200, 2)).toBe(-1);
    expect(slot(0, 3, 3, 100, 5, 200, 2)).toBe(200);
    expect(slot(1, 7, 3, 100, 5, 200, 2)).toBe(201);
    expect(slot(2, 3, 3, 100, 5, 200, 2)).toBe(-1);
    expect(pool(2, 3)).toBe(PAIR_POOL.STATIC);
    expect(pool(3, 3)).toBe(PAIR_POOL.COMPOSITE);
    expect(pool(0, 0)).toBe(PAIR_POOL.COMPOSITE);
  });

  it("puts each pool's pairs in its own half of the buffer, and drops what doesn't fit", () => {
    expect(at(PAIR_POOL.STATIC, 0, 8)).toBe(0);
    expect(at(PAIR_POOL.STATIC, 3, 8)).toBe(3);
    expect(at(PAIR_POOL.STATIC, 4, 8)).toBe(-1);
    expect(at(PAIR_POOL.COMPOSITE, 0, 8)).toBe(4);
    expect(at(PAIR_POOL.COMPOSITE, 3, 8)).toBe(7);
    expect(at(PAIR_POOL.COMPOSITE, 4, 8)).toBe(-1);
    // The draws never read past a half.
    expect(drawn(2, 8)).toBe(2);
    expect(drawn(9, 8)).toBe(4);
  });

  it("sizes the pair dispatch: visible clusters across, the pages that can take them down, none when nothing pairs", () => {
    expect(groups(0, 0)).toBe(0);
    expect(groups(1, 0)).toBe(1);
    expect(groups(64, 65)).toBe(2);
    expect(groups(10_000_000, 0)).toBe(65535);
    // Still clusters need the render rows; movers the compose rows, which follow them.
    expect(rows(5, 7, 10, 0)).toBe(5);
    expect(rows(5, 7, 0, 10)).toBe(12);
    expect(rows(5, 0, 0, 10)).toBe(0);
    expect(rows(5, 0, 3, 10)).toBe(5);
    expect(rows(0, 0, 3, 3)).toBe(0);
    expect(rows(70_000, 70_000, 1, 1)).toBe(65535);
  });
});
