# 0594. The mix model refuses send feedback loops

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0097, 0171, 0344, 0345, 0350

## Context

ADR 0344 made returns buses of the core's section: a return's `output` is its parent, and a bus's sends feed returns. Nothing stopped a loop. A return could output into the bus that sends to it, or into a bus under it, or through a chain of returns (`A → RA → B → RB → A`). Neither `parseAudioProject`, the live ops (`setSend`, `setReturn`, the old section's `moveBus`) nor the Studio's edits (`addSend`, `setReturnOutput`, re-route) refused it.

The audio core survives a loop but plays it as feedback. `bus_order::rerun` adds a `bus → return` order edge per send, and a send whose edge would close a cycle feeds the return's **next** quantum (`bus_sends.rs`). The loop becomes a 128-frame recirculating delay: a comb at the quantum rate, which grows without bound once the loop's gain passes unity. A send can reach +12 dB, so a few edits are enough to overload the mix. Nothing reports it.

## Decision

We will treat a loop through sends as invalid mix data, with one rule module that owns it: `engine/audio/project/sendLoops.ts`.

- `RouteNode { name, parent, sends? }` is the shape the rule reads. `projectRoutes(p)` gives the mix model's nodes: buses, then returns with `output` as the parent. The old section shape is already a list of nodes, because returns are buses there.
- `routeLoop(nodes)` returns the first loop found depth first, in node order (`["SFX", "Rev", "Steps", "SFX"]`), or null. `routeLoopText(loop)` is the refusal text. `projectLoopRefusal(p)` combines the two for an `AudioProject`. `closingSend(nodes, loop)` is the last send along the loop.
- **Parse:** `parseAudioProject` drops each loop's closing send and reports a problem: `buses "SFX".sends: the send to "Rev" makes a feedback loop (SFX → Rev → Steps → SFX); dropped.`
- **Live ops:** `projectOpRefusal` refuses a `setSend` with a level, and a `setReturn` (create, replace or rename), when the result would loop. `opRefusal` refuses a `moveBus` that would loop.
- **Studio:** `addSend`, `setReturnOutput` and `whyNotReroute`/`reroute` refuse a loop. The Sends section's Add send menu shows a looping return as disabled, with the refusal text as its note.

A bus sending to itself is not a loop for this rule: the core already ignores such a send, and the parse never produces one, because a send must name a return.

## Alternatives considered

- **Let the core keep its next-quantum feedback** — this is the current behaviour. It is a useful safety net for the core, but as authored sound it is a hazard: silent until the gain is high, then a runaway.
- **Mute the looping send at run time and warn** — the bad data would stay in `audio.json` and every backend would need its own copy of the rule.

## Consequences

**Positive**
- One rule, at the owner of the bus graph, with every edit path using it. A file that loops loads without the loop, and the problem says which send was dropped.

**Negative / costs**
- A hand-edited file that loops loses one send on load. This is behaviour changed on purpose.

**Other change in this record's wave:** the Studio playlists' touch write (`writeAutomation`) now holds the old value just before the written range whenever keys exist before it. Until now it held the start only when no keys came after. The owner spec says writing seeds "start/end at the previous value", and the doc comment already said both ends are held. Each hold key is now added only where it fits before the next old key. Before this, a key just past the range could land the end hold after that key, which unsorted the curve.

## Deprecates

Nothing.

## Open questions

None.

## References

`native/audio/crates/audio-core/src/bus_sends.rs` (the next-quantum rule), `bus_order.rs`; tests: `project/format.test.ts`, `projectOps.test.ts`, `studio/screens/mixer/mixerModels.test.ts`, `studio/screens/playlists/sequence/sequenceEdits.test.ts`.
