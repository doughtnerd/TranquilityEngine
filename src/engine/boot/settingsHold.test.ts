// ADR 0821 (gap 17): a World's step waits while its surface gets ready for changed graphics settings. Driven as the
// Engine drives it: once before each frame of each World, with the settings' version.
import { describe, expect, it } from "vitest";
import { LOAD_DEADLINE_MS } from "../core/phaseRun";
import { SettingsHold, type SettlingSurface } from "./settingsHold";

interface W {
  name: string;
}

/** A surface that has work whenever `pending` is set, done when the test says. */
function surfaceWithWork() {
  const s = {
    asks: [] as { world: string; deadlineAt: number }[],
    pending: false,
    finish: (): void => {},
    surface: {
      settingsReadiness(world: W, deadlineAt: number) {
        s.asks.push({ world: world.name, deadlineAt });
        if (!s.pending) return null;
        s.pending = false;
        return new Promise<void>((resolve) => (s.finish = resolve));
      },
    } satisfies SettlingSurface<W>,
  };
  return s;
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

describe("the settings hold (ADR 0821, gap 17)", () => {
  it("asks a World's surface once per settings version, with a load's deadline", () => {
    const hold = new SettingsHold<W>();
    const world = { name: "Main" };
    const s = surfaceWithWork();
    expect(hold.holds(world, s.surface, 1, 1000)).toBe(false);
    expect(hold.holds(world, s.surface, 1, 2000)).toBe(false);
    expect(hold.holds(world, s.surface, 2, 3000)).toBe(false);
    expect(s.asks).toEqual([
      { world: "Main", deadlineAt: 1000 + LOAD_DEADLINE_MS },
      { world: "Main", deadlineAt: 3000 + LOAD_DEADLINE_MS },
    ]);
    expect(hold.active).toBe(false);
  });

  it("holds the World from the ask until the surface is ready, without asking meanwhile", async () => {
    const hold = new SettingsHold<W>();
    const world = { name: "Main" };
    const s = surfaceWithWork();
    hold.holds(world, s.surface, 1, 0);
    s.pending = true;
    expect(hold.holds(world, s.surface, 2, 0)).toBe(true);
    expect(hold.holds(world, s.surface, 2, 16)).toBe(true);
    expect(hold.holds(world, s.surface, 3, 32)).toBe(true); // another change while it waits: asked once this one is over
    expect(hold.active).toBe(true);
    expect(s.asks).toHaveLength(2);
    s.finish();
    await flush();
    expect(hold.active).toBe(false);
    expect(hold.holds(world, s.surface, 3, 48)).toBe(false);
    expect(s.asks).toHaveLength(3);
  });

  it("holds each World by its own surface", async () => {
    const hold = new SettingsHold<W>();
    const a = { name: "A" };
    const b = { name: "B" };
    const sa = surfaceWithWork();
    const sb = surfaceWithWork();
    sa.pending = true;
    expect(hold.holds(a, sa.surface, 1, 0)).toBe(true);
    expect(hold.holds(b, sb.surface, 1, 0)).toBe(false);
    sa.finish();
    await flush();
    expect(hold.holds(a, sa.surface, 1, 16)).toBe(false);
  });

  it("never holds a World without a surface, or one whose surface has no such readiness", () => {
    const hold = new SettingsHold<W>();
    expect(hold.holds({ name: "Server" }, null, 1, 0)).toBe(false);
    expect(hold.holds({ name: "Plain" }, {}, 1, 0)).toBe(false);
  });

  it("lets the World go when the surface's readiness fails", async () => {
    const hold = new SettingsHold<W>();
    const world = { name: "Main" };
    expect(hold.holds(world, { settingsReadiness: () => Promise.reject(new Error("lost")) }, 1, 0)).toBe(true);
    await flush();
    expect(hold.active).toBe(false);
  });
});
