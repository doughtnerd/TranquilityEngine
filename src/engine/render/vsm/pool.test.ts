// ADR 0782 §3: the pool's layout through `poolLayout` and the buffers' first contents: lists placed apart in their
// buffers, every page free with page 0 taken first, no entry with a page, and the buffer sizes each tier asks for.
import { describe, expect, it } from "vitest";
import { VIRTUAL_SHADOW_TIERS } from "../lights/virtualShadowRules";
import { LIST, LISTS, NO_PAGE, NONE, PAGE_ENTRY, PHYSICAL } from "./layout";
import { LOCAL_ENTRIES, SUN_ENTRIES } from "./pageMath";
import { initialLists, initialPageTable, initialPages, initialPhysical, poolLayout } from "./pool";

const CAPACITIES = { localLights: 16, casters: 4096, dirty: 1024, bins: 1024, views: 4, tiles: (2560 / 8) * (1440 / 8) };

describe("the VSM pool layout (ADR 0782 §3)", () => {
  it("places the item lists one after another, the free stack then the reclaim list in the pages buffer", () => {
    const layout = poolLayout(VIRTUAL_SHADOW_TIERS.high, CAPACITIES);
    const items = [LISTS.NEED, LISTS.DRAW, LISTS.MOVERS, LISTS.RENDER, LISTS.COMPOSE].map((l) => layout.lists[l]!);
    for (let i = 1; i < items.length; i++) expect(items[i]!.first).toBe(items[i - 1]!.first + items[i - 1]!.capacity);
    expect(layout.items).toBe(items.at(-1)!.first + items.at(-1)!.capacity);
    expect(layout.lists[LISTS.RENDER]!.capacity).toBe(256);
    expect(layout.lists[LISTS.COMPOSE]!.capacity).toBe(512);
    expect(layout.lists[LISTS.FREE]).toEqual({ first: 0, capacity: 1024 });
    expect(layout.lists[LISTS.RECLAIM]).toEqual({ first: 1024, capacity: 1024 });
    expect(layout.lists[LISTS.PAIRS]!.capacity).toBe(262144);
  });

  it("starts with every page free (page 0 on top), no owner, no entry with a page", () => {
    const layout = poolLayout({ ...VIRTUAL_SHADOW_TIERS.medium, staticPages: 3 }, { ...CAPACITIES, localLights: 1 });
    const lists = initialLists(layout);
    expect(lists[LISTS.FREE * LIST.WORDS + LIST.COUNT]).toBe(3);
    expect(lists[LISTS.NEED * LIST.WORDS + LIST.COUNT]).toBe(0);
    expect(lists[LISTS.DRAW * LIST.WORDS + LIST.FIRST]).toBe(3);
    expect(Array.from(initialPages(layout).subarray(0, 3))).toEqual([2, 1, 0]);
    const physical = initialPhysical(layout);
    for (let p = 0; p < 3; p++) expect(physical[p * PHYSICAL.WORDS + PHYSICAL.OWNER]).toBe(NONE);
    const table = initialPageTable(layout);
    expect(table.length).toBe(layout.entries * PAGE_ENTRY.WORDS);
    expect(table.every((w) => w === NO_PAGE)).toBe(true);
  });

  it("sizes the page table, the request mask and the pair buffers for each tier", () => {
    for (const name of ["medium", "high", "ultra"] as const) {
      const tier = VIRTUAL_SHADOW_TIERS[name];
      const layout = poolLayout(tier, CAPACITIES);
      expect(layout.sunLevels).toBe(14);
      expect(layout.maps).toBe(14 + 16 * 6);
      expect(layout.entries).toBe(14 * SUN_ENTRIES + 96 * LOCAL_ENTRIES);
      expect(layout.bytes.pageTable).toBe(layout.entries * 8);
      expect(layout.bytes.requests).toBe(Math.ceil(layout.entries / 32) * 4);
      expect(layout.bytes.pairs).toBe(tier.pairs * 16);
      expect(layout.bytes.physical).toBe(tier.staticPages * 8);
    }
    // 2.33 M entries: 18.6 MB of page table and 291 kB of request bits with 16 local lights.
    expect(poolLayout(VIRTUAL_SHADOW_TIERS.high, CAPACITIES).bytes.pageTable).toBe(18_611_968);
  });

  it("refuses a pool past what a page number holds", () => {
    expect(() => poolLayout({ ...VIRTUAL_SHADOW_TIERS.high, staticPages: 70000 }, CAPACITIES)).toThrow(/pages/);
  });
});
