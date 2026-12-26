// Task W2: the worker build's page-side module (`myco_render_page.wasm`) loaded as a build of the core's memory
// (`CoreMemory.load("page")`): it checks the layout's version, it holds every table of the family with the views the
// host makes over the core's, the row tables' logs, and it lacks the calls a page with no device and no planner has
// no use for, which a caller asking for them finds absent. Its texture handles are the core's form (task W11).
import { describe, expect, it } from "vitest";
import { DRAWABLE, LIGHT, STATUS_OK, TABLES, VIEW } from "../abi";
import { CoreMemory } from "../CoreMemory";

describe("the page-side module as a build of the core's memory", () => {
  it("is a module of this layout with the core's tables, logs and handles, and no device", async () => {
    const memory = await CoreMemory.load("page");
    expect(await CoreMemory.load("page")).toBe(memory);
    expect(memory).not.toBe(await CoreMemory.load("null"));
    expect(memory.call.core_init(0, 0)).toBe(STATUS_OK);
    try {
      expect(memory.call.scene_reserve(DRAWABLE.id, 10)).toBe(STATUS_OK);
      expect(memory.call.scene_reserve(LIGHT.id, 3)).toBe(STATUS_OK);
      expect(memory.call.scene_reserve(VIEW.id, 2)).toBe(STATUS_OK);
      expect(memory.capacity(DRAWABLE.id)).toBe(10);
      expect(memory.views(DRAWABLE).world.length).toBe(10 * 16);
      expect(memory.views(LIGHT).color.length).toBe(3 * 4);
      expect(memory.log(DRAWABLE.id).length).toBeGreaterThan(0);
      // a handle of the core's form from the page's own supply: row 1, generation 0
      expect(memory.call.table_try_alloc(DRAWABLE.id) >>> 0).toBe(1);
      // every table of the family answers, as the core's
      for (const table of TABLES) expect(memory.call.table_capacity(table.id) >>> 0).toBeGreaterThanOrEqual(0);
      // no device, no plan: absent, not stubs
      expect(memory.call.execute_frame).toBeUndefined();
      expect(memory.call.plan).toBeUndefined();
      expect(memory.call.device_attach_null).toBeUndefined();
      // texture handles of the core's form, with no texture behind them (W11): the worker's core makes the textures
      expect(memory.call.texture_alloc(4, 4, 1, 1, 0) >>> 0).toBe((1 << 16) | 1);
      // the rings are none
      expect(memory.call.results_ptr()).toBe(0);
      expect(memory.call.errors_ptr()).toBe(0);
    } finally {
      memory.call.core_dispose();
    }
  });
});
