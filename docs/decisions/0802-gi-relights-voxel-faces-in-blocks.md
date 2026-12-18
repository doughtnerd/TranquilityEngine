# 0802. GI relights its voxel faces in blocks of neighbours

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-18
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0784 §4's face schedule; 0792's periods are unchanged)
- **Related:** 0784, 0792

## Context

`voxelLight` relights a `1 / period` share of each clipmap's faces a frame. It took every `period`-th face, so a
workgroup's 64 faces lay `period` faces apart and their sun and light shadow rays read scattered bricks of the field. At
Ultra in the Night City bench it cost 1.5 ms of GPU time. The owner's rule for this work: no change to the image.

## Decision

A clipmap relights every `period`-th block of `GI_RELIGHT_BLOCK` (4,096) neighbouring faces from its phase: one
64 × 64 slice of a face direction at Ultra's size. Each face still relights once a period, with the same lighting and the
same random picks (they hash the face's word and the frame).

## Consequences

- `voxelLight` 1.51 -> 1.26 ms at Ultra (per-pass timestamps, repeated runs).
- Which faces are freshest in a frame is a set of slices rather than a scatter; with static lights the converged result
  is the same, and a moving light's bounce updates at the same rate.
- Tried and not taken: 16³ brick-shaped blocks (1.23 ms, needs clipmap sizes divisible by 16, not worth the indexing);
  64-face blocks (1.36 ms).
