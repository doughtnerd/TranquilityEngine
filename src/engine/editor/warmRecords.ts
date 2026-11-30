/**
 * The recorded warm-up (ADR 0589 §3) as editor play mode takes it from a running Engine: what each World's variant
 * report recorded that the warm-up missed, per scene, for `<scene>.warm.json`.
 */
import type { Engine } from "../boot/Engine";
import { _takeWarmRecords, type SceneWarmRecord } from "../scene/warmRecorder";

export type { SceneWarmRecord } from "../scene/warmRecorder";

/**
 * What `engine`'s Worlds recorded that the warm-up missed while the variant report ran, per scene, taken (each World's
 * record is emptied). Several Worlds that played one scene each give a record for it.
 */
export function takeWarmRecords(engine: Engine): SceneWarmRecord[] {
  const out: SceneWarmRecord[] = [];
  for (const handle of engine.worlds()) {
    const world = engine._world(handle.name);
    if (world) out.push(..._takeWarmRecords(world));
  }
  return out;
}
