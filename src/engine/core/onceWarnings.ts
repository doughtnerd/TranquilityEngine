/**
 * Console warnings logged once per key (ADR 0555, 0559). Each warner keeps its own keys, so a module that makes one
 * never silences another module's warning that happens to use the same key ("refused:<path>"), and modules that share
 * one (the animation graph runtime's parts) share their keys on purpose. Every engine module and plugin that warns once
 * per key makes its warner here.
 */

/** Logs `message` with `console.warn` the first time it gets `key`, and does nothing for that key after. */
export type WarnOnce = (key: string, message: string) => void;

/** How a warner logs: `prefix` goes before each message (`"[myco] "`), `log` takes the result (default `console.warn`). */
export interface OnceWarnerOptions {
  readonly prefix?: string;
  readonly log?: (message: string) => void;
}

/** A new warner with a key space of its own. */
export function onceWarner(options: OnceWarnerOptions = {}): WarnOnce {
  const { prefix = "", log = (m: string) => console.warn(m) } = options;
  const warned = new Set<string>();
  return (key, message) => {
    if (warned.has(key)) return;
    warned.add(key);
    log(prefix + message);
  };
}
