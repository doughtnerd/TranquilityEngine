// The Sample panel's timeline models (spec §4.1.5–4.1.11, ADR 0530), through their interfaces: what a drag or a key on
// a timeline item edits, the nudge step (the snap grid's own rule), the context menus' entries and what they commit,
// and the readout's words.
import { describe, expect, it } from "vitest";
import { defaultSampleEdits } from "../../../engine/audio/sample/format";
import type { SampleEdits, SampleLoop, SampleMarker } from "../../../engine/audio/sample/types";
import type { MenuEntry } from "../../../editor/widgets/ContextMenu";
import type { SampleEdit } from "./sampleEditing";
import { snapSeconds } from "./sampleView";
import { itemKey, loopDrag, markerDrag, nudgeSeconds, partAt, trimDrag } from "./timelineGestures";
import { loopMenu, markerMenu, reservedMenu, type TimelineMenuContext } from "./timelineMenus";
import { audioInfo, playScopeText } from "./timelineReadout";

const LEN = 2;
const next = (r: SampleEdit | null): SampleEdits => {
  if (!r || "refused" in r) throw new Error(`refused: ${r ? r.refused : "nothing"}`);
  return r.next;
};
const marker = (id: string, at: number, extra: Partial<SampleMarker> = {}): SampleMarker => ({ id, type: "note", name: id, at, file: null, ...extra });
const loop = (id: string, start: number, end: number): SampleLoop =>
  ({ id, start, end, direction: "forward", crossfadeMs: 20, count: 0, active: "held", exit: "finish", exitFadeMs: 40, reentry: "ignore", file: null });
const edits = (): SampleEdits => ({ ...defaultSampleEdits("sustain"), markers: [marker("m1", 0.5), marker("r1", 1, { end: 1.4 })], loops: [loop("l1", 0.6, 1.2)] });

describe("timeline drags", () => {
  it("move a marker by its body (a range keeps its length) or one end, never past the other", () => {
    expect(next(markerDrag(edits(), "m1", "body", 0.7, LEN)).markers.find((m) => m.id === "m1")!.at).toBeCloseTo(0.7);
    const range = (r: SampleEdit | null) => next(r).markers.find((m) => m.id === "r1")!;
    expect(range(markerDrag(edits(), "r1", "body", 1.2, LEN))).toMatchObject({ at: 1.2, end: expect.closeTo(1.6, 6) });
    expect(range(markerDrag(edits(), "r1", "start", 1.2, LEN))).toMatchObject({ at: 1.2, end: 1.4 });
    expect(range(markerDrag(edits(), "r1", "end", 1.6, LEN))).toMatchObject({ at: 1, end: 1.6 });
    // Past the other end it stops a hair short, which the range's minimum length refuses.
    expect(markerDrag(edits(), "r1", "end", 0.5, LEN)).toHaveProperty("refused");
    expect(markerDrag(edits(), "gone", "body", 1, LEN)).toBeNull();
  });

  it("slide a loop by its body or move one edge; the trim's body keeps its length", () => {
    expect(next(loopDrag(edits(), "l1", "body", 0.8, LEN)).loops[0]).toMatchObject({ start: 0.8, end: expect.closeTo(1.4, 6) });
    expect(next(loopDrag(edits(), "l1", "end", 1.5, LEN)).loops[0]).toMatchObject({ start: 0.6, end: 1.5 });
    const trimmed = next(trimDrag(edits(), "start", 0.2, LEN));
    expect(trimmed.trim).toEqual([0.2, LEN]);
    const [a, b] = next(trimDrag(next(trimDrag(trimmed, "end", 1.5, LEN)), "body", 0.4, LEN)).trim!;
    expect([a, b - a]).toEqual([0.4, expect.closeTo(1.3, 6)]);
  });

  it("grab an end within its edge width (at most a third of the item), else the body", () => {
    expect(partAt(3, 100, 8)).toBe("start");
    expect(partAt(95, 100, 8)).toBe("end");
    expect(partAt(50, 100, 8)).toBe("body");
    expect(partAt(5, 12, 8)).toBe("body");
  });
});

describe("keys on a focused item", () => {
  const key = (k: string, mods: { shiftKey?: boolean; altKey?: boolean } = {}) => ({ key: k, shiftKey: !!mods.shiftKey, altKey: !!mods.altKey });

  it("nudge by the snap grid's step: the same rule as snapping (10 ms without a grid)", () => {
    const ctx = { rate: 48000, bpm: 120, meter: "4/4" };
    for (const snap of [{ on: true, unit: "ms" as const, step: 25 }, { on: true, unit: "samples" as const, step: 480 }, { on: true, unit: "beats" as const, step: 1 }]) {
      expect(nudgeSeconds(snap, ctx)).toBeCloseTo(snapSeconds(snap, ctx)!);
    }
    expect(nudgeSeconds({ on: true, unit: "beats", step: 1 }, { rate: 48000 })).toBe(0.01);
  });

  it("arrows move a step (Shift ten), Alt the start alone, Alt+Shift a range's end alone", () => {
    const item = { at: 1, end: 2 };
    expect(itemKey(key("ArrowRight"), item, 0.1)).toEqual({ kind: "move", at: 1.1, end: 2.1 });
    expect(itemKey(key("ArrowLeft", { shiftKey: true }), item, 0.1)).toMatchObject({ kind: "move", at: expect.closeTo(0, 6), end: expect.closeTo(1, 6) });
    expect(itemKey(key("ArrowRight", { altKey: true }), item, 0.1)).toEqual({ kind: "move", at: 1.1, end: 2 });
    expect(itemKey(key("ArrowRight", { altKey: true, shiftKey: true }), item, 0.1)).toEqual({ kind: "move", at: 1, end: 2.1 });
    expect(itemKey(key("Enter"), item, 0.1)).toEqual({ kind: "playhead", at: 1 });
    expect(itemKey(key("Backspace"), item, 0.1)).toEqual({ kind: "remove" });
    expect(itemKey(key("F10", { shiftKey: true }), item, 0.1)).toEqual({ kind: "menu" });
    expect(itemKey(key("a"), item, 0.1)).toBeNull();
  });
});

describe("context menus", () => {
  function context(e: SampleEdits, readOnly = false) {
    const committed: SampleEdits[] = [];
    const selected: unknown[] = [];
    const ctx: TimelineMenuContext = {
      edits: e, length: LEN, readOnly, savedColours: ["#123456"], now: () => e,
      commit: (r) => void committed.push(next(r)), select: (s) => void selected.push(s), editText: () => {}, focusRangeNote: () => {},
      timeText: (t) => `${t}s`, play: () => {}, zoomToSelection: () => {}, addLoopHere: () => {}, saveSnippet: () => {}, closeGap: () => {},
    };
    return { ctx, committed, selected };
  }
  const entry = (entries: MenuEntry[], id: string) => entries.find((x) => "id" in x && x.id === id) as Extract<MenuEntry, { id: string }>;

  it("a marker's: type checked, Colour with the saved colours, Delete commits and selects the sample", () => {
    const { ctx, committed, selected } = context(edits());
    const m = markerMenu(ctx, edits().markers[0]!, { x: 0, y: 0 });
    expect(m.label).toBe("m1 menu");
    expect(entry(m.entries, "type-note").checked).toBe(true);
    expect(entry(m.entries, "colour").submenu!.map((x) => ("label" in x ? x.label : "—"))).toContain("#123456");
    entry(m.entries, "delete").run();
    expect(committed[0]!.markers.map((x) => x.id)).toEqual(["r1"]);
    expect(selected).toEqual([{ kind: "sample" }]);
  });

  it("a loop's: Repeats checked by its count, On exit only for a loop not always active; read-only disables edits", () => {
    const { ctx } = context(edits(), true);
    const m = loopMenu(ctx, edits().loops[0]!, { x: 0, y: 0 });
    expect(entry(m.entries, "rep0").checked).toBe(true);
    expect(entry(m.entries, "exit-jump")).toBeDefined();
    expect(entry(m.entries, "remove").disabled).toBe(true);
    const always = loopMenu(ctx, { ...edits().loops[0]!, active: "always" }, { x: 0, y: 0 });
    expect(entry(always.entries, "exit-jump")).toBeUndefined();
  });

  it("the trim's: Reset only once trimmed", () => {
    const { ctx } = context(edits());
    expect(entry(reservedMenu(ctx, { kind: "trim" }).entries, "reset").disabled).toBe(true);
  });
});

describe("readout words", () => {
  it("the Audio badge and the Play item", () => {
    expect(audioInfo({ sampleRate: 44100 }, { rate: 48000, channels: 2 }, 2.4, { bpm: 120, meter: "4/4" } as SampleEdits["tempo"])).toBe("44.1 kHz · stereo · 2.4 s · 120 BPM 4/4");
    expect(audioInfo(null, { rate: 48000, channels: 1 }, 0.5, null)).toBe("48 kHz · mono · 500 ms");
    expect(playScopeText(null, { start: 0, end: 1 }, "sample", (t) => `${t}`)).toBe("Trim · 0 – 1");
    expect(playScopeText(null, { start: 0, end: 1 }, "loop", (t) => `${t}`)).toBe("Loop · 0 – 1");
    expect(playScopeText({ plan: { held: true, scope: "Loop 1" }, released: false }, null, "loop", String)).toBe("holding · Loop 1");
    expect(playScopeText(null, null, "sample", String)).toBe("—");
  });
});
