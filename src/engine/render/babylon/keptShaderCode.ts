/**
 * ADR 0821 (gap 12): gives Babylon's effect processing (our patch, `effect.functions.js`) the process's kept shader
 * code (`shaderCodeStore.ts`), so an effect no engine of this page has processed takes its converted code from an
 * earlier run. One hook for the page: every engine's effects go through it.
 */
// @ts-expect-error `_SetProcessedStore` is our patch's, not in Babylon's types
import { _SetProcessedStore } from "@babylonjs/core/Materials/effect.functions.js";
import { keptPipelineLists, keptShaderCode } from "../shaderCodeStore";
import { SHADER_CONVERSION } from "./shaderConversion";

/** The longest a renderer's start waits for the kept table (one record read and unpacked): past it, shaders convert as without it. */
const READ_WAIT_MS = 1000;

/**
 * Before a renderer makes its first shader: the store named for this process, if any, with its table read (or
 * `READ_WAIT_MS` gone), and the kept pipeline lists read with it (ADR 0821, gap 19: `pipelineLists`). Never rejects.
 */
export async function useKeptShaderCode(): Promise<void> {
  const store = keptShaderCode(SHADER_CONVERSION);
  // Counted on the way through, so a load can say how many of its shaders came from an earlier run (`keptShaderCounts`).
  const counting = store && {
    get: (key: string) => {
      const kept = store.get(key);
      if (kept) counts.taken++;
      return kept;
    },
    set: (key: string, shader: Parameters<typeof store.set>[1]) => {
      counts.converted++;
      store.set(key, shader);
    },
  };
  (_SetProcessedStore as (store: unknown) => void)(counting);
  if (!store) return;
  const lists = pipelineLists();
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.all([store.ready, lists?.code.ready, lists?.groups.ready]), new Promise<void>((resolve) => (timer = setTimeout(resolve, READ_WAIT_MS)))]);
  clearTimeout(timer);
}

const counts = { taken: 0, converted: 0 };

/** Shaders this page took from the kept code so far, and those it converted and kept (every engine's). */
export function keptShaderCounts(): { readonly taken: number; readonly converted: number } {
  return counts;
}

/** ADR 0821 (gap 19): the process's kept pipeline lists for this conversion's renderer (`gpuPipelineList.ts`), or null. */
export function pipelineLists(): ReturnType<typeof keptPipelineLists> {
  return keptPipelineLists(SHADER_CONVERSION);
}
