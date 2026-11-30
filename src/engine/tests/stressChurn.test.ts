import { describe, expect, it } from "vitest";
import { Churn, LEAVES, leaf, type ChurnAudio } from "../../../samples/stress/scripts/churn";

// The stress sample's bus churn (samples/stress/scripts/churn.ts), as `Stress.ts` drives it, over a stand-in for
// `Audio`'s buses: a leaf bus it mutes is heard again 0.75 s later, and when the churn is turned off (key 3) mid-mute.

function buses(): ChurnAudio & { muted(): string[] } {
  const all = new Map<string, { mute: boolean; authoredVolume: number; fadeTo(): void }>();
  return {
    bus(name) {
      let b = all.get(name);
      if (!b) all.set(name, (b = { mute: false, authoredVolume: 0.8, fadeTo() {} }));
      return b;
    },
    muted: () => [...all].filter(([, b]) => b.mute).map(([n]) => n),
  };
}

const DT = 0.05;

describe("the stress sample's churn", () => {
  it("mutes a leaf bus for 0.75 s, then hears it again", () => {
    const audio = buses();
    const churn = new Churn(audio, () => 0.5, () => {});
    churn.step(DT, DT);
    expect(audio.muted()).toEqual([leaf(Math.floor(0.5 * LEAVES))]);
    for (let t = 2 * DT; t < 1; t += DT) churn.step(DT, t); // until: 0.05 + 0.75 s
    expect(audio.muted()).toEqual([]);
  });

  it("hears the muted bus again when turned off mid-mute", () => {
    const audio = buses();
    const churn = new Churn(audio, () => 0.5, () => {});
    churn.step(DT, DT);
    expect(audio.muted()).toHaveLength(1);
    churn.stop();
    expect(audio.muted()).toEqual([]);
    churn.stop(); // nothing muted: no change
    expect(audio.muted()).toEqual([]);
  });
});
