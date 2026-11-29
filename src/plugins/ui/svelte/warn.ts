/** The Svelte renderer's warnings (ADR 0423): each message once per session, prefixed `[myco]`. */

const warned = new Set<string>();
export function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  console.warn(`[myco] ${message}`);
}
