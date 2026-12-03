/**
 * Text as bytes (ADR 0680): the engine's own UTF-8 encoder and decoder, a byte hash, a bounded intern table and a
 * cache of encoded literals. Pure and generic; the layout module (`core/layout/`) and data views use it.
 */
export { bytesEqual, decodeUtf8, encodeUtf8Into, equalsUtf8, utf8ByteLength } from "./utf8";
export { EncodedStrings, hashBytes, InternTable, type InternTableOptions } from "./intern";
