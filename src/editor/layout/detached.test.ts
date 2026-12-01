// Detached panel windows (ADR 0174), through the layout and `openLayoutWindow`, over a stand-in main window whose
// pop-ups load at once: closing the main window keeps its windows in the layout; a window the user closes takes its
// panels with it, also after the page came back from the browser's page cache.
import { describe, expect, it, vi } from "vitest";

type Listener = (e: Event) => void;

/** The main window, set up before the modules that listen on it at load. */
const main = vi.hoisted(() => {
  const listeners = new Map<string, Listener[]>();
  const children: { closed: boolean; fire(type: string): void }[] = [];
  /** A child whose panel page has loaded. */
  const child = () => {
    const own = new Map<string, Listener[]>();
    const root = { attributes: [], hasAttribute: () => false, getAttribute: () => null, setAttribute: () => {}, removeAttribute: () => {} };
    const document = {
      readyState: "complete",
      title: "",
      getElementById: (id: string) => (id === "panel-window-root" ? {} : null),
      createComment: () => ({ parentNode: null, nextSibling: null }),
      head: { append: () => {} },
      documentElement: root,
    };
    const win = {
      closed: false,
      document,
      screenX: 0,
      screenY: 0,
      innerWidth: 400,
      innerHeight: 300,
      close: () => void (win.closed = true),
      addEventListener: (type: string, l: Listener) => own.set(type, [...(own.get(type) ?? []), l]),
      removeEventListener: (type: string, l: Listener) => own.set(type, (own.get(type) ?? []).filter((x) => x !== l)),
      fire: (type: string) => {
        for (const l of own.get(type) ?? []) l({ type, target: null } as unknown as Event);
      },
    };
    children.push(win);
    return win;
  };
  const root = { attributes: [], hasAttribute: () => false, getAttribute: () => null, setAttribute: () => {}, removeAttribute: () => {}, ownerDocument: { defaultView: null } };
  const window = {
    location: { href: "http://localhost:3000/editor.html" },
    open: () => child(),
    addEventListener: (type: string, l: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), l]),
    removeEventListener: () => {},
    document: { head: { childNodes: [] }, documentElement: root, defaultView: null },
    focus: () => {},
    dispatchEvent: () => true,
    screenX: 0,
    screenY: 0,
  };
  (globalThis as { window?: unknown }).window = window;
  const fire = (type: string, e: object = {}) => {
    for (const l of listeners.get(type) ?? []) l({ type, ...e } as unknown as Event);
  };
  return { fire, children };
});

import { openLayoutWindow, openWindows } from "./detached";
import { detachPanel, instancesOf } from "./model";
import { registeredPanels } from "./registeredPanels";
import { layout } from "./store";
import { useBuiltinPanels } from "../testing";

useBuiltinPanels();

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const windowIds = () => (layout.value.windows ?? []).map((w) => w.id);

describe("detached windows and the main window's page (ADR 0174)", () => {
  it("keeps windows closed with the page; after the page comes back from the page cache, a window the user closes takes its panels", async () => {
    const panel = instancesOf(layout.value, "inspector")[0]!;
    const { layout: next, windowId } = detachPanel(layout.value, panel, registeredPanels());
    layout.value = next;
    const id = windowId!;
    expect(openLayoutWindow(id)).toBe(true);
    await settled();
    expect(openWindows.value.has(id)).toBe(true);

    // The page goes away (into the page cache): its window closes but stays in the layout, for next time.
    main.fire("pagehide", { persisted: true });
    await settled();
    expect(openWindows.value.has(id)).toBe(false);
    expect(windowIds()).toEqual([id]);

    // It comes back; the window opens again, and then the user closes it: its panels close with it.
    main.fire("pageshow", { persisted: true });
    expect(openLayoutWindow(id)).toBe(true);
    await settled();
    expect(openWindows.value.has(id)).toBe(true);
    const reopened = main.children.at(-1)!;
    reopened.closed = true;
    reopened.fire("pagehide");
    await settled();
    expect(openWindows.value.has(id)).toBe(false);
    expect(windowIds()).toEqual([]);
  });
});
