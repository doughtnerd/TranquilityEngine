# 0566. The material library and take replay are composed from focused parts

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0049, 0054, 0107, 0110, 0127, 0348, 0355, 0371, 0386, 0563

## Context

- `engine/render/babylon/materialLibrary.ts` (866 lines, 20 imports) did seven jobs in one class: texture loading and
  sampling, asset builds and sprite graphs, the graph/fog/stamp/clone bookkeeping of every material it made, script
  Materials (shared in place, instance copies), a renderer's override and slot copies, probe copies, and the slot
  resolution over them. The rule for "a copy taken before its base's textures loaded follows them" was written twice,
  differently, and missing from slot copies; slot copies were also made and freed a third way (`clone` and
  `dispose(false, true)`).
- `studio/runtime/takeReplay.ts` (866 lines) held the port types, the take's per-instance index and seek state, pose
  interpolation, instance state and part-way starts, lines and says with pick comparison, the clock and dispatch, and the
  Studio runtime adapter. The recorder's pose rate (`POSE_INTERVAL`, 1/30 s) was copied as `POSE_FRAME`, and the
  listener's emitter id as a bare `0` beside `LISTENER_EMITTER`.

## Decision

`BabylonMaterialLibrary` keeps its interface and composes, each part handed what it needs:

- `materialTextures.ts` `MaterialTextures`: `texture`, `load`, `loaded`, `loading`, `settled`, `graphLoader`; says
  `renderTextureGone(image)` when a borrowed render texture is replaced.
- `materialCopies.ts` `MaterialCopies`: `graph`/`register`/`graphCopy`/`graphOf`, `fogless`/`markFogless`/`inheritFog`,
  `stamp`/`bump`, `clone`, `hold(base, name, properties?)` → `HeldCopy` and `release`/`free`. Every copy is made and freed
  here.
- `copyTextures.ts` `CopyTextures`: a copy's `texture` value (`apply`, `ownsTexture`, `asksFor`) and the one `follow`
  rule: a copy lacking a texture its base has since loaded takes it (the normal map always, the colour texture unless the
  copy has a `texture` value of its own); a texture the copy has is kept (a slot's live transform moves its own copy).
- `assetMaterials.ts` `AssetMaterials`: `get`, `resolved`, `rebuild`, `rebuildUsing`, `spriteGraph` (and `SpriteGraph`).
- `scriptMaterials.ts` `ScriptMaterials`: `applyShared`, `instance`, sync, `dropUsing`.
- `rendererCopies.ts` `RendererCopies`: `material(r, base)`, `slotAdjust`, `release`, `dropUsing`.
- `probeCopies.ts` `ProbeCopies`: `copy(base, hit)`, sync.

`TakeReplay` keeps its interface (the clock, request routing, the mix) and composes `takeIndex.ts` `TakeIndex`
(per-instance plays, releases and handle requests, `mixBuses`/`hasSnapshots`/`hasMaster`, `stateAt(t)` →
`SeekState`), `takePoses.ts` `TakePoses.at`, `replayInstance.ts` (`Live`, `liveOf`, `handleOp`, `startLive`) and
`replayDialogue.ts` `ReplayDialogue` (lines, says, `pickDifferences`). The port types move to `replayTarget.ts`, the
Studio adapter (`studioReplayTarget`, `ReplayWorld`, `performanceClock`) to `studioReplayTarget.ts`. The take format
names `TAKE_POSE_INTERVAL` (`engine/audio/take/types.ts`); the recorder and replay both read it.

## Alternatives considered

- **Re-export the moved replay types from `takeReplay.ts`** — keeps import lines unchanged, but leaves two homes for
  one name; the seven importers were updated instead.
- **Move the mix (`mix`, `mixAt`) out of `TakeReplay`** — a real job, but ADR 0563's snapshot-kind naming touches those
  lines in parallel; it stays until that lands.

## Consequences

**Positive**
- `materialLibrary.ts` 866 → 334 lines (26 → 27 imports, most now its own parts); the seven parts are 58–184 lines
  with 5–15 imports each. `takeReplay.ts` 866 → 482 lines (5 → 8 imports, 5 of them its own parts); its parts are
  59–116 lines with 1–3 imports.
- Bug fixed: a script Material instance with `texture` set to "" (none) took the asset's colour texture once it loaded
  (`materialLibrary.test.ts`, failing before).
- Bug fixed: an instance with its own `texture` never took its asset's normal map that loaded after it was copied
  (failing before).
- Bug fixed: a slot override's copy (ADR 0371) never took its base's textures that loaded after it was made; its
  release no longer force-disposes textures it was given (failing before).
- Bug fixed: a shared Material taking back a `texture` value of "" left the asset without its own texture; the asset is
  rebuilt as for any taken-back texture (failing before).
- Bug fixed: muting or unmuting a lane restarted every instance of other lanes whose sound had ended on its own (the
  take records no stop for that); only silenced or refused instances start again (`takeReplay.test.ts`, failing before).

- On purpose: renderer and instance copies no longer swap the texture Babylon's clone gave them for the base's own
  each draw (the same image); they take the base's only for a texture they lack.

**Negative / costs**
- More files to open for one material path; the library's header lists which part owns what.

## Deprecates

`materialLibrary.ts`'s `SpriteGraph` export (now `assetMaterials.ts`); `takeReplay.ts`'s port types, `ReplayWorld`,
`studioReplayTarget`, `performanceClock` and `PickDifference` exports (moved, importers updated).

## Open questions

- Copies follow only the base's colour texture and normal map, not the other maps (`MATERIAL_MAPS_LIST`) a built-in
  material loads later.
- Move `mix`/`mixAt` into their own part once the snapshot-start kinds are named in the take format.

## References

- As built: `src/engine/render/babylon/materialLibrary.ts` and its parts; `src/studio/runtime/takeReplay.ts` and its
  parts.
