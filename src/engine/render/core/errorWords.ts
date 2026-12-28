/**
 * @internal The words of the core's error records whose text id the core has words for (`error_text`; layouts.md
 * section 17): what the device refused, by name (`render-core`'s `refused.rs`: a pipeline, a material's bind group, any
 * other object). The core knows a material by its row; the feed that writes the rows says here which material each is
 * ({@link nameMaterialRows}).
 */
import type { CoreMemory } from "./CoreMemory";

/** The most bytes of an error's words read: within the block `args_ptr` gives (4 KiB). */
const WORDS_BYTES = 1024;

/** The module's call, absent on a build without it (the page-side module of a core in a worker). */
interface ErrorTextCall {
  error_text?(textId: number, outPtr: number, outLength: number): number;
}

/** The material a row of the material table was written for, in words; null for a row that is not a feed's. */
type MaterialName = (row: number) => string | null;

const names = new WeakMap<CoreMemory, MaterialName>();
const decoder = new TextDecoder();

/** Says which material each row of the material table is, for the errors of the core whose memory is `memory`. */
export function nameMaterialRows(memory: CoreMemory, name: MaterialName): void {
  names.set(memory, name);
}

/**
 * Whether text id `textId` is one refusal's own (`render-core`'s `refused.rs`: `TEXT` in the high half, the refusal's
 * number in the low 16 bits, which wrap): the core has said it once, and the next record of the id is another refusal.
 */
export function isRefusal(textId: number): boolean {
  return textId >>> 16 === 0x7265;
}

/** The words of error text `textId`, with a material's name in the place of its row; null when the core has none. */
export function errorWords(memory: CoreMemory, textId: number): string | null {
  const call: Pick<CoreMemory["call"], "args_ptr"> & ErrorTextCall = memory.call;
  if (call.error_text === undefined) return null;
  const at = call.args_ptr() >>> 0;
  const length = call.error_text(textId, at, WORDS_BYTES) >>> 0;
  if (length === 0) return null;
  memory.sync();
  // (copied: a decoder takes no view of a shared memory)
  return materialsNamed(memory, decoder.decode(new Uint8Array(memory.data.buffer, at, length).slice()));
}

/**
 * `text` with the material's name in the place of its row, where it is about one: the words of an error, or the whole
 * line a worker's core said with them (`worker/protocol.ts`' `warned`: the worker has the rows and no names, and
 * `memory` is the page half's, whose feeds wrote them).
 */
export function materialsNamed(memory: CoreMemory, text: string): string {
  return text.replace(/(^|error: )material row (\d+)/, (whole, before: string, row: string) => {
    const name = names.get(memory)?.(Number(row));
    return name == null ? whole : before + name;
  });
}
