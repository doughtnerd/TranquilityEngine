import { describe, expect, it } from "vitest";
import { heightAxis } from "./elevation";
import { auditionText, boxText, edgeCursor, emitterParts, heardOf, heightText, listenerParts, motionNow, mutedByHand, planWords, playsSound, presetText } from "./planText";
import { findObject } from "./sceneEdits";
import { fixtureScene, fixtureVoices } from "./spatialFixture";
import { toScreen } from "./viewTransform";

const scene = fixtureScene();
const audition = (over: { playing?: boolean; muted?: string[]; solo?: string | null; selected?: string | null } = {}) => {
  const muted = new Set(over.muted ?? []);
  const solo = over.solo ?? null;
  return {
    scene,
    playing: over.playing ?? false,
    voices: fixtureVoices(),
    motion: [],
    silenced: (id: string) => muted.has(id) || (solo !== null && solo !== id),
    solo,
    selected: over.selected ?? null,
  };
};
const obj = (id: string) => findObject(scene, id)!;

describe("how the Scene view reads the audition", () => {
  it("calls an object muted only when it is silenced by hand, not left out by a solo", () => {
    expect(mutedByHand(audition({ muted: ["emitter1"] }), "emitter1")).toBe(true);
    expect(mutedByHand(audition({ solo: "emitter2" }), "emitter1")).toBe(false);
    const soloed = heardOf(audition({ playing: true, solo: "emitter2" }), "emitter1", new Map());
    expect(soloed).toMatchObject({ muted: false, silenced: true, playing: false });
  });

  it("plays sounds from emitters, audio zones and 2D sounds only", () => {
    expect(["emitter1", "zone1", "sound1"].map((id) => playsSound(obj(id)))).toEqual([true, true, true]);
    expect(["listener1", "obstacle1", "reverb1"].map((id) => playsSound(obj(id)))).toEqual([false, false, false]);
  });

  it("counts every muted sound in the audition line, the zones and 2D sounds included", () => {
    expect(auditionText(audition())).toBeNull();
    expect(auditionText(audition({ playing: true, muted: ["emitter1", "zone2", "sound1"] }))).toBe("▸ Auditioning all emitters (3 muted)");
    expect(auditionText(audition({ playing: true, solo: "emitter3" }))).toBe("▸ Auditioning Campfire on its own");
  });

  it("moves emitters only while playing", () => {
    const rows = [{ id: "emitter4", position: { x: 1, y: 2, z: 3 }, speed: 12, direction: null }] as never;
    expect(motionNow({ playing: false, motion: rows })).toEqual([]);
    expect(motionNow({ playing: true, motion: rows })).toBe(rows);
  });
});

describe("the plan's labels", () => {
  it("names boxes by what they are", () => {
    expect(boxText(audition(), obj("obstacle2"))).toBe("Crate stack · wood");
    expect(boxText(audition(), obj("reverb1"))).toBe("Cave · Small stone (priority 2)");
    expect(boxText(audition({ muted: ["zone2"] }), obj("zone2"))).toBe("Storm front · inside · muted");
    expect(presetText("largeHall")).toBe("Large hall");
  });

  it("gives an emitter its speed, its height against the listener and whether it plays", () => {
    const parts = emitterParts(audition(), obj("emitter4"), new Map());
    expect(parts.name).toBe("Drone");
    expect(parts.speed).toBe(" · 12 m/s");
    expect(parts.rel).not.toBe("");
    expect(listenerParts(audition(), obj("listener1")).name).toBe("Player 1 · listening");
    expect(listenerParts(audition(), obj("listener2")).name).toBe("Player 2");
  });

  it("lays out a label per shown object, the selection's first", () => {
    const S = (p: { x: number; z: number }) => toScreen({ cx: 50, cz: 35, ppm: 8 }, { width: 800, height: 600 }, p);
    const words = planWords(audition({ selected: "emitter2" }), S, new Map());
    expect(words.labels[0]!.id).toBe("emitter2");
    expect(words.labels.some((l) => l.id === "obstacle3")).toBe(false); // hidden
    expect(words.marks.has("listener1")).toBe(true);
  });

  it("writes heights to a tenth", () => {
    expect(heightText({ low: 1.74, high: 1.74, point: true })).toBe("1.7 m");
    expect(heightText({ low: 0, high: 3, point: false })).toBe("0–3 m");
  });

  it("turns the resize cursor with the box", () => {
    expect(edgeCursor(0, 0)).toBe("ns-resize");
    expect(edgeCursor(1, 0)).toBe("ew-resize");
    expect(edgeCursor(0, 90)).toBe("ew-resize");
    expect(edgeCursor(0, 45)).toBe("nesw-resize");
  });
});

describe("the height axis", () => {
  it("maps the range onto the strip inside its padding, and back", () => {
    const a = heightAxis([0, 10], 116, 8);
    expect(a.y(0)).toBe(108);
    expect(a.y(10)).toBe(8);
    expect(a.m(a.y(3.5))).toBeCloseTo(3.5);
  });
});
