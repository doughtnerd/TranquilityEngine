# 0516. The capture format is split into focused modules

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0171, 0172, 0227, 0230, 0348, 0386, 0417

## Context

`plugins/audio/runtime/capture/format.ts` (the capture file's byte format, ADR 0171/0172) had grown to 1,632 lines and
141 exports, the third-biggest file in `src/` (`npm run deps -- metrics`), imported by 32 production files and about 40
tests. It held six jobs: the header, META, record framing and record codecs; the refusal type; the KEYFRAME codec; reading
a KEYFRAME back by name; writing a whole file; and the capture Worker's message types. Importers that needed one job
loaded all of it: the runtime's keyframe writers (`core/keyframeSource.ts`, `mix/keyframeBus.ts`, the Babylon fallback)
only want the KEYFRAME row types, the Studio's live hosts only the Worker messages, and ADR 0227's rule that the editor's
views depend on the reader, not the binary layout, was broken by Studio files importing `CaptureReplayOf` from it.

Two pieces of knowledge were copied. The saver (`save.ts` `assembleTakeFile`) re-implemented `assembleCapture`'s INDEX
append and header derivation over raw ring bytes (its own head walk, a second header write). The Worker's loudness types
(`CaptureLoudnessValues`, `…Gap`, `…Mark`, `…Target`) were hand-kept structural twins of the loudness model's own
(`runtime/mix/loudnessTrackModel.ts`), which the Worker already runs. And `events.ts` spelled out the NAMES table codes
beside `NAME_TABLES`.

## Decision

We will split `format.ts` along those jobs, keeping every exported name; importers point at the module that owns the
name (no barrel: most importers need one or two jobs).

| Module | Interface | Imports |
|---|---|---|
| `format.ts` | constants and codes, `readCaptureHeader`/`writeCaptureHeader`, META (`encodeCaptureMeta`, `decodeCaptureMeta`, `cutUtf8`, `decodeUtf8`), framing (`readRecordHead`, `writeRecordHead`, `splitCaptureRecords`), the EPOCH/GAP/STATUS/EVENT/MARKER/NAMES/MIXOP/INDEX codecs, `decodeRequestRecord` | `captureError`, take records, `wire.generated` |
| `captureError.ts` | `CaptureError`, `CAPTURE_ERROR_CODES`, `CaptureErrorCode`, `CaptureErrorInfo`, `badLength`, `badValue` | nothing |
| `keyframeCodec.ts` | `Keyframe*` row types, `KEYFRAME_*_BYTES`, `keyframeBytes`, `encodeKeyframe`, `checkKeyframe`, `decodeKeyframe` | `keyframeLayout`, `captureError` |
| `keyframeByName.ts` | `CaptureKeyframe*`, `CaptureLane`, `readCaptureKeyframe`, `readKeyframeMetered` | `keyframeLayout`, `keyframeCodec` (types), `reasons` |
| `assemble.ts` | `CaptureRecordInit`, `recordPayloadBytes`, `encodeRecord`, `encodeRecords`, `assembleCapture`, and new `assembleCaptureRecords(init, meta, { bytes, recordCount }, index?)` with `CaptureIndexInit` | `format`, `keyframeCodec`, `wire.generated` |
| `workerProtocol.ts` | `CaptureWorkerRequest`, `CaptureWorkerResponse`, `CaptureSummary`, `CaptureSnapshot`, `CaptureColumn`, `CaptureLoudness*` | types only: `captureError`, `format`, `mix/loudnessTrackModel` |

`assembleCapture` encodes its typed records and calls `assembleCaptureRecords`; the saver's `assembleTakeFile` calls it
with the ring span, so the header derivation and the INDEX append exist once. `CaptureLoudnessValues/Gap/Mark/Target` are
aliases of `LoudnessValues/Gap/Mark/TargetLike`. The KEYFRAME layout names `format.ts` used to re-export
(`NO_NAME`, `KeyframeBusFlag`, `KEYFRAME_BUS_LANES`…) are imported from `keyframeLayout.ts`, their owner (ADR 0230). The
reader re-exports `CaptureReplayOf`, and the Studio's profiler takes it from there. `events.ts` derives its NAMES table
codes from `NAME_TABLES`.

Every new module is a file of `capture/`, so the player's lazy-only rule (`CAPTURE_CODEC` in `vite.shared.ts`) keeps them
all in the lazy recorder chunk. No public `myco` API changes; none of these is a contract for other domains.

## Alternatives considered

- **Keep `format.ts` as a barrel re-exporting the new modules** — no importer churn, but every importer would still load
  every job and the dependency map would not change.
- **Take the record framing's three numbers (20 B head, 256 KB cap, 0x80) from `engine/debugLink/records.ts`**, which
  repeats them for link samples — dropped: `DEBUG_LINK` is a lazy-only chunk that release exports leave out, and the
  capture chunk loads in release builds.

## Consequences

**Positive**
- `format.ts` is 821 lines; no new module passes 360. Keyframe writers depend on the KEYFRAME types only, Worker clients on
  the messages only, and a refusal table (`openSaveFlow.ts`) on the error codes only.
- One place writes a file's header and INDEX; one set of loudness types.

**Negative / costs**
- About 55 import lines changed; a test that needs several jobs imports from two or three modules.
- No behaviour change: the take file `assembleTakeFile` writes is byte-equal to before (it no longer re-reads its own
  header through `readCaptureHeader`, so it can't refuse a header it just wrote).

## Deprecates

`format.ts`'s re-exports of `keyframeLayout.ts` are removed (importers use `keyframeLayout.ts`); its re-export of the
take record types (`TakeRecordType`, `isTakeRecordType`, part of the record type space) stays. `save.ts`'s private
`lastRecord` is removed (now `assemble.ts`'s).

## Open questions

- `capture.ts` keeps its own copy of `NAME_TABLES` (`TABLES`): it is outside the lazy chunk and can't value-import
  `format.ts`. Moving `NAME_TABLES` to a small non-lazy module (as `keyframeLayout.ts` is) would end the copy.
- `save.ts` `mergeRequests` and `compressCapture` still read the record head and the header's flags by raw offset over
  the writer's own trusted bytes.

## As built

Measured with `npm run deps` (tests excluded) before → after: `format.ts` 1,632 → 821 lines; file edges into it from
`plugins/` 25 → 18 (format's own new siblings included) and from `studio/` 7 → 2. Edges into the new modules:
`keyframeCodec` 14, `captureError` 7, `workerProtocol` 6, `assemble` 5, `keyframeByName` 4.
