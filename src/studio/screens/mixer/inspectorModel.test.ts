import { describe, expect, it } from "vitest";
import type { AudioProject } from "../../../engine/audio/project/types";
import { addSendTitle, fedBy, levelDrive, overrideLines, vcasOf } from "./inspectorModel";
import { mixerFixture } from "./mixerFixture";

describe("the Mixer Inspector's readouts (ADR 0545)", () => {
  it("says which parameters drive a level, with their test values now, and the level they reach, within the fader's range", () => {
    const p = mixerFixture();
    expect(levelDrive(p, "Music", { threat: 1 }, -10)).toEqual({ automated: true, drivers: "threat (now 1)", reaches: "−13.0 dB" });
    expect(levelDrive(p, "UI", {}, -8)).toEqual({ automated: false, drivers: "", reaches: null });
    // A labelled parameter reads as its label; the level reached stops at the fader's floor.
    const q: AudioProject = { ...p, automation: [{ ...p.automation[0]!, parameter: "gameState", curve: [[0, -80], [3, 0]] }] };
    const d = levelDrive(q, "Music", { gameState: 0 }, -10);
    expect(d.drivers).toBe("gameState (now Playing)");
    expect(d.reaches).toBe("−∞ dB");
    // Bypassed lanes still mark it automated, but drive nothing.
    const bypassed: AudioProject = { ...p, automation: p.automation.map((a) => ({ ...a, bypass: true })) };
    expect(levelDrive(bypassed, "Music", { threat: 1 }, -10)).toEqual({ automated: true, drivers: "", reaches: null });
  });

  it("lists a snapshot's effect overrides with the base value written the same way, unit included", () => {
    expect(overrideLines(mixerFixture(), "Underwater", "Ambience")).toEqual([{ id: "fx1", param: "cutoff", text: "Low-pass · Cutoff: 800 Hz", base: "20000 Hz" }]);
    expect(overrideLines(mixerFixture(), "Pause menu", "Ambience")).toEqual([]);
  });

  it("explains the Add send button", () => {
    const t = (name: string, disabled: string | null = null) => ({ name, disabled });
    expect(addSendTitle(true, [t("Reverb", "Master can't send")])).toBe("Master can't send");
    expect(addSendTitle(false, [])).toBe("No returns yet: add one under Returns in the Buses panel");
    expect(addSendTitle(false, [t("Reverb", "already")])).toBe("Already sends to Reverb (the only return)");
    expect(addSendTitle(false, [t("Reverb", "already"), t("Echo", "already")])).toBe("Already sends to every return");
    expect(addSendTitle(false, [t("Reverb", "already"), t("Echo")])).toBe("Add a send to Echo");
    expect(addSendTitle(false, [t("Reverb"), t("Echo")])).toBe("Add a send to a return");
  });

  it("names what feeds a return and the VCAs a bus is in", () => {
    const p = mixerFixture();
    expect(fedBy(p, "Reverb")).toBe("Vehicles (−12.0 dB), Ambience (−6.0 dB), Dialogue (−18.0 dB)");
    expect(fedBy({ ...p, buses: p.buses.map((b) => ({ ...b, sends: [] })) }, "Reverb")).toBeNull();
    expect(vcasOf(p, "Dialogue")).toEqual(["All voice"]);
    expect(vcasOf(p, "UI")).toEqual([]);
  });
});
