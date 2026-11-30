// The graph runtime's once-per-key console warnings (its parts and the network feature share one set of keys).
import { onceWarner } from "../../../../../engine/core/onceWarnings";

/** @internal Logs `message` once per `key`. */
export const warnOnce = onceWarner();
