# 0800. Occlusion keeps which groups can be hidden between frames

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-18
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0543, 0793, 0795, 0799

## Context

Each occlusion run walked every group and every member to find the groups that can be occludees (no member with
`occlusion: "none"`, one with bounds): about 0.66 ms of pointer chasing a frame in the Night City bench, for an answer
that changes only when a renderer, membership or a model load does. `MeshRenderer.occlusion` was a plain field, so a
write was not reported.

## Decision

1. **`MeshRenderer.occlusion` is a reporting accessor** (a write goes to `MeshRenderer._changes`, ADR 0793).
2. **The occlusion pass keeps a flag per group index**: worked out for every group when membership was rebuilt, a model
   load started or settled, or the change log fell behind; otherwise only for the groups whose renderers reported a
   change, and every frame for groups with other member types. A run reads the flags with this frame's hidden and
   culled groups.
3. **`OcclusionScene` gains `memberOf`**, the membership's own lookup.

## Consequences

- A/B at Ultra (six alternating rounds): frame 27.6 -> 27.3 ms.
- Occludees go to the worker in group index order rather than membership order; the answers map back by position as
  before.
