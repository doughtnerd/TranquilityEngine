/**
 * The page pool's layout (ADR 0782 §3, wave-1 task T3): how big each buffer the kernels share is, where each list's
 * items lie, and what the buffers hold before the first frame (every page free, every entry without a page). Pure: it
 * sizes and fills arrays; `shadows.ts` makes the buffers and uploads these once. Internal: not public API.
 *
 * - `pages` holds the free stack (`LISTS.FREE`, `staticPages` deep, page 0 on top first) then the reclaim list.
 * - `items` holds, in order, `NEED`, `DRAW`, `MOVERS` (each up to `staticPages`: no view can allocate or draw more
 *   than the pool), `RENDER` (`pagesPerFrame`) and `COMPOSE` (`compositePages`).
 * - `flatPairs` and `pairs` hold `pairs` pairs each (the tier's capacity).
 * - The request mask has a bit an entry; the page table an entry a sun level's slot and a local map's page.
 */
import type { VirtualShadowTier } from "../lights/virtualShadowRules";
import type { VsmCapacities } from "./index";
import { AGE_BUCKETS, BIN, BUCKET, CASTER, COUNTERS, DIRTY, DRAW_ARGS, ITEM, LIGHT, LIST, LISTS, MAP, MAX_POOL_PAGES, MAX_SLOTS, NO_PAGE, NONE, PAGE_ENTRY, PAIR, PARAMS, PHYSICAL, QUAD_ARGS, QUADS, RANKS } from "./layout";
import { LOCAL_ENTRIES, POINT_FACES, SUN_ENTRIES } from "./pageMath";

/** Buckets: `RANKS` render ranks, then `AGE_BUCKETS` ages. */
export const BUCKETS = RANKS + AGE_BUCKETS;

/** One list's place: its first item in its buffer and its capacity. */
export interface VsmListPlace {
  readonly first: number;
  readonly capacity: number;
}

/** Every buffer's size and every list's place, for a tier and capacities. */
export interface VsmPoolLayout {
  readonly staticPages: number;
  readonly compositePages: number;
  readonly pagesPerFrame: number;
  /** Sun levels (map rows 0 … `sunLevels − 1`, tables from entry 0). */
  readonly sunLevels: number;
  /** Map rows: the sun's levels, then 6 a local light at most. */
  readonly maps: number;
  /** Page-table entries: the sun's levels, then a local map's `LOCAL_ENTRIES` for each local map row. */
  readonly entries: number;
  /** The first local map's entry. */
  readonly localEntries: number;
  /** Uniform slots: the frame's, then one a view. */
  readonly paramSlots: number;
  /** Lists by `LISTS` id. */
  readonly lists: readonly VsmListPlace[];
  /** Items (`ITEM`) in the items buffer, pages (u32) in the pages buffer. */
  readonly items: number;
  readonly pages: number;
  /** Bytes of each buffer. */
  readonly bytes: {
    readonly pageTable: number;
    readonly maps: number;
    readonly lights: number;
    readonly requests: number;
    readonly physical: number;
    readonly lists: number;
    readonly items: number;
    readonly pages: number;
    readonly buckets: number;
    readonly casters: number;
    readonly dirty: number;
    readonly bins: number;
    readonly flatPairs: number;
    readonly pairs: number;
    readonly drawArgs: number;
    readonly quadArgs: number;
    readonly counters: number;
    readonly tileMasks: number;
    readonly mapWork: number;
    readonly moverIds: number;
    readonly params: number;
  };
}

/** The layout for `tier` and `capacities` (throws when a size passes a format's limit). */
export function poolLayout(tier: VirtualShadowTier, capacities: VsmCapacities): VsmPoolLayout {
  const { staticPages, compositePages, pagesPerFrame } = tier;
  if (staticPages > MAX_POOL_PAGES || compositePages > MAX_POOL_PAGES) throw new Error(`vsm: a pool of more than ${MAX_POOL_PAGES} pages`);
  const sunLevels = tier.lastLevel - tier.firstLevel + 1;
  const localMaps = capacities.localLights * POINT_FACES;
  const maps = sunLevels + localMaps;
  const localEntries = sunLevels * SUN_ENTRIES;
  const entries = localEntries + localMaps * LOCAL_ENTRIES;
  const lists: VsmListPlace[] = [];
  let item = 0;
  const place = (capacity: number, first = item): VsmListPlace => {
    item = first + capacity;
    return { first, capacity };
  };
  lists[LISTS.NEED] = place(staticPages);
  lists[LISTS.DRAW] = place(staticPages);
  lists[LISTS.MOVERS] = place(staticPages);
  lists[LISTS.RENDER] = place(pagesPerFrame);
  lists[LISTS.COMPOSE] = place(compositePages);
  const items = item;
  lists[LISTS.PAIRS] = { first: 0, capacity: tier.pairs };
  lists[LISTS.FREE] = { first: 0, capacity: staticPages };
  lists[LISTS.RECLAIM] = { first: staticPages, capacity: staticPages };
  lists[LISTS.CULL] = { first: 0, capacity: 0 };
  lists[LISTS.CULL_MOVERS] = { first: 0, capacity: 0 };
  const words = (n: number, w: number) => Math.max(16, n * w * 4);
  const paramSlots = 1 + capacities.views;
  return {
    staticPages,
    compositePages,
    pagesPerFrame,
    sunLevels,
    maps,
    entries,
    localEntries,
    paramSlots,
    lists,
    items,
    pages: 2 * staticPages,
    bytes: {
      pageTable: words(entries, PAGE_ENTRY.WORDS),
      maps: words(maps, MAP.WORDS),
      // Each view's slots, then the frame's lights with maps for forward lookups (`VirtualShadows.firstForwardLight`).
      lights: words(capacities.views * MAX_SLOTS + capacities.localLights, LIGHT.WORDS),
      requests: words(Math.ceil(entries / 32), 1),
      physical: words(staticPages, PHYSICAL.WORDS),
      lists: words(LISTS.COUNT, LIST.WORDS),
      items: words(items, ITEM.WORDS),
      pages: words(2 * staticPages, 1),
      buckets: words(BUCKETS, BUCKET.WORDS),
      casters: words(capacities.casters, CASTER.WORDS),
      moverIds: words(capacities.casters, 1),
      dirty: words(capacities.dirty, DIRTY.WORDS),
      bins: words(capacities.bins, BIN.WORDS),
      flatPairs: words(tier.pairs, PAIR.WORDS),
      pairs: words(tier.pairs, PAIR.WORDS),
      drawArgs: words(capacities.bins, DRAW_ARGS.WORDS),
      quadArgs: words(QUADS.COUNT, QUAD_ARGS.WORDS),
      counters: words(1, COUNTERS.WORDS),
      tileMasks: words(capacities.tiles, 1),
      mapWork: words(maps, 1),
      params: paramSlots * PARAMS.SLOT_BYTES,
    },
  };
}

/** The lists buffer before the first frame: every list empty but `FREE`, which holds every page. */
export function initialLists(layout: VsmPoolLayout): Uint32Array {
  const out = new Uint32Array(LISTS.COUNT * LIST.WORDS);
  for (let l = 0; l < LISTS.COUNT; l++) {
    const at = l * LIST.WORDS;
    out[at + LIST.FIRST] = layout.lists[l]!.first;
    out[at + LIST.CAPACITY] = layout.lists[l]!.capacity;
    out[at + LIST.DISPATCH_Y] = 1;
    out[at + LIST.DISPATCH_Z] = 1;
  }
  out[LISTS.FREE * LIST.WORDS + LIST.COUNT] = layout.staticPages;
  return out;
}

/** The pages buffer before the first frame: the free stack, page 0 on top (taken first). */
export function initialPages(layout: VsmPoolLayout): Uint32Array {
  const out = new Uint32Array(layout.pages);
  for (let i = 0; i < layout.staticPages; i++) out[i] = layout.staticPages - 1 - i;
  return out;
}

/** The static pages before the first frame: no owner. */
export function initialPhysical(layout: VsmPoolLayout): Uint32Array {
  const out = new Uint32Array(layout.staticPages * PHYSICAL.WORDS);
  for (let p = 0; p < layout.staticPages; p++) out[p * PHYSICAL.WORDS + PHYSICAL.OWNER] = NONE;
  return out;
}

/** The page table before the first frame: no entry has a page. */
export function initialPageTable(layout: VsmPoolLayout): Uint32Array {
  return new Uint32Array(layout.entries * PAGE_ENTRY.WORDS).fill(NO_PAGE);
}
