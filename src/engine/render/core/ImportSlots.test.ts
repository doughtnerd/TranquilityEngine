// The host's import slots (ADR 0831; `api-and-models.md` section 4.5, layout revision 6, task B20). First the table
// alone, over the two calls it makes of the core; then the acceptance, through `CoreHost` on the committed module: a
// run that streams 10,000 alpha textures in and out keeps the slot count flat, every slot it releases is inside the
// capacity the core was given, and no steady frame allocates.
//
// The page has no GPU device in a test, so the core refuses every import (`NoDevice`): the acceptance stands in for the
// device's answer to `seam_texture_import` alone (a spy on the call, Ok for every texture) and leaves every other call
// to the module, the release included.
import { afterEach, describe, expect, it } from "vitest";
import { allocationsIn } from "../../tests/allocationProfile";
import { CAPACITIES, STATUS_BAD_ARGUMENT, STATUS_NO_DEVICE, STATUS_OK } from "./abi";
import { CoreHost } from "./CoreHost";
import type { CoreCalls, CoreMemory } from "./CoreMemory";
import type { CoreFeed } from "./feeds";
import { IMPORT_SLOTS_DEFAULT, IMPORT_SLOTS_MIN, ImportSlots } from "./ImportSlots";

/** A core that answers the two calls the table makes, and keeps what it was asked. */
function fakeCore(answer: (slot: number, texture: unknown) => number = () => STATUS_OK) {
  const calls: string[] = [];
  const holds = new Map<number, unknown>();
  const call = {
    seam_texture_import: (slot: number, texture: unknown, desc: number): number => {
      calls.push(`import ${slot} ${desc}`);
      const status = answer(slot, texture);
      if (status === STATUS_OK) holds.set(slot, texture);
      else holds.delete(slot);
      return status;
    },
    seam_texture_release: (slot: number): number => {
      calls.push(`release ${slot}`);
      holds.delete(slot);
      return STATUS_OK;
    },
  };
  return { memory: { call } as unknown as CoreMemory, calls, holds };
}

describe("the import slots table", () => {
  it("gives a texture one slot from 1, the same slot each time, and imports it once", () => {
    const core = fakeCore();
    const slots = new ImportSlots(core.memory);
    const a = {}, b = {};
    expect(slots.highWater).toBe(0); // nothing handed out: the core keeps its default
    expect(slots.acquire(a)).toBe(1);
    expect(slots.acquire(b, 7)).toBe(2);
    expect(slots.acquire(a)).toBe(1);
    expect(core.calls).toEqual(["import 1 0", "import 2 7"]);
    expect([slots.texture(1), slots.texture(2), slots.texture(0), slots.texture(3)]).toEqual([a, b, null, null]);
    expect(slots.acquire(null)).toBe(0);
    expect(slots.acquire(undefined)).toBe(0);
    slots.beforeFrame();
    expect(slots.highWater).toBe(IMPORT_SLOTS_MIN);
  });

  it("releases a slot no row named for a whole frame before the next frame, and hands it out again", () => {
    const core = fakeCore();
    const slots = new ImportSlots(core.memory);
    const a = {}, b = {}, c = {};
    slots.acquire(a); // frame 1: both named
    slots.acquire(b);
    slots.beforeFrame();
    slots.use(1); // frame 2: only a's slot named
    slots.beforeFrame();
    expect(core.calls.slice(2)).toEqual(["release 2"]);
    expect(slots.texture(2)).toBeNull();
    // b's slot is free again: c takes it, and b, asked for again, is imported into another
    expect(slots.acquire(c)).toBe(2);
    expect(slots.acquire(b)).toBe(3);
    slots.use(1);
    // a slot named in a frame is kept past the next `beforeFrame`, even when named only by its acquire
    slots.beforeFrame();
    expect(core.calls.filter((c) => c.startsWith("release"))).toEqual(["release 2"]);
    // nothing named for a frame: all three go, in slot order
    slots.beforeFrame();
    expect(core.calls.filter((c) => c.startsWith("release"))).toEqual(["release 2", "release 1", "release 2", "release 3"]);
    expect(core.holds.size).toBe(0);
  });

  it("releases a slot at once when asked, and answers for a free slot too", () => {
    const core = fakeCore();
    const slots = new ImportSlots(core.memory);
    const a = {};
    const slot = slots.acquire(a);
    expect(slots.release(slot)).toBe(STATUS_OK);
    expect(slots.texture(slot)).toBeNull();
    expect(slots.release(slot)).toBe(STATUS_OK); // free: the core says Ok
    expect(slots.release(40)).toBe(STATUS_OK); // never handed out
    expect(core.calls).toEqual(["import 1 0", "release 1", "release 1", "release 40"]);
    // the texture is imported again on its next use
    expect(slots.acquire(a)).toBe(slot);
    expect(core.calls.at(-1)).toBe("import 1 0");
    // a released slot is not released again by `beforeFrame`
    slots.release(slot);
    const calls = core.calls.length;
    slots.beforeFrame();
    slots.beforeFrame();
    expect(core.calls.length).toBe(calls);
  });

  it("gives 0 for a texture the core refused, and keeps the slot for the next texture", () => {
    let refuse = true;
    const core = fakeCore(() => (refuse ? STATUS_NO_DEVICE : STATUS_OK));
    const slots = new ImportSlots(core.memory);
    const a = {}, b = {};
    expect(slots.acquire(a)).toBe(0);
    expect(slots.texture(1)).toBeNull();
    refuse = false;
    expect(slots.acquire(b)).toBe(1);
    expect(slots.acquire(a)).toBe(2); // tried again on its next use
    expect(core.calls).toEqual(["import 1 0", "import 1 0", "import 2 0"]);
  });

  it("frees every slot without a call when the core was given another device, and keeps its reservation", () => {
    const core = fakeCore();
    const slots = new ImportSlots(core.memory);
    const textures = Array.from({ length: 70 }, () => ({}));
    for (const t of textures) slots.acquire(t);
    slots.beforeFrame();
    expect(slots.highWater).toBe(128);
    const calls = core.calls.length;
    slots.forget();
    expect(core.calls.length).toBe(calls);
    expect(slots.texture(1)).toBeNull();
    // each texture is imported again on its next use, into the slots there were
    expect(slots.acquire(textures[5])).toBe(1);
    expect(core.calls.at(-1)).toBe("import 1 0");
    slots.beforeFrame();
    expect(slots.highWater).toBe(128);
  });

  it("hands out no slot past the capacity the core was given, and grows it at the next frame", () => {
    const core = fakeCore();
    const slots = new ImportSlots(core.memory);
    const textures = Array.from({ length: 200 }, () => ({}));
    // Before the first reservation the core holds its default: a first frame may fill it.
    for (let i = 0; i < 70; i++) expect(slots.acquire(textures[i])).toBe(i + 1);
    slots.beforeFrame();
    expect(slots.highWater).toBe(128); // covers slots 1 to 70
    // This frame: the core was told 128, so slot 127 is the last it takes.
    for (let i = 0; i < 70; i++) slots.use(i + 1);
    for (let i = 70; i < 127; i++) expect(slots.acquire(textures[i])).toBe(i + 1);
    expect(slots.acquire(textures[127])).toBe(0);
    expect(core.calls.filter((c) => c === "import 128 0")).toEqual([]);
    slots.beforeFrame();
    expect(slots.highWater).toBe(256);
    expect(slots.acquire(textures[127])).toBe(128);
    // The default bounds the first frame too.
    const fresh = new ImportSlots(fakeCore().memory);
    const many = Array.from({ length: IMPORT_SLOTS_DEFAULT }, () => ({}));
    for (let i = 0; i < IMPORT_SLOTS_DEFAULT - 1; i++) expect(fresh.acquire(many[i])).toBe(i + 1);
    expect(fresh.acquire(many[IMPORT_SLOTS_DEFAULT - 1])).toBe(0); // slot 4,096 is past the default
    fresh.beforeFrame();
    expect(fresh.highWater).toBe(2 * IMPORT_SLOTS_DEFAULT); // grown to cover the slot that was wanted
    expect(fresh.acquire(many[IMPORT_SLOTS_DEFAULT - 1])).toBe(IMPORT_SLOTS_DEFAULT);
  });

  it("allocates nothing in use, beforeFrame, or the acquire of a texture it holds", async () => {
    const slots = new ImportSlots(fakeCore().memory);
    const held = Array.from({ length: 300 }, () => ({}));
    for (const t of held) slots.acquire(t);
    const frame = () => {
      for (let i = 0; i < held.length; i += 2) slots.acquire(held[i]);
      for (let s = 2; s <= held.length; s += 2) slots.use(s);
      slots.beforeFrame();
    };
    for (let f = 0; f < 50; f++) frame();
    expect(await allocationsIn(/render\/core\/ImportSlots\.ts/, () => { for (let f = 0; f < 2000; f++) frame(); }, { tries: 20 })).toEqual([]);
  });
});

describe("the import slots on the core (task B20's acceptance)", () => {
  let host: CoreHost | null = null;
  let restore = () => {};
  afterEach(() => {
    restore();
    restore = () => {};
    host?.dispose();
    host = null;
  });

  /**
   * The run: `textures` streamed through a window of `live` textures, `step` new ones a frame (the oldest `step` let
   * go), each named by a row every frame it is in the window. Returns what the core was told and answered.
   */
  async function streaming(total: number, live: number, step: number) {
    const textures = Array.from({ length: total }, (_, i) => ({ texture: i }));
    let first = 0;
    let slotMost = 0;
    const named = new Uint32Array(live);
    const feed: CoreFeed = {
      part: null,
      prepare() {},
      write(h) {
        for (let i = 0; i < live; i++) {
          const at = first + i;
          if (at >= total) break;
          const slot = h.textureSlot(textures[at]);
          named[i] = slot;
          if (slot > slotMost) slotMost = slot;
        }
      },
      apply() {},
      detach() {},
    };
    host = await CoreHost.create([feed]);
    const memory = host.memory, call = memory.call as { -readonly [K in keyof CoreCalls]: CoreCalls[K] };
    // Plain wrappers, not spies: a spy keeps every call's arguments, an allocation a frame of its own.
    const original = { seam_texture_import: call.seam_texture_import, seam_texture_release: call.seam_texture_release, frame_begin: call.frame_begin };
    restore = () => Object.assign(call, original);
    // The device's answer to an import (none in a test): Ok, and the slot is the core's to check.
    const counts = { imports: 0, told: 0 };
    call.seam_texture_import = () => (counts.imports++, STATUS_OK);
    // The core's own release, its answers kept: inside the capacity the core was given it says `NoDevice`.
    const statuses = new Uint32Array(8);
    call.seam_texture_release = (slot: number) => {
      const status = original.seam_texture_release(slot) >>> 0;
      statuses[status < 8 ? status : 7]!++;
      return status;
    };
    // What `frame_begin` is told: `Capacities.import_slots`.
    call.frame_begin = (at: number, settings: number) => {
      counts.told = memory.data.getUint32(at + CAPACITIES.fields.importSlots.offset, true);
      return original.frame_begin(at, settings);
    };
    const clock = { frame: 0, dt: 1 / 60, time: 0, origin: [0, 0, 0] };
    const frame = () => {
      clock.frame++;
      host!.frame(clock);
      if (first + live < total) first += step;
    };
    return {
      frame,
      get first() {
        return first;
      },
      get slotMost() {
        return slotMost;
      },
      get told() {
        return counts.told;
      },
      get imports() {
        return counts.imports;
      },
      statuses,
      named,
    };
  }

  it("streams 10,000 alpha textures in and out with the slot count flat, every release inside the capacity", async () => {
    const live = 40, step = 2, total = 10_000;
    const run = await streaming(total, live, step);
    const told: number[] = [];
    let frames = 0;
    // until the window holds the last textures, and one frame more, which names them
    while (run.first + live < total) {
      run.frame();
      told.push(run.told);
      frames++;
    }
    run.frame();
    told.push(run.told);
    // every texture was imported once, and the window's textures had slots
    expect(run.imports).toBe(total);
    expect(run.named.every((slot) => slot > 0)).toBe(true);
    // Flat: the slots handed out stay under the window plus the textures let go a frame ago, and the capacity
    // told to the core is the same from the second frame on.
    expect(run.slotMost).toBeLessThanOrEqual(live + 2 * step + 1);
    expect(told[0]).toBe(0); // the first frame: nothing handed out before it, the core's default
    expect(new Set(told.slice(1))).toEqual(new Set([IMPORT_SLOTS_MIN]));
    // Each texture let go before the last frame was released once, at the first frame no row named it; the core said
    // each slot was inside its capacity (and that it has no device here). The run releases nothing else.
    expect(run.statuses[STATUS_BAD_ARGUMENT]).toBe(0);
    expect(run.statuses[STATUS_NO_DEVICE]).toBe(run.first - step);
    expect(run.statuses.reduce((a, b) => a + b, 0)).toBe(run.first - step);
    expect(frames).toBeGreaterThan(4900);
  });

  it("allocates nothing in the table in a steady frame on the core", async () => {
    const run = await streaming(40, 40, 0); // a window that stands still: steady frames
    for (let f = 0; f < 60; f++) run.frame();
    // The table's own functions only: `CoreHost.beginFrame` allocates in a steady frame at this task's base already,
    // with the table's stub (a sampled heap number a frame), which is not this file's to change. `beforeFrame` is
    // measured alone, outside the host, in the table's own test above.
    expect(await allocationsIn(/render\/core\/ImportSlots\.ts/, () => { for (let f = 0; f < 400; f++) run.frame(); }, { tries: 20 })).toEqual([]);
  });

  it("allocates nothing in the table's per-frame work while 10,000 textures stream, the first imports aside", async () => {
    const run = await streaming(20_000, 40, 2);
    for (let f = 0; f < 200; f++) run.frame();
    const allocated = await allocationsIn(/render\/core\/ImportSlots\.ts/, () => { for (let f = 0; f < 400; f++) run.frame(); }, { tries: 20, ignore: /ImportSlots\.ts:acquire:/ });
    expect(allocated).toEqual([]);
  });
});
