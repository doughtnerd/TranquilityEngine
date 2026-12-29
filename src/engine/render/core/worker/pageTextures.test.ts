// Which textures the worker's core has, from its answers (Q34): `pageTextures.ts`, which answers `texture_answer` on the
// page half in the core's words. Its use by the writers, over a real World, is in `workerWorld.test.ts`.
import { describe, expect, it } from "vitest";
import { PageTextures } from "./pageTextures";

const WAITING = 0, MADE = 1, AGAIN = 2;

describe("PageTextures", () => {
  it("a texture waits from its level's sending until an answer that carried it names it no more", () => {
    const t = new PageTextures();
    expect([t.answer(5), t.waits()]).toEqual([MADE, false]);
    t.committed(5);
    t.sent(1);
    expect([t.answer(5), t.waits()]).toEqual([WAITING, true]);
    t.answered(1, null, [5], null);
    expect([t.answer(5), t.waits()]).toEqual([WAITING, true]);
    t.answered(2, null, null, null);
    expect([t.answer(5), t.waits()]).toEqual([MADE, false]);
  });

  it("a texture lost says so once, and a frame is wanted for it once, asked for or not", () => {
    const t = new PageTextures();
    t.committed(5);
    t.committed(6);
    t.sent(1);
    t.answered(1, null, null, [5, 6]);
    expect(t.waits()).toBe(true);
    t.sent(2);
    expect(t.answer(5)).toBe(AGAIN);
    t.answered(2, null, null, [5, 6]);
    expect(t.waits(), "6, which nobody asks for, had its frame").toBe(false);
    expect(t.answer(5), "heard, and its bytes are being read again").toBe(MADE);
    // handed over again
    t.committed(5);
    t.sent(3);
    expect(t.waits()).toBe(true);
    t.answered(2, null, null, [5, 6]); // (of a frame before)
    expect(t.answer(5)).toBe(WAITING);
    t.answered(3, null, null, [6]);
    expect([t.answer(5), t.waits()]).toEqual([MADE, false]);
  });

  it("knows nothing of a texture freed, nor after another device", () => {
    const t = new PageTextures();
    t.committed(5);
    t.committed(6);
    t.freed(5);
    expect([t.answer(5), t.answer(6)]).toEqual([MADE, WAITING]);
    t.clear();
    expect([t.answer(6), t.waits()]).toEqual([MADE, false]);
  });
});
