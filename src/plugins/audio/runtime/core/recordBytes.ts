// ADR 0525: the byte length of each variable-length command record, from the generated layout (api-and-models §4.2). The
// command writer reserves this much staging before it writes a record; the REPLAY builders (`replay.ts`, the parts'
// `replayHeader`s) and the automation mirror's resync budget count it. One definition each, so no caller re-derives a
// record's size from its own copy of the layout. A fixed-length record's size is its generated `*_FIXED_END`.
import type { BusConfigBuses } from "../wire.generated";
import {
  AUTOMATE_BINDINGS_FIXED_END,
  AUTOMATE_FIXED_END,
  BED_CONFIG_FIXED_END,
  BUS_AUTOMATE_BINDINGS_FIXED_END,
  BUS_AUTOMATE_FIXED_END,
  BUS_CONFIG_BUSES_EFFECTS_FIXED_END,
  BUS_CONFIG_BUSES_FIXED_END,
  BUS_CONFIG_FIXED_END,
  BUS_DUCK_FIXED_END,
  BUS_DUCK_RULES_FIXED_END,
  BUS_SENDS_FIXED_END,
  BUS_SENDS_SENDS_FIXED_END,
  BUS_SLOT_EFFECTS_FIXED_END,
  BUS_SLOT_FIXED_END,
  CLIP_CHUNK_FIXED_END,
  GEN_FIXED_END,
  LOOPS_FIXED_END,
  LOOPS_LOOPS_FIXED_END,
  LOUD_CONFIG_FIXED_END,
  LOUD_CONFIG_METERS_FIXED_END,
  SUBMIX_AUTOMATE_BINDINGS_FIXED_END,
  SUBMIX_AUTOMATE_FIXED_END,
  SUBMIX_EFFECTS_FIXED_END,
  SUBMIX_FIXED_END,
  ZONE_CONFIG_FIXED_END,
  ZONE_CONFIG_SLOTS_FIXED_END,
} from "../wire.generated";

const pad4 = (n: number): number => Math.ceil(n / 4) * 4;

/** AUTOMATE with `bindings` voice bindings. */
export const automateBytes = (bindings: number): number => AUTOMATE_FIXED_END + AUTOMATE_BINDINGS_FIXED_END * bindings;
/** BUS_AUTOMATE with `bindings` bus bindings (8 bytes each: a bus binding has no time offset). */
export const busAutomateBytes = (bindings: number): number => BUS_AUTOMATE_FIXED_END + BUS_AUTOMATE_BINDINGS_FIXED_END * bindings;
/** SUBMIX_AUTOMATE with `bindings` bindings. */
export const submixAutomateBytes = (bindings: number): number => SUBMIX_AUTOMATE_FIXED_END + SUBMIX_AUTOMATE_BINDINGS_FIXED_END * bindings;
/** LOOPS with `loops` loops. */
export const loopsBytes = (loops: number): number => LOOPS_FIXED_END + LOOPS_LOOPS_FIXED_END * loops;
/** GEN with `values` parameter values (f32 each). */
export const genBytes = (values: number): number => GEN_FIXED_END + 4 * values;
/** SUBMIX with `effects` effects. */
export const submixBytes = (effects: number): number => SUBMIX_FIXED_END + SUBMIX_EFFECTS_FIXED_END * effects;
/** BUS_SLOT with `effects` effects. */
export const busSlotBytes = (effects: number): number => BUS_SLOT_FIXED_END + BUS_SLOT_EFFECTS_FIXED_END * effects;
/** BUS_DUCK with `rules` rules. */
export const busDuckBytes = (rules: number): number => BUS_DUCK_FIXED_END + BUS_DUCK_RULES_FIXED_END * rules;
/** BUS_SENDS with `sends` sends. */
export const busSendsBytes = (sends: number): number => BUS_SENDS_FIXED_END + BUS_SENDS_SENDS_FIXED_END * sends;
/** LOUD_CONFIG with `meters` meters. */
export const loudConfigBytes = (meters: number): number => LOUD_CONFIG_FIXED_END + LOUD_CONFIG_METERS_FIXED_END * meters;
/** ZONE_CONFIG with `slots` zone slots. */
export const zoneConfigBytes = (slots: number): number => ZONE_CONFIG_FIXED_END + ZONE_CONFIG_SLOTS_FIXED_END * slots;
/** BED_CONFIG with `beds` bed slots (u8 each) and `hostBuses` host buses (u16 each), each list padded to 4 bytes. */
export const bedConfigBytes = (beds: number, hostBuses: number): number => BED_CONFIG_FIXED_END + pad4(beds) + pad4(2 * hostBuses);

/** BUS_CONFIG carrying `buses` (each bus's fixed part and its effects). */
export function busConfigBytes(buses: readonly BusConfigBuses[]): number {
  let size = BUS_CONFIG_FIXED_END;
  for (const b of buses) size += BUS_CONFIG_BUSES_FIXED_END + BUS_CONFIG_BUSES_EFFECTS_FIXED_END * b.effects.length;
  return size;
}

/** CLIP_CHUNK carrying `payload` bytes of samples or blocks after its fixed part, padded to a word (api-and-models §4.1). */
export const clipChunkRecordBytes = (payload: number): number => CLIP_CHUNK_FIXED_END + pad4(payload);
