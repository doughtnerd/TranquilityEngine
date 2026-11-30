/**
 * Console warnings logged once per key (ADR 0555). Each warner keeps its own keys, so a module that makes one never
 * silences another module's warning that happens to use the same key ("refused:<path>"), and modules that share one
 * (the animation graph runtime's parts) share their keys on purpose.
 */

/** Logs `message` with `console.warn` the first time it gets `key`, and does nothing for that key after. */
export type WarnOnce = (key: string, message: string) => void;

/** A new warner with a key space of its own. */
export function onceWarner(): WarnOnce {
  const warned = new Set<string>();
  return (key, message) => {
    if (warned.has(key)) return;
    warned.add(key);
    console.warn(message);
  };
}
