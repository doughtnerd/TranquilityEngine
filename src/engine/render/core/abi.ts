/**
 * The render core's boundary, from the TypeScript side (ADR 0827; `docs/design/0827-render-core/api-and-models.md`
 * section 4). `abi.generated.ts` is written from the Rust declarations in `native/render/crates/render-abi/` by
 * `npm run build:render`; this file holds what is written by hand around it: the version check, and the views.
 * Internal to the render core: never part of the public API.
 */
import { ABI_VERSION } from "./abi.generated";

export * from "./abi.generated";

/**
 * Words in each half of the group call's masks block (`seam_masks_ptr`, layout revision 7;
 * `docs/plans/2026-12-render-core-stages-rev7.md` section 2) for a frame whose `Capacities.passes` is `passes`: one bit
 * a pass row, `leave` in words `0..W` and `done` in words `W..2W`.
 */
export function seamMaskWords(passes: number): number {
  return Math.ceil(passes / 32);
}

/** What the core's `abi_version()` returned, as the unsigned number the generated constant is (a raw wasm export is a signed `i32`). */
function unsigned(version: number): number {
  return version >>> 0;
}

/** A 32-bit hash as the message and the generated file write it. */
function hex(version: number): string {
  return `0x${unsigned(version).toString(16).padStart(8, "0")}`;
}

/**
 * The check before any other call (api-and-models.md section 4.3, "Version check at start"): `abi_version()` returns
 * `ABI_VERSION`, a 32-bit hash of the descriptor text, and TypeScript compares it with the constant in
 * `abi.generated.ts`. "A mismatch throws one message naming both hashes and the command (`npm run build:render`)."
 * Layout changes need a new hash; no hand-bumped number exists to forget.
 *
 * @param actual What the loaded module's `abi_version()` returned.
 * @param expected The hash this TypeScript was generated for (the generated `ABI_VERSION`).
 */
export function checkAbiVersion(actual: number, expected: number = ABI_VERSION): void {
  if (unsigned(actual) !== unsigned(expected)) {
    throw new Error(
      `The render core's module and the engine disagree on the boundary layout: the module reports ABI ${hex(actual)}, ` +
        `this engine was generated for ABI ${hex(expected)}. Rebuild the module and the generated file with \`npm run build:render\`.`,
    );
  }
}
