// The Sequence view's menus and keys through their own interface (ADR 0517): a key or a menu item is one labelled
// edit of the sequence through the runner (a refusal a toast), and Escape steps back through the prototype's cascade.
import { afterEach, describe, expect, it } from "vitest";
import type { PlaylistBody, SequenceSettings } from "../../../../engine/audio/playlist/types";
import type { MenuEntry, MenuItem } from "../../../../editor/widgets/ContextMenu";
import { clipMenu, pointMenu, sequenceCommands, sequenceKey, trackMenu, type SequenceCommandContext, type SequenceKeyView } from "./sequenceCommands";
import { fixtureBody, fixtureSequence, fixtureSource } from "./sequenceFixture";
import { DEFAULT_SNAP } from "./sequenceGrid";
import type { BodyEdit } from "./sequenceModel";
import { sequenceRunner } from "./sequenceRunner";
import { EMPTY_SELECTION, selectLoop, selectTrack, type SeqSelection } from "./sequenceSelection";
import { seqRazor } from "./sequenceState";

afterEach(() => {
  seqRazor.value = false;
});

/** A context over the fixture, recording each edit (applied to the fixture's body), selection and note. */
function harness(sel: SeqSelection = EMPTY_SELECTION, writable = true, seq: SequenceSettings = fixtureSequence()) {
  const edits: { label: string; seq: SequenceSettings | null }[] = [];
  const notes: string[] = [];
  const selected: SeqSelection[] = [];
  const onEdit = (label: string, edit: BodyEdit) => {
    const r = edit(fixtureBody(seq) as PlaylistBody);
    edits.push({ label, seq: "next" in r ? r.next.sequence! : null });
  };
  const runner = sequenceRunner(seq, writable, onEdit, (t) => notes.push(t));
  const ctx: SequenceCommandContext = {
    seq, sel, writable, sourceOf: fixtureSource, playhead: 1, length: 6, snap: DEFAULT_SNAP, runner,
    select: (next) => selected.push(next), notify: (t) => notes.push(t), openCurves: () => {},
  };
  return { seq, ctx, cmd: sequenceCommands(ctx), edits, notes, selected };
}

const view = (menuOpen = false): SequenceKeyView & { closed: number } => {
  const v = { closed: 0, zoom: () => {}, fit: () => {}, zoomToSelection: () => {}, razorToggled: () => {}, renameMarker: () => {}, closeMenu: () => (menuOpen ? (v.closed++, true) : false) };
  return v;
};
/** A menu's item by id. */
const item = (entries: readonly MenuEntry[], id: string): MenuItem => entries.find((e): e is MenuItem => "id" in e && e.id === id)!;
const key = (k: string, mods: Partial<{ mod: boolean; shift: boolean; alt: boolean }> = {}) => ({ key: k, mod: false, shift: false, alt: false, ...mods });

describe("the Sequence view's keys", () => {
  it("Delete removes what the selection focuses, as one labelled step", () => {
    const h = harness(selectLoop(EMPTY_SELECTION, "l1"));
    expect(sequenceKey(h.ctx, h.cmd, key("Delete"), view())).toBe(true);
    expect(h.edits.map((e) => e.label)).toEqual(["Delete loop"]);
    expect(h.edits[0]!.seq!.loops).toEqual([]);
  });

  it("Delete with nothing selected leaves the key to the page", () => {
    const h = harness();
    expect(sequenceKey(h.ctx, h.cmd, key("Delete"), view())).toBe(false);
    expect(h.edits).toEqual([]);
  });

  it("Escape closes an open menu before it turns the razor off, then clears the selection", () => {
    seqRazor.value = true;
    const h = harness(selectTrack("t1"));
    const open = view(true);
    sequenceKey(h.ctx, h.cmd, key("Escape"), open);
    expect([open.closed, seqRazor.value]).toEqual([1, true]);
    sequenceKey(h.ctx, h.cmd, key("Escape"), view());
    expect(seqRazor.value).toBe(false);
    sequenceKey(h.ctx, h.cmd, key("Escape"), view());
    expect(h.selected.at(-1)).toEqual(EMPTY_SELECTION);
  });

  it("does nothing to a read-only sequence", () => {
    const h = harness({ ...EMPTY_SELECTION, focus: "clips", clips: ["c1"], track: "t1" }, false);
    sequenceKey(h.ctx, h.cmd, key("ArrowRight"), view());
    expect(h.edits).toEqual([]);
  });
});

describe("the Sequence view's menus", () => {
  it("a clip's menu names the clip and splits it where it was opened", () => {
    const h = harness();
    const m = clipMenu(h.ctx, h.cmd, "c1", 1)!;
    expect(m.entries[0]).toEqual({ kind: "group", label: "brake_skid" });
    item(m.entries, "split").run();
    expect(h.edits.map((e) => e.label)).toEqual(["Split clip"]);
    expect(h.edits[0]!.seq!.tracks[0]!.clips).toHaveLength(2);
  });

  it("a refused edit is a toast, not an undo step", () => {
    const h = harness();
    const m = clipMenu(h.ctx, h.cmd, "c1", 5)!; // past the clip's end
    item(m.entries, "split").run();
    expect(h.edits).toEqual([]);
    expect(h.notes[0]).toMatch(/^Can't split clip: /);
  });

  it("a clip's Enable/Disable says what it does to the whole selection, not to the clip it was opened on", () => {
    const base = fixtureSequence();
    const seq = { ...base, tracks: base.tracks.map((t) => ({ ...t, clips: t.clips.map((c) => (c.id === "c2" ? { ...c, enabled: false } : c)) })) };
    const h = harness({ ...EMPTY_SELECTION, focus: "clips", clips: ["c1", "c2"], track: "t1" }, true, seq);
    const en = item(clipMenu(h.ctx, h.cmd, "c2", 1)!.entries, "en");
    // c2 is off but c1 is on: E (and this item) disables them both.
    expect(en.label).toBe("Disable");
    en.run();
    expect(h.edits.map((e) => e.label)).toEqual(["Disable 2 clips"]);
    expect(h.edits[0]!.seq!.tracks.flatMap((t) => t.clips).filter((c) => c.enabled).map((c) => c.id)).toEqual(["c3", "c4"]);
  });

  it("ADR 0557: a point's menu on a lane whose id matches the selected lane of another owner shapes only that point", () => {
    // The clip's volume lane and its track's pan lane are both "a1": points selected on the clip's lane aren't the track's.
    const h = harness({ ...EMPTY_SELECTION, focus: "points", clips: ["c1"], track: "t1", points: { owner: { clip: "c1" }, automation: "a1", keys: [0, 1] } });
    const m = pointMenu(h.ctx, h.cmd, { track: "t1" }, "a1", 1, "Skid", 6);
    expect(m.entries[0]).toEqual({ kind: "group", label: "Segment shape" });
    expect(h.selected.at(-1)?.points).toEqual({ owner: { track: "t1" }, automation: "a1", keys: [1] });
    // On the clip's own lane the selection is kept and both points are shaped.
    const same = harness(h.ctx.sel);
    expect(pointMenu(same.ctx, same.cmd, { clip: "c1" }, "a1", 1, "brake_skid", 3).entries[0]).toEqual({ kind: "group", label: "Shape · 2 points" });
    expect(same.selected).toEqual([]);
  });

  it("a track's menu can't move the first track up", () => {
    const h = harness();
    expect(item(trackMenu(h.ctx, h.cmd, "t1")!.entries, "up").disabled).toBe(true);
    expect(h.selected).toEqual([selectTrack("t1")]);
  });
});

describe("the edits the view's gestures and the Inspector share", () => {
  it("names a track toggle by what it does", () => {
    const h = harness();
    h.cmd.toggleTrack("t1", "mute");
    h.cmd.toggleTrack("t1", "enabled");
    expect(h.edits.map((e) => e.label)).toEqual(["Mute", "Disable track"]);
    expect(h.edits[0]!.seq!.tracks[0]!.mute).toBe(true);
  });

  it("nudges the sequence's end by a grid step, never under 0.1 s", () => {
    const h = harness();
    h.cmd.nudgeEnd(1, false); // a beat at 120 BPM
    h.cmd.endAt(-3);
    expect(h.edits.map((e) => [e.label, e.seq!.length])).toEqual([["Sequence length", 6.5], ["Sequence length", 0.1]]);
  });

  it("deletes one or several points under one label each, and selects a point it adds", () => {
    const h = harness();
    h.cmd.removePoints({ clip: "c1" }, "a1", [1]);
    h.cmd.removePoints({ clip: "c1" }, "a1", [1, 2]);
    h.cmd.addPointAt({ track: "t1" }, "a1", 2, 0);
    expect(h.edits.map((e) => e.label)).toEqual(["Delete automation point", "Delete automation points", "Add automation point"]);
    expect(h.selected.at(-1)?.points).toEqual({ owner: { track: "t1" }, automation: "a1", keys: [1] });
  });
});
