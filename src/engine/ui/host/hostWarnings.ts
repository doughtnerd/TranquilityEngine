/** The UI host's warnings (ADR 0519): to the console with the engine's prefix, the repeatable ones once each. */
import { onceWarner } from "../../core/onceWarnings";

const warned = onceWarner({ prefix: "[myco] " });

export function warn(message: string): void {
  console.warn(`[myco] ${message}`);
}

/** Warn about `message` once in the process; `key` names what counts as the same warning (default: the message). */
export function warnOnce(message: string, key = message): void {
  warned(key, message);
}
