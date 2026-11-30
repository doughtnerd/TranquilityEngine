/** The Svelte renderer's warnings (ADR 0423): each message once per session, prefixed `[myco]`. */
import { onceWarner } from "../../../engine/core/onceWarnings";

const warnings = onceWarner({ prefix: "[myco] " });
export function warnOnce(message: string): void {
  warnings(message, message);
}
