// The live board's pins per project (ADR 0344, 0562): one preference keeps every project's pins (they name that project's
// buses), keyed by its folder or name. A project's pins are a signal of their own that writes back into that store.
import { effect, signal, type Signal } from "@preact/signals";
import { DEFAULT_PINS } from "./boardModel";

/**
 * The pins of the project keyed `key` in `store`, as a signal that writes back to `store` until `stop`. A project with
 * no pins stored starts from the defaults and is written only once its pins are something other than none.
 */
export function projectPins(store: Signal<Record<string, string[]>>, key: string): { pins: Signal<string[]>; stop: () => void } {
  const pins = signal<string[]>(store.peek()[key] ?? [...DEFAULT_PINS]);
  const stop = effect(() => {
    const now = pins.value;
    const all = store.peek();
    if (all[key] === now) return;
    if (now.length === 0 && !(key in all)) return;
    store.value = { ...all, [key]: now };
  });
  return { pins, stop };
}
