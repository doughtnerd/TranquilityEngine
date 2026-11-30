// The `tracks` family's per-frame records (ADR 0370, 0371; ADR 0610): notifies, notify states, audio and control keys
// that an evaluate wrote into an Animator's track region or the timelines' record range. One reader for both, which
// copies every record it keeps out of the core's memory before the caller resolves any of them.
//
// Copying first is the point: resolving a record reads its clip's tables (`clipData`), which can call into the core,
// and a call can grow the core's memory, which detaches every view over it. A reader that kept a view while resolving
// would throw on the next record. Here nothing touches the memory after `readTrackRecords` returns.
import { getRecord, recordOpcode, type RecordFields } from "./records";
import { ACTIVATION_EDGE, AUDIO, CONTROL, EVENT, MARKER, NOTIFY_STATE, SUBCLIP_STATE } from "../wasm/wire/tracks";

/** @internal One record read out of the core's memory: a plain copy, safe to keep across core calls. */
export type TrackRecord =
  | { readonly kind: "event"; readonly fields: RecordFields<typeof EVENT> }
  | { readonly kind: "notifyState"; readonly fields: RecordFields<typeof NOTIFY_STATE> }
  | { readonly kind: "audio"; readonly fields: RecordFields<typeof AUDIO> }
  | { readonly kind: "control"; readonly fields: RecordFields<typeof CONTROL> };

/** Every record layout of the family, by opcode: the ones not kept are stepped over by their stride. */
const STRIDES = new Map<number, number>([EVENT, NOTIFY_STATE, ACTIVATION_EDGE, CONTROL, AUDIO, MARKER, SUBCLIP_STATE].map((l) => [l.opcode, l.stride]));

/**
 * @internal Appends to `out` the event, notify-state, audio and control records among the first `count` records in bytes
 * `[at, at + bytes)` of `data` (markers, activation edges and subclip states are skipped). Stops at an opcode this build
 * doesn't know (rather than misread what follows) and at a record that would run past the range. Returns `out`.
 */
export function readTrackRecords(data: DataView, at: number, bytes: number, out: TrackRecord[], count = Infinity): TrackRecord[] {
  const end = at + bytes;
  for (let i = 0; i < count; i++) {
    if (at + 4 > end) break;
    const opcode = recordOpcode(data, at);
    const stride = STRIDES.get(opcode);
    if (stride === undefined || at + stride > end) break;
    if (opcode === EVENT.opcode) out.push({ kind: "event", fields: getRecord(data, at, EVENT) });
    else if (opcode === NOTIFY_STATE.opcode) out.push({ kind: "notifyState", fields: getRecord(data, at, NOTIFY_STATE) });
    else if (opcode === AUDIO.opcode) out.push({ kind: "audio", fields: getRecord(data, at, AUDIO) });
    else if (opcode === CONTROL.opcode) out.push({ kind: "control", fields: getRecord(data, at, CONTROL) });
    at += stride;
  }
  return out;
}
