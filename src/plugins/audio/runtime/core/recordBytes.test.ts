// ADR 0525: each variable-length record's size, as `recordBytes.ts` states it, is the length the generated writer writes.
import { describe, expect, it } from "vitest";
import {
  ASAP,
  writeAutomate,
  writeBedConfig,
  writeBusAutomate,
  writeBusConfig,
  writeBusDuck,
  writeBusSends,
  writeBusSlot,
  writeGen,
  writeLoops,
  writeLoudConfig,
  writeSubmix,
  writeSubmixAutomate,
  writeZoneConfig,
} from "../wire.generated";
import {
  automateBytes,
  bedConfigBytes,
  busAutomateBytes,
  busConfigBytes,
  busDuckBytes,
  busSendsBytes,
  busSlotBytes,
  genBytes,
  loopsBytes,
  loudConfigBytes,
  submixAutomateBytes,
  submixBytes,
  zoneConfigBytes,
} from "./recordBytes";

const view = new DataView(new ArrayBuffer(64 * 1024));
const head = { voiceId: 1, frameOffset: ASAP };
const list = <T>(n: number, make: () => T): T[] => Array.from({ length: n }, make);
const p16 = (): number[] => new Array<number>(16).fill(0);

describe("recordBytes (ADR 0525)", () => {
  it.each([0, 1, 3])("matches the generated writers with %i items", (n) => {
    expect(writeAutomate(view, 0, { ...head, bindings: list(n, () => ({ param: 0, curve: 0, target: 0, offset: 0 })) })).toBe(automateBytes(n));
    expect(writeBusAutomate(view, 0, { ...head, bindings: list(n, () => ({ param: 0, curve: 0, target: 0 })) })).toBe(busAutomateBytes(n));
    expect(writeSubmixAutomate(view, 0, { ...head, bindings: list(n, () => ({ param: 0, curve: 0, target: 0 })) })).toBe(submixAutomateBytes(n));
    expect(writeLoops(view, 0, { ...head, loops: list(n, () => ({ startFrame: 0, endFrame: 0, crossfadeFrames: 0, exitFadeFrames: 0, count: 0, flags: 0, param: 0, shapes: 0, threshold: 0 })) })).toBe(loopsBytes(n));
    expect(writeGen(view, 0, { ...head, mask: 0, seed: 0, rampFrames: 0, values: new Float32Array(n) })).toBe(genBytes(n));
    expect(writeSubmix(view, 0, { ...head, group: 0, bus: 0, parent: 0, reserved: 0, effects: list(n, () => ({ type: 0, flags: 0, p: p16() })) })).toBe(submixBytes(n));
    expect(writeBusSlot(view, 0, { ...head, slot: 0, flags: 0, sequenceId: 0, reserved: 0, reserved2: 0, parent: 0, effects: list(n, () => ({ type: 0, p: p16() })) })).toBe(busSlotBytes(n));
    expect(writeBusDuck(view, 0, { ...head, rules: list(n, () => ({ target: 0, trigger: 0, flags: 0, thresholdDb: 0, amount: 0, attack: 0, release: 0 })) })).toBe(busDuckBytes(n));
    expect(writeBusSends(view, 0, { ...head, sends: list(n, () => ({ to: 0, flags: 0, level: 0, frames: 0 })) })).toBe(busSendsBytes(n));
    expect(writeLoudConfig(view, 0, { ...head, tpGateDbfs: 0, meters: list(n, () => ({ slot: 0, reserved: 0 })) })).toBe(loudConfigBytes(n));
    expect(writeZoneConfig(view, 0, { ...head, sharedReturnGain: 1, rampFrames: 0, slots: list(n, () => ({ kernelId: 0, returnBus: 0, state: 0, reserved: 0, wet: 0, irFrames: 0 })) })).toBe(zoneConfigBytes(n));
    const buses = list(n, () => ({ parent: 0, effects: list(n, () => ({ type: 0, p: p16() })) }));
    expect(writeBusConfig(view, 0, { ...head, buses })).toBe(busConfigBytes(buses));
  });

  it.each([[0, 0], [1, 1], [3, 2], [5, 4]])("matches BED_CONFIG with %i buses and %i slots (each list padded to 4 bytes)", (beds, hosts) => {
    expect(writeBedConfig(view, 0, { ...head, bedSlot: new Array<number>(beds).fill(0xff), hostBus: new Array<number>(hosts).fill(0xffff) })).toBe(bedConfigBytes(beds, hosts));
  });
});
