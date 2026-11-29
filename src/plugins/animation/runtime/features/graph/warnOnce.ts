// The graph runtime's once-per-key console warnings (its parts and the network feature share one set of keys).
const warned = new Set<string>();

/** @internal Logs `message` once per `key`. */
export function warnOnce(key: string, message: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(message);
}
