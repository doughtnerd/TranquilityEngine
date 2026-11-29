/** The UI host's warnings (ADR 0519): to the console with the engine's prefix, the repeatable ones once each. */

const warned = new Set<string>();

export function warn(message: string): void {
  console.warn(`[myco] ${message}`);
}

/** Warn about `message` once in the process; `key` names what counts as the same warning (default: the message). */
export function warnOnce(message: string, key = message): void {
  if (warned.has(key)) return;
  warned.add(key);
  warn(message);
}
