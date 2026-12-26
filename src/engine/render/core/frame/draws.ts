/**
 * @internal The core frame's draws part (ADR 0834, `hooks.ts`'s `registerDraws`; task F10; ADR 0128's
 * `RenderDiagnostics.draws`): `diagnostics().draws` of a core-frame surface is the last frame's draws in call order from
 * the core's draw log (`DrawLog.ts`) on the null device, and absent on a GPU (`undefined`, which the surface leaves out).
 *
 * The log is read only when `diagnostics()` asks: a frame nobody reads costs nothing here.
 *
 * Imports only the log and the hooks' types.
 */
import { DrawLog } from "../DrawLog";
import type { DrawsFactory } from "./hooks";

/** The part's factory: one log a surface's host. */
export const draws: DrawsFactory = (context) => {
  const log = new DrawLog(context.host);
  return { draws: () => log.last() };
};
