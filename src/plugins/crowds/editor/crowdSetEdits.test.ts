import { describe, expect, it } from "vitest";
import { emptyCrowdSet } from "../runtime/format";
import { addArchetype, addClip, addSlot, addVariant, patchArchetype, patchClip, removeClip, removeSlot, removeVariant, setTierDistance, setVariantColor, withBakedClips } from "./crowdSetEdits";

const base = () => addArchetype(emptyCrowdSet(), "asset:people/a.glb");

describe("crowd set edits", () => {
  it("adds archetypes with defaults and clamps weight and radius", () => {
    const s = patchArchetype(base(), 0, { weight: -2, radius: 0 });
    expect(s.archetypes[0]!.model).toBe("asset:people/a.glb");
    expect(s.archetypes[0]!.weight).toBe(0);
    expect(s.archetypes[0]!.radius).toBe(0.05);
  });

  it("keeps variants' slot counts together and at least one of each", () => {
    let s = addVariant(base(), 0);
    s = addSlot(s, 0);
    s = setVariantColor(s, 0, 1, 1, "#FF0000");
    expect(s.archetypes[0]!.variants).toEqual([["#808080", "#808080"], ["#808080", "#ff0000"]]);
    expect(setVariantColor(s, 0, 1, 0, "red")).toBe(s);
    s = removeSlot(removeSlot(s, 0, 0), 0, 0);
    expect(s.archetypes[0]!.variants).toEqual([["#808080"], ["#ff0000"]]);
    s = removeVariant(removeVariant(s, 0, 0), 0, 0);
    expect(s.archetypes[0]!.variants).toEqual([["#ff0000"]]);
  });

  it("renames clips uniquely, drops a stale duration and keeps one clip", () => {
    let s = withBakedClips(patchClip(base(), 0, 1, { clip: "a.glb#Anim/Walk" }), 0, new Map([["a.glb#Anim/Walk", { duration: 1.2, speed: 1.3456 }]]));
    expect(s.archetypes[0]!.clips[1]).toEqual({ name: "walk", clip: "a.glb#Anim/Walk", speed: 1.346, duration: 1.2 });
    expect(patchClip(s, 0, 1, { name: "idle" }).archetypes[0]!.clips[1]!.name).toBe("walk");
    s = patchClip(s, 0, 1, { clip: "a.glb#Anim/Run", speed: -1 });
    expect(s.archetypes[0]!.clips[1]).toEqual({ name: "walk", clip: "a.glb#Anim/Run", speed: 0 });
    s = addClip(s, 0);
    expect(s.archetypes[0]!.clips[2]!.name).toBe("clip 1");
    s = removeClip(removeClip(removeClip(s, 0, 2), 0, 1), 0, 0);
    expect(s.archetypes[0]!.clips.length).toBe(1);
  });

  it("keeps tier distances in order", () => {
    const s = setTierDistance(base(), 0, 1, 500);
    expect(s.archetypes[0]!.tierDistances).toEqual([6, 120, 120, 250]);
    expect(setTierDistance(s, 0, 0, -3).archetypes[0]!.tierDistances[0]).toBe(0);
  });
});
