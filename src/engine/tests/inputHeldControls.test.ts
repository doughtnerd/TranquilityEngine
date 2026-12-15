import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine, GameObject, Input, InputContext, InputPlayers, button, defineActions, defineInputContext } from "../index";

// ADR 0756: a control already held when a mapping gains it (a context turned on, a higher context stopped consuming
// it) counts as not pressed for that mapping until it is released.

defineActions("test.heldControls.Actions", {
  pause: button("<Keyboard>/escape"),
  cancel: button(),
  fireHeld: button(),
});
defineInputContext({ name: "test.heldControls.ui", mappings: [{ action: "cancel", control: "<Keyboard>/escape", consume: true }] });
defineInputContext({ name: "test.heldControls.late", mappings: [{ action: "fireHeld", control: "<Keyboard>/f" }] });

const DT = 1 / 60;
let engine: Engine;

beforeEach(async () => {
  Input.reset();
  engine = await Engine.create({ headless: true });
});
afterEach(() => {
  engine.step(DT);
  Input.inject.releaseAll();
  engine.dispose();
});

const p0 = () => InputPlayers.get(0)!;

describe("held controls wait for release (ADR 0756)", () => {
  it("doesn't re-perform or cancel on a context handover while Escape stays down", () => {
    engine.step(DT);
    let screen: GameObject | null = null;
    const counts = { pause: 0, cancel: 0 };
    const frame = () => {
      engine.step(DT);
      {
        if (p0().performed("pause")) {
          counts.pause++;
          // The pause menu opens, and takes focus a frame later: the ui context turns on.
          screen = GameObject.create("Screen");
          screen.addBehavior(InputContext, { context: "test.heldControls.ui", priority: 1000 });
        }
        if (p0().performed("cancel")) {
          counts.cancel++;
          screen?.setActive(false);
          screen = null;
        }
      }
    };
    Input.inject.keyDown("Escape");
    for (let i = 0; i < 8; i++) frame();
    expect(counts).toEqual({ pause: 1, cancel: 0 });
    expect(screen).not.toBeNull();
    Input.inject.keyUp("Escape");
    for (let i = 0; i < 3; i++) frame();
    expect(counts).toEqual({ pause: 1, cancel: 0 });
    Input.inject.keyDown("Escape"); // a real press closes it
    for (let i = 0; i < 4; i++) frame();
    expect(counts.cancel).toBe(1);
    expect(screen).toBeNull();
    expect(counts.pause).toBe(1); // the game's pause didn't see the press: it is held through the handover back
    Input.inject.keyUp("Escape");
    for (let i = 0; i < 3; i++) frame();
    Input.inject.keyDown("Escape"); // pressed again with no screen: pauses again
    for (let i = 0; i < 2; i++) frame();
    expect(counts.pause).toBe(2);
  });

  it("doesn't perform a mapping of a context activated while its key is held until re-pressed", () => {
    engine.step(DT);
    Input.inject.keyDown("f");
    engine.step(DT);
    const node = GameObject.create("Late");
    node.addBehavior(InputContext, { context: "test.heldControls.late", priority: 5 });
    for (let i = 0; i < 3; i++) {
      engine.step(DT);
      expect(p0().performed("fireHeld")).toBe(false);
      expect(p0().held("fireHeld")).toBe(false);
    }
    Input.inject.keyUp("f");
    engine.step(DT);
    Input.inject.keyDown("f");
    engine.step(DT);
    expect(p0().performed("fireHeld")).toBe(true);
  });

  it("still performs a key pressed after its context turned on", () => {
    engine.step(DT);
    const node = GameObject.create("Late");
    node.addBehavior(InputContext, { context: "test.heldControls.late", priority: 5 });
    engine.step(DT);
    Input.inject.keyDown("f");
    engine.step(DT);
    expect(p0().performed("fireHeld")).toBe(true);
  });
});
