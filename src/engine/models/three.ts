// three.js for the model import pipeline (ADR 0088, 0504): loaded with the first model file parsed (`parse.ts`), so it
// stays out of the start-up bundle of the editor and of games (ADR 0082). The other pipeline modules import its types
// only and reach the library through `lib()`.
import { onceWarner } from "../core/onceWarnings";

let three: typeof import("three") | null = null;

/** Loads three.js (once); every model parse awaits it before baking. */
export async function loadThree(): Promise<typeof import("three")> {
  three ??= await import("three");
  return three;
}

/** three.js, once `loadThree` has loaded it. */
export function lib(): typeof import("three") {
  if (!three) throw new Error("three.js isn't loaded: models are baked through parseModel.");
  return three;
}

/** three.js's `DoubleSide`, without loading three.js. */
export const DOUBLE_SIDE = 2;

const warnings = onceWarner({ prefix: "[myco] " });

/** A model import warning, logged once per message. */
export function warnOnce(message: string): void {
  warnings(message, message);
}
