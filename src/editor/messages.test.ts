import { effect, signal } from "@preact/signals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOG_KINDS, clearLog, describeError, errorStatus, installMessageLog, kindShown, logMessage, logOpen, logText, messageLog, shownEntries, toggleLogKind, unseenErrors } from "./messages";
import { status } from "./state";

/** How many entries the log keeps. */
const LOG_LIMIT = 300;

beforeEach(() => {
  clearLog();
  logOpen.value = false;
  status.value = null;
  for (const kind of LOG_KINDS) if (!kindShown(kind)) toggleLogKind(kind); // every kind shown
});

describe("error statuses", () => {
  it("keep the stack as the detail", () => {
    const err = new Error("disk full");
    expect(errorStatus("Couldn't save scenes/main.scene.json", err)).toEqual({ kind: "error", text: "Couldn't save scenes/main.scene.json: disk full", detail: err.stack });
    expect(errorStatus(null, "plain text")).toEqual({ kind: "error", text: "plain text" });
    expect(describeError({ code: 7 })).toEqual({ message: '{"code":7}' });
    expect(describeError(undefined)).toEqual({ message: "undefined" }); // a bare `Promise.reject()`: JSON has no text for it
    expect(describeError(() => 1).message).toBe("() => 1");
  });
});

describe("the log", () => {
  it("counts errors while it's closed, and keeps the newest entries", () => {
    logMessage("info", "hello");
    logMessage("error", "oops", "stack…");
    expect(unseenErrors.value).toBe(1);
    logOpen.value = true;
    logMessage("error", "seen");
    expect(unseenErrors.value).toBe(1);
    for (let i = 0; i < LOG_LIMIT + 5; i++) logMessage("info", `n${i}`);
    expect(messageLog.value).toHaveLength(LOG_LIMIT);
    expect(messageLog.value.at(-1)!.text).toBe(`n${LOG_LIMIT + 4}`);
  });

  it("copies as plain text with details", () => {
    logMessage("error", "oops", "at line 3");
    expect(logText()).toMatch(/\] ERROR oops\nat line 3$/);
  });
});

describe("the log's filter", () => {
  it("shows every kind by default and hides the kinds toggled off", () => {
    logMessage("info", "a");
    logMessage("warning", "b");
    logMessage("error", "c");
    expect(shownEntries()).toBe(messageLog.value);
    toggleLogKind("info");
    expect(shownEntries().map((e) => e.text)).toEqual(["b", "c"]);
    toggleLogKind("error");
    expect(shownEntries().map((e) => e.text)).toEqual(["b"]);
    toggleLogKind("info");
    expect(shownEntries().map((e) => e.text)).toEqual(["a", "b"]);
    expect(messageLog.value).toHaveLength(3); // hiding never drops entries
  });

  it("treats a kind missing from a stored preference as shown", () => {
    expect(kindShown("warning", { info: false })).toBe(true);
    expect(kindShown("info", { info: false })).toBe(false);
  });

  it("copies only the entries passed", () => {
    logMessage("info", "hello");
    logMessage("error", "oops");
    toggleLogKind("info");
    expect(logText(shownEntries())).toMatch(/^\[[^\]]+\] ERROR oops$/);
  });
});

describe("installed", () => {
  let target: EventTarget;
  let uninstall: () => void;
  const quiet = { error: console.error, warn: console.warn, info: console.info };
  let infoSpy: Console["info"];

  beforeEach(() => {
    console.error = vi.fn();
    console.warn = vi.fn();
    infoSpy = console.info = vi.fn<Console["info"]>();
    target = new EventTarget();
    uninstall = installMessageLog(target as unknown as Window);
  });

  afterEach(() => {
    uninstall();
    console.error = quiet.error;
    console.warn = quiet.warn;
    console.info = quiet.info;
  });

  it("logs the engine's [myco] info lines, still passing every info line to the console", async () => {
    console.info("[myco] pipelines ready in", 12, "ms");
    console.info("[vite] connected");
    await Promise.resolve();
    expect(messageLog.value.map((e) => [e.kind, e.text])).toEqual([["info", "[myco] pipelines ready in 12 ms"]]);
    expect(infoSpy).toHaveBeenCalledTimes(2);
  });

  it("restores console.info when uninstalled", () => {
    uninstall();
    expect(console.info).toBe(infoSpy);
    uninstall = installMessageLog(target as unknown as Window);
  });

  it("logs every status message once", () => {
    status.value = { kind: "info", text: "Saved." };
    status.value = { kind: "error", text: "Nope", detail: "why" };
    expect(messageLog.value.map((e) => [e.kind, e.text, e.detail])).toEqual([
      ["info", "Saved.", undefined],
      ["error", "Nope", "why"],
    ]);
  });

  it("catches uncaught errors and rejections, with their stacks, and says so in the status bar", () => {
    const err = new Error("boom");
    const event = Object.assign(new Event("error"), { error: err, message: "boom" });
    target.dispatchEvent(event);
    const rejection = Object.assign(new Event("unhandledrejection"), { reason: new TypeError("bad thing") });
    target.dispatchEvent(rejection);
    const errors = messageLog.value.filter((e) => e.text.startsWith("Uncaught") || e.text.startsWith("Unhandled"));
    expect(errors.map((e) => e.text)).toEqual(["Uncaught error: boom", "Unhandled promise rejection: bad thing"]);
    expect(errors[0].detail).toBe(err.stack);
    expect(status.value?.text).toMatch(/Something went wrong: bad thing\. Click the status bar for details\./);
  });

  it("logs console errors and warnings, still passing them to the console", async () => {
    const err = new Error("texture failed");
    console.error("[myco] failed to load texture:", err);
    console.warn("[editor] careful");
    await Promise.resolve();
    expect(messageLog.value.map((e) => [e.kind, e.text])).toEqual([
      ["error", "[myco] failed to load texture: texture failed"],
      ["warning", "[editor] careful"],
    ]);
    expect(messageLog.value[0].detail).toBe(err.stack);
  });

  it("logs a warning made inside a signal effect just after, outside the effect", async () => {
    // uikit warns about missing glyphs from inside its layout effects.
    const text = signal("a");
    let logDuringEffect = -1;
    const stop = effect(() => {
      void text.value;
      console.warn('Missing glyph info for character "·"');
      logDuringEffect = messageLog.peek().length;
    });
    text.value = "b";
    stop();
    expect(logDuringEffect).toBe(0);
    await Promise.resolve();
    expect(messageLog.value.map((e) => e.text)).toEqual(['Missing glyph info for character "·"', 'Missing glyph info for character "·"']);
  });
});
