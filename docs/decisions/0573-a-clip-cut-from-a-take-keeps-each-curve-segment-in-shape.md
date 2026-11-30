# 0573. A clip cut from a take keeps each curve segment in shape

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0346, 0371, 0451

## Context

A model's clips are cut from its takes by the sidecar's `from`/`to` (ADR 0371, `import/clips.ts`). Linear key lists were
cut exactly, but engine curves (`core/curve.ts`) were not: the cut put a plain key at each end and kept the keys between.
Every segment the cut crossed lost its shape. A Bézier segment (what a glTF `CUBICSPLINE` node, morph or pointer channel
imports as) became linear from the start key to the next one, and the segment into the end key used a flat handle. A
smooth or ease segment ran its shape over a shorter span. A cut exactly at a key also dropped that key's handles. A Bézier
last key's out-handle bent the hold added after it. So a cut clip sampled other values than the take did at the same time.

The wave 18 review also found two copies of the same knowledge in the area. The root-motion reader and writer were
written twice (`animSource.ts`, `import/clips.ts`). The `myco.skel@1` writer (`import/skeletonBinary.ts`) had its own
container and string-table code beside `binaryWriter.ts`, and the profile encoder had its own byte packing.

## Decision

We will cut curves without changing what they evaluate to.

- `core/curve.ts` gains `curveSegmentCubic(a, b)`: any segment but a step as one cubic Bézier in absolute coordinates.
  It gives the Bézier segment's own (clamped) control points, and smooth, ease-in, ease-out and linear exactly (each is a
  cubic in x). The Bézier clamp rule stays in one place.
- `import/cutTrack.ts` (split out of `clips.ts`, which keeps the sidecar section and `clipsFromTakes`) owns cutting a
  track: `cutTrack(track, from, to)`. A cut inside a curve segment splits the cubic by de Casteljau at the cut's
  parameter (found by the evaluator's bisection). The kept piece's first or last key becomes a Bézier key with the
  piece's handle, and the key across the segment gets the in-handle the piece needs. A key that isn't Bézier takes it as
  the flat default handle when it is one; otherwise it becomes Bézier, with its own segment redrawn as its cubic. A cut
  exactly at a key keeps that key and its handles. Past a Bézier last key the hold stays flat. Step and linear segments
  are cut as before.
- `animSource.ts` exports `readRootMotion(r, raw, where)` and `rootMotionToJson(rm)`, and the sidecar uses them.
  `encodeSkeleton` writes through `writeContainer` and `encodeStringTable`, and `encodeSkeletonProfile` through
  `ByteWriter`, with the same bytes (checked against the old writers).

## Alternatives considered

- **Resample the boundary segments into dense linear keys.** This is still inexact, and it adds keys to every cut clip.
- **Turn the whole cut curve into Bézier keys.** A step segment can't be drawn as a cubic, and the untouched segments
  would be rewritten for no reason.

## Consequences

**Positive**
- A clip cut from a take samples what the take did, for every curve shape the import makes (linear, step, Bézier).
  Hand-made smooth and ease curves are kept too.
- The root-motion format, the container writer and the Bézier clamp rule each have one owner.

**Negative / costs**
- A behaviour change on purpose: cut clips' curve keys change (Bézier keys at the cut ends, adjusted handles on the
  keys beside them). Compiled clips get new content keys, so the editor's cache recompiles them once.
- One case is still approximate. An ease-in or Bézier segment can be cut inside, with a far key that isn't Bézier and
  needs a handle other than the flat default. If that key leads into a step segment (directly or through linear keys),
  the handle can't be handed on, and that one segment bends a little differently. Imported curves never have this
  case: their keys are all Bézier or none are.

## Deprecates

The private `cutKeys`/`cutCurve`/`cutTrack` in `import/clips.ts` (moved and fixed), the second root-motion reader and
writer, and `skeletonBinary.ts`'s own container and string-table code (removed).

## As built

- Also fixed in the review: an imported node-visibility channel (`KHR_node_visibility`) that is visible at a first key
  after 0 is now visible from 0, because glTF holds the first key's value before it (`import/channels.ts`).
- The rest of `engine/animation/` was reviewed with no change needed. The graph format round-trips, the compiler passes,
  the binary header reader, key sampling and frames, the raw clip writer, the space maps, skin weights and the parents-first
  skeleton order all held. Each file is under 700 lines with one job.

## References

- `src/engine/animation/import/cutTrack.ts`, `src/engine/core/curve.ts` (`curveSegmentCubic`)
- Tests: `import/clips.test.ts` ("cutting curves"), `import/channels.test.ts`
