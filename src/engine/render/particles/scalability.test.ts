// ADR 0671: the particle scalability decision, through its interface (`ParticleScalability.update`, `admit`).
import { describe, expect, it } from "vitest";
import type { EffectTypeLevel } from "../../scene/effectType";
import { ParticleScalability, RETURN_HOLD, admit, type ScalabilityCandidate } from "./scalability";

const level = (over: Partial<EffectTypeLevel> = {}): EffectTypeLevel => ({ maxDistance: 0, maxInstances: 0, spawnScale: 1, cullOffscreenAfter: 0, cullReaction: "pause", ...over });

const cand = (key: string, over: Partial<ScalabilityCandidate<string>> = {}): ScalabilityCandidate<string> => ({ key, type: "t", level: level(), distance: 10, inView: null, active: true, ...over });

/** Which keys run after one update. */
const running = (s: ParticleScalability<string>, cs: ScalabilityCandidate<string>[], dt = 1 / 60) => {
  const v = s.update(cs, dt);
  return cs.filter((_, i) => v[i]!.run).map((c) => c.key);
};

describe("ParticleScalability", () => {
  it("runs everything under a type that culls nothing, with its spawn scale", () => {
    const s = new ParticleScalability<string>();
    const v = s.update([cand("a", { level: level({ spawnScale: 0.5 }) }), cand("b", { distance: 1e6 })], 1);
    expect(v).toEqual([{ run: true, spawnScale: 0.5 }, { run: true, spawnScale: 1 }]);
    expect(s.culled()).toEqual({ distance: 0, offscreen: 0, instances: 0 });
  });

  it("culls beyond maxDistance with the type's reaction, and runs again at once when back in range", () => {
    const s = new ParticleScalability<string>();
    const l = level({ maxDistance: 50, cullReaction: "stop" });
    expect(s.update([cand("a", { level: l, distance: 60 })], 1 / 60)).toEqual([{ run: false, reason: "distance", reaction: "stop" }]);
    expect(s.culled()).toEqual({ distance: 1, offscreen: 0, instances: 0 });
    expect(s.update([cand("a", { level: l, distance: 50 })], 1 / 60)[0]).toEqual({ run: true, spawnScale: 1 });
  });

  it("culls off-screen only after cullOffscreenAfter seconds out of every view, and never with unknown bounds", () => {
    const s = new ParticleScalability<string>();
    const l = level({ cullOffscreenAfter: 1 });
    const out = cand("a", { level: l, inView: false });
    const unknown = cand("b", { level: l, inView: null });
    for (let i = 0; i < 3; i++) expect(running(s, [out, unknown], 0.25)).toEqual(["a", "b"]);
    expect(s.update([out, unknown], 0.25)).toEqual([{ run: false, reason: "offscreen", reaction: "pause" }, { run: true, spawnScale: 1 }]);
    expect(s.culled().offscreen).toBe(1);
    // Back in view: runs at once, and the timer starts again.
    expect(running(s, [{ ...out, inView: true }], 0.1)).toEqual(["a"]);
    expect(running(s, [out], 0.5)).toEqual(["a"]);
  });

  it("never culls off-screen when cullOffscreenAfter is 0", () => {
    const s = new ParticleScalability<string>();
    expect(running(s, [cand("a", { inView: false })], 100)).toEqual(["a"]);
  });

  it("over maxInstances, culls the least significant (furthest) of the type, not other types'", () => {
    const s = new ParticleScalability<string>();
    const l = level({ maxInstances: 2, cullReaction: "kill" });
    const cs = [cand("far", { level: l, distance: 30 }), cand("near", { level: l, distance: 5 }), cand("mid", { level: l, distance: 10 }), cand("other", { type: "u", level: l, distance: 100 })];
    const v = s.update(cs, 1 / 60);
    expect(v[0]).toEqual({ run: false, reason: "instances", reaction: "kill" });
    expect(cs.filter((_, i) => v[i]!.run).map((c) => c.key)).toEqual(["near", "mid", "other"]);
    expect(s.culled()).toEqual({ distance: 0, offscreen: 0, instances: 1 });
  });

  it("brings a capped instance back only after it ranks inside the cap for RETURN_HOLD seconds, never over the cap", () => {
    const s = new ParticleScalability<string>();
    const l = level({ maxInstances: 1 });
    const a = cand("a", { level: l, distance: 5 });
    const b = cand("b", { level: l, distance: 10 });
    expect(running(s, [a, b])).toEqual(["a"]);
    // b moves closer than a: a leaves the cap at once; b waits before it plays.
    const a2 = { ...a, distance: 20 };
    const dt = 0.125;
    let t = 0;
    while (t + dt < RETURN_HOLD - 1e-9) {
      expect(running(s, [a2, b], dt)).toEqual([]);
      t += dt;
    }
    expect(running(s, [a2, b], dt)).toEqual(["b"]);
  });

  it("doesn't flicker between two equal instances: the first seen keeps its place", () => {
    const s = new ParticleScalability<string>();
    const l = level({ maxInstances: 1 });
    for (let i = 0; i < 30; i++) expect(running(s, [cand("b", { level: l }), cand("a", { level: l })])).toEqual(["b"]);
    // Order in the list doesn't matter, only first sight.
    for (let i = 0; i < 30; i++) expect(running(s, [cand("a", { level: l }), cand("b", { level: l })])).toEqual(["b"]);
  });

  it("gives no place under the cap to idle instances or ones culled for distance or off-screen", () => {
    const s = new ParticleScalability<string>();
    const l = level({ maxInstances: 1, maxDistance: 50 });
    const cs = [cand("idle", { level: l, distance: 1, active: false }), cand("far", { level: l, distance: 60 }), cand("a", { level: l, distance: 20 })];
    const v = s.update(cs, 1 / 60);
    expect(v.map((x) => (x.run ? "run" : x.reason))).toEqual(["run", "distance", "run"]);
  });

  it("an instance that leaves the cap for another reason doesn't keep waiting to come back", () => {
    const s = new ParticleScalability<string>();
    const l = level({ maxInstances: 1, maxDistance: 50 });
    expect(running(s, [cand("a", { level: l, distance: 5 }), cand("b", { level: l, distance: 10 })])).toEqual(["a"]);
    // b goes idle (a script stopped it), then plays again after a has gone: it runs at once.
    running(s, [cand("a", { level: l, distance: 5 }), cand("b", { level: l, distance: 10, active: false })]);
    expect(running(s, [cand("b", { level: l, distance: 10 })])).toEqual(["b"]);
  });

  it("always runs bypassing instances (the editor's preview) and ranks them first under the cap", () => {
    const s = new ParticleScalability<string>();
    const l = level({ maxInstances: 1, maxDistance: 5, cullOffscreenAfter: 0.1 });
    const v = s.update([cand("near", { level: { ...l, maxDistance: 0 }, distance: 1 }), cand("previewed", { level: l, distance: 100, inView: false, bypass: true })], 1);
    expect(v).toEqual([{ run: false, reason: "instances", reaction: "pause" }, { run: true, spawnScale: 1 }]);
  });

  it("forgets instances no longer given: one seen again starts afresh", () => {
    const s = new ParticleScalability<string>();
    const l = level({ maxInstances: 1 });
    running(s, [cand("a", { level: l, distance: 5 }), cand("b", { level: l, distance: 10 })]);
    running(s, [cand("b", { level: l, distance: 10 })], 0.01); // a gone: b waits its hold
    running(s, [], 1);
    expect(running(s, [cand("b", { level: l, distance: 10 }), cand("a", { level: l, distance: 10 })])).toEqual(["b"]); // b first seen now
  });
});

describe("admit (spawn-time culling)", () => {
  it("culls a burst too far away, or past the type's instance cap, and passes its spawn scale", () => {
    const l = level({ maxDistance: 40, maxInstances: 2, spawnScale: 0.5, cullReaction: "kill" });
    expect(admit(l, 41, 0)).toEqual({ run: false, reason: "distance", reaction: "kill" });
    expect(admit(l, 10, 2)).toEqual({ run: false, reason: "instances", reaction: "kill" });
    expect(admit(l, 10, 1)).toEqual({ run: true, spawnScale: 0.5 });
    expect(admit(level(), 1e9, 1e9)).toEqual({ run: true, spawnScale: 1 });
  });
});
