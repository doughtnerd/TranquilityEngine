# 0804. GI updates what was read

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-18
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0784 §4–§5's schedules; 0802's blocks stand)
- **Related:** 0784, 0802, 0803

## Context

GI's voxel lighting relit every face of its four clipmaps on a fixed rotation (every 4, 8, 16 and 32 frames) and its
world probes traced on a rotation of 4,096 a frame, whether or not anything read them. Most of that light is never
read: the back of a building, the street behind the camera, the inside of a block. Lumen updates its surface cache and
traces its radiance cache probes from GPU feedback, so only what rays and pixels read is kept current
(`r.LumenScene.SurfaceCache.Feedback`; the world radiance cache traces the probes screen probes asked for). The owner
accepts light a few frames old where it was not being read (2026-12-18).

## Decision

1. **Stamps.** A buffer holds, for every world probe slot and every lighting voxel (toroidal, its six faces together),
   the frame it was last read, as frame + 1 (0: never). A reader stamps what it reads (a store only when it differs).
2. **Who stamps.** The screen-probe and reflection rays (the voxels a field hit reads, the probes a ray's end reads),
   the gather's fallback to the world probes, and the things in use themselves: a voxel in use stamps the probes its
   bounce reads, a probe in use stamps the voxels its rays hit. Something updated only to keep it from going stale
   stamps nothing, so the set in use is what the view reaches.
3. **In use** is read within the last 64 frames (`giStampRecent`). A voxel in use relights at its clipmap's rate, as
   before; one not in use relights on one turn in 8 (`giUnreadTurn`, spread over its blocks), its light kept between.
   A probe in use traces on the rotation, as before; one not in use is traced once its light is 128 frames old. The
   probe volumes' readers (fog, blended draws, planar views) stamp nothing, so the two nearest probe clipmaps always
   count as in use.
4. Two counters: faces and probes skipped.

## Consequences

- Night City (Ultra, 1920 × 1080): about 89 % of the faces whose turn comes are not in use. Voxel lighting 1.2 ->
  0.85 ms, world-probe trace 1.75 -> 1.22 ms; the frame 25.7 -> 24.9 ms. Screenshots match the control.
- What comes into view after a while unread shows its old light until its next turn: at most a clipmap's period
  (4 frames near the camera) for voxels, one rotation (16 frames) for probes in the far clipmaps.
- The stamps cost 4 bytes a voxel and a probe (4.5 MB at Ultra).
- Open: the probe volumes' readers could stamp probes as Lumen's translucency volume does, so the two near probe
  clipmaps need not always count as in use.
