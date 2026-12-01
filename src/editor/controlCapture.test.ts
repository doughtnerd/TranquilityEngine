// "Press to bind" (ADR 0336): presses named as the engine names controls.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Engine, Input } from "../engine";
import { canonicalControlPath } from "../engine/editor";
import { captureControl, keyControl, pointerControl, pointerPressControl, pressControl } from "./controlCapture";

describe("press to bind", () => {
  it("names keys as control paths, with Escape cancelling", () => {
    expect(keyControl(" ")).toBe("<Keyboard>/space");
    expect(keyControl("A")).toBe("<Keyboard>/a");
    expect(keyControl("ArrowLeft")).toBe("<Keyboard>/arrowleft");
    expect(keyControl("Escape")).toBeNull();
    expect(pointerControl(2)).toBe("<Pointer>/button2");
    for (const path of [keyControl("Enter")!, pointerControl(0)]) expect(canonicalControlPath(path)).toBe(path);
  });

  it("names touch and pen presses in the window by their device", () => {
    expect(pointerPressControl({ pointerType: "mouse", button: 1 })).toBe("<Pointer>/button1");
    expect(pointerPressControl({ pointerType: "touch", button: 0 })).toBe("<Touch>/primary");
    expect(pointerPressControl({ pointerType: "pen", button: 0, buttons: 1 })).toBe("<Pen>/tip");
    expect(pointerPressControl({ pointerType: "pen", button: 2, buttons: 3 })).toBe("<Pen>/barrel");
    expect(pointerPressControl({ pointerType: "pen", button: 5, buttons: 32 })).toBe("<Pen>/eraser");
    for (const path of ["<Touch>/primary", "<Pen>/tip", "<Pen>/barrel", "<Pen>/eraser"]) expect(canonicalControlPath(path)).toBe(path);
  });

  it("binds the device snapshot's presses as they are named, a finger as the primary touch, with Escape cancelling", () => {
    expect(pressControl({ device: "gamepad", control: "<Gamepad>/buttonSouth", value: 1 })).toBe("<Gamepad>/buttonSouth");
    expect(pressControl({ device: "gamepad", control: "<Gamepad>/leftStickY", value: -0.9 })).toBe("<Gamepad>/leftStickY");
    expect(pressControl({ device: "touch", control: "<Touch>/touch2", value: 1 })).toBe("<Touch>/primary");
    expect(pressControl({ device: "keyboard", control: "<Keyboard>/escape", value: 1 })).toBeNull();
  });
});

describe("capturing a press (ADR 0649)", () => {
  let engine: Engine;
  beforeEach(async () => {
    Input.reset();
    vi.stubGlobal("window", new EventTarget()); // the editor window: key and pointer events
    engine = await Engine.create({ headless: true });
  });
  afterEach(() => {
    Input.inject.releaseAll();
    engine.step(1 / 60);
    engine.dispose();
    vi.unstubAllGlobals();
  });
  const key = (k: string, repeat = false) => window.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: k, repeat }));

  it("doesn't bind the Enter that pressed Bind, nor its repeats; the next press binds", () => {
    Input.inject.keyDown("Enter"); // the keydown that activated Bind reached the device snapshot before capture began
    const got: (string | null)[] = [];
    const stop = captureControl((path) => got.push(path));
    engine.step(1 / 60);
    engine.step(1 / 60);
    key("Enter", true); // held: the key repeats
    expect(got).toEqual([]);
    key("k");
    expect(got).toEqual(["<Keyboard>/k"]);
    stop();
    Input.inject.keyUp("Enter");
  });

  it("a gamepad that disconnects while waiting binds nothing; one pressed after binds", () => {
    Input.inject.gamepadConnected({ id: 0x4002, name: "Pad", family: "xbox" });
    Input.inject.gamepadButton(0x4002, 0, 1);
    engine.step(1 / 60);
    const got: (string | null)[] = [];
    const stop = captureControl((path) => got.push(path));
    Input.inject.gamepadDisconnected(0x4002); // its held button lets go
    engine.step(1 / 60);
    engine.step(1 / 60);
    expect(got).toEqual([]);
    Input.inject.gamepadConnected({ id: 0x4002, name: "Pad", family: "xbox" });
    Input.inject.gamepadButton(0x4002, 1, 1);
    engine.step(1 / 60);
    engine.step(1 / 60);
    expect(got).toEqual(["<Gamepad>/buttonEast"]);
    stop();
  });
});
