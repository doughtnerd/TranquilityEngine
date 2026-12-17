// ADR 0786 §3.2: modules keeping render-space positions register once and hear each rebase's delta.
import { describe, expect, it } from "vitest";
import { RenderOriginListeners, type RenderOriginListener } from "./renderOrigin";

const recorder = (name: string, log: string[]): RenderOriginListener => ({ name, rebase: (dx, dy, dz) => log.push(`${name} ${dx} ${dy} ${dz}`) });

describe("render origin listeners (ADR 0786 §3.2)", () => {
  it("tells every listener the move, in registration order, and nothing when the origin stays", () => {
    const hub = new RenderOriginListeners();
    const log: string[] = [];
    hub.add(recorder("instances", log));
    hub.add(recorder("lights", log));
    hub.moveTo(1024, 0, -2048);
    hub.moveTo(1024, 0, -2048);
    hub.moveTo(0, 0, -2048);
    expect(log).toEqual(["instances 1024 0 -2048", "lights 1024 0 -2048", "instances -1024 0 0", "lights -1024 0 0"]);
    expect([hub.x, hub.y, hub.z]).toEqual([0, 0, -2048]);
    expect(hub.names()).toEqual(["instances", "lights"]);
  });

  it("refuses a second listener of the same name, and forgets a removed one", () => {
    const hub = new RenderOriginListeners();
    const log: string[] = [];
    const remove = hub.add(recorder("decals", log));
    expect(() => hub.add(recorder("decals", log))).toThrow(/already registered/);
    remove();
    hub.moveTo(1024, 0, 0);
    expect(log).toEqual([]);
    expect(hub.names()).toEqual([]);
  });
});
