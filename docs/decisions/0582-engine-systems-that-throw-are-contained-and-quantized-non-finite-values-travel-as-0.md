# 0582. Engine systems that throw are contained, and quantized non-finite values travel as 0

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0033 on quantized field ranges; extends 0397's "the game keeps running" to run-time errors)
- **Related:** 0011, 0032, 0033, 0397, 0457, 0532, 0555

## Context

The scheduler (`core/systems.ts`) caught and logged an error from a defined system (`defineSystem`) and from a script hook, so the frame went on. An engine built-in (`defineBuiltinSystem`, first-party plugins' `registerEngineSystems`) ran bare: its error escaped `World.step` and `engine.step`, skipping every later system and phase. A built-in that throws usually throws on every frame (it reads the same bad state), so one stopped the game. 0397 already chose "the game keeps running" for scripts' ordering loops and refused engine loops only at definition time, where a test sees them; it said nothing about run-time errors.

Built-ins often throw because of game data, not engine bugs. The case found: a script writing `NaN` (or `Infinity`) through `InputDef.local` into a quantized input field. The codec's quantizer threw "out of range" for a non-finite value (and for one past ±2^51 steps), so `engine.NetInputTick` threw on every tick and the client's input never left. `InputDef.write`, `of()` and quantized RPC fields threw the same way. 0532's wave-19 fix had made replication read non-finite values as 0 at its own boundary (`readState`), but the quantizer itself still threw for every other caller.

## Decision

- **Engine systems are contained.** `Scheduler` runs each built-in through `runBuiltin`, in the frame and in prediction's re-simulation (`runPredicted`). An error is logged with `console.error` once per system and message (an `onceWarner`, 0555; the stack is included) and the frame goes on with the next system. A new message from the same system is logged again. Defined systems and script hooks keep their per-call log. Engine ordering loops still throw at definition (0397).
- **The codec owns "quantize a value, non-finite as 0".** In `recordCodec`, a quantized `f32` value that isn't finite counts as 0 steps, and a step count past ±(2^51 − 1) saturates there. `write`, `read` against a baseline, `coerceAt`/`coerce` and `sameAt` all use that one step count, so input streams, RPCs and replication agree and none of them throws for a game value. Full-precision `f32` fields still travel bit for bit (NaN included); `i32`/`u8` already coerce NaN to 0.
- Replication's `readState` keeps reading every non-finite field as 0 (quantized or not, 0532); it follows the same rule rather than restating the quantizer's.

## Alternatives considered

- **Keep built-ins throwing so engine bugs are loud** — one bad value from game data stops every frame, in an exported game too; tests still see the log, and a test that expects an error can spy `console.error`.
- **Log every frame** — a throwing built-in floods the console at 60 lines a second.
- **Refuse NaN at the write (`local` setter, `write`)** — `local` is a plain object view; a setter per field costs every write, and the throw lands in game code that only did arithmetic.
- **Zero non-finite full-precision fields in the codec too** — would change RPCs that send `Infinity` on purpose; only quantized fields could not encode it.

## Consequences

**Positive**
- A built-in that throws costs only itself; the rest of the frame and later frames run.
- A NaN or Infinity in a quantized input, RPC or replicated field travels as 0; a huge value saturates instead of throwing.

**Negative / costs**
- An engine bug that throws at run time shows as one console error, not a crash; a later frame may run on state the failed system left half-updated.
- Saturated values differ from what the game wrote (they could not have travelled anyway).

## Deprecates

The codec's "value … is out of range for quantize" `RangeError`: removed. Built-in system errors escaping `World.step`: removed.

## Open questions

None.

## References

- `src/engine/core/systems.ts` (`Scheduler.runBuiltin`), `src/engine/net/codec.ts` (`recordCodec`'s `stepCount`), `src/engine/net/replication/layout.ts` (`readState`).
- Tests: `src/engine/tests/systemErrors.test.ts`, `src/engine/tests/input.test.ts` ("sends a quantized field written as NaN or Infinity as 0"), `src/engine/tests/codec.test.ts`.

## As built

- Checked for other frame-loop throws from game NaN: audio parameters already refuse non-finite values with a warn-once (`parameterNumber`); 3D physics with NaN velocity and positions keeps stepping without an error (probed headless); tilemap and storage setters throw at the game's own call, which the script's hook handler contains.
