import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine, GamepadState, Input, InputPlayers, PenState, TouchState, Vector2, defineActions, vec2, vec3 } from "../index";

// Device reports that aren't finite numbers (a driver's NaN gyro, a broken adapter's pointer) read as no movement or
// the last position, through Input.inject (the input end adapters use), read through device nodes, Input and actions.
// A NaN would otherwise stick: in a smoothing modifier's state, and in every later pen or touch delta.

defineActions("test.inputNonFinite.Pad", {
  tilt: vec3({ control: "<Gamepad>/gyro", modifiers: [{ smooth: { rate: 20 } }] }),
  look: vec2({ control: "<Pointer>/delta", modifiers: [{ smooth: { rate: 20 } }] }),
});

const DT = 1 / 60;
let engine: Engine;

beforeEach(async () => {
  Input.reset();
  engine = await Engine.create({ headless: true });
});

afterEach(() => {
  Input.inject.gamepadDisconnected(9);
  engine.step(DT);
  engine.dispose();
  Input.reset();
});

const step = (frames = 1) => {
  for (let i = 0; i < frames; i++) engine.step(DT);
};
const p0 = () => InputPlayers.get(0)!;

describe("non-finite device reports", () => {
  it("reads a NaN gyro as 0, so a smoothed gyro action keeps working", () => {
    Input.inject.gamepadConnected({ id: 9, name: "Pad 9", family: "playstation", sensors: true });
    step();
    Input.inject.gamepadSensor(9, "gyro", Number.NaN, Infinity, 1);
    step();
    const s = engine.world.root.find("Input/Pad 9")!.getData(GamepadState)!;
    expect([s.gyroX, s.gyroY, s.gyroZ]).toEqual([0, 0, 1]);
    Input.inject.gamepadSensor(9, "gyro", 1, 0, 0);
    step(30);
    const v = p0().vector3("tilt");
    expect(Number.isFinite(v.x) && v.x > 0.9).toBe(true);
  });

  it("ignores a non-finite pointer position and reads non-finite movement and scroll as none", () => {
    Input.inject.pointerAt(10, 20);
    step();
    Input.inject.pointerAt(Number.NaN, 5);
    Input.inject.move(Number.NaN, 3);
    Input.inject.scroll(Infinity, 2);
    step();
    expect(Input.mousePosition).toEqual(new Vector2(10, 20));
    expect(Input.mouseDelta).toEqual(new Vector2(0, 3));
    expect(Input.mouseScrollDelta).toEqual(new Vector2(0, 2));
    Input.inject.move(4, 0);
    step(30);
    expect(p0().vector2("look").x).toBeGreaterThan(0); // the smoothing didn't keep a NaN
  });

  it("keeps a pen's and a finger's last position for a non-finite one, so later deltas stay numbers", () => {
    Input.inject.penAt(50, 60, 0.5, 0, 0, 0);
    Input.inject.touchStart(1, 30, 40);
    step();
    Input.inject.penAt(Number.NaN, 61, 0.5, 0, 0, 0);
    Input.inject.touchMove(1, Number.NaN, 42);
    step();
    const pen = engine.world.root.find("Input/Pen")!.getData(PenState)!;
    const touch = engine.world.root.find("Input/Touchscreen")!.getData(TouchState)!;
    expect([pen.x, pen.y, pen.deltaX, pen.deltaY]).toEqual([50, 61, 0, 1]);
    expect([touch.x0, touch.y0, touch.primaryX, touch.primaryY, touch.primaryDeltaX, touch.primaryDeltaY]).toEqual([30, 42, 30, 42, 0, 2]);
    Input.inject.penAt(52, 61, 0.5, 0, 0, 0);
    Input.inject.touchMove(1, 33, 42);
    step();
    expect([pen.deltaX, touch.primaryDeltaX]).toEqual([2, 3]);
    Input.inject.touchEnd(1, 33, 42);
    step();
  });
});
