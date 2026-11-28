/**
 * The localisation `textHash` rule (ADR 0354 §9, 0356 §1): the first 16 hex digits of the reference text's SHA-256.
 * Translations store it as their `source` and voice-over sidecars as `vo.textHash`; a different hash of the current
 * reference text means the reference changed since. Synchronous (the engine's `sha256HexSync`, ADR 0485) because the
 * comparison runs inside pure models (a status cell, a parse); Web Crypto's digest is asynchronous only.
 *
 * Pure; no plugin, no DOM.
 */

import { sha256HexSync } from "../core/hash";

/** The localisation text hash of `text`: the first 16 hex digits of the SHA-256 of its UTF-8 bytes. */
export const textHash = (text: string): string => sha256HexSync(new TextEncoder().encode(text)).slice(0, 16);
