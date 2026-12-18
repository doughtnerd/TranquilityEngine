# 0799. LOD groups report their changes; draw stamps read geometries by index

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-18
- **Deciders:** Chris Carlson
- **Supersedes:** — (amends 0793 §4: `LODGroup` settings are no longer read every steady frame; 0542's "levels edited in
  place are read" no longer holds)
- **Related:** 0542, 0735, 0737, 0793, 0798

## Context

After ADR 0798 a CPU profile of the Night City bench at Ultra put the visibility membership's steady-frame fill at about
1 ms, half of it re-reading every `LODGroup`'s explicit `levels` (and its other settings) because they were plain
fields that report nothing. The replayed draws' stamps (ADR 0737) spent about 0.5 ms listing each geometry's vertex
buffers with `for…in`, once a frame per geometry.

Unity applies an LOD group's levels when `LODGroup.SetLODs` is called (editing the array it returned changes nothing);
Unreal and Godot push component changes to the render side as they happen.

## Decision

1. **`LODGroup`'s fields are reporting accessors**, pushed to `LODGroup._changes` (a `ChangeLog` of 4,096) as
   `MeshRenderer`'s are. A steady frame of the visibility membership re-reads the groups that reported a write, and no
   others; a frame where the log fell behind reads every group, as before.
2. **Editing `levels` in place is no longer seen**: assign the list (`group.levels = [...]`), as Unity's `SetLODs`. The
   editor already assigns a new list.
3. **A geometry's stamp lists its vertex buffer kinds once per buffer object** and reads them by index after. A kind
   removed or replaced reads as a changed buffer; one added (`setVerticesBuffer`) marks its meshes' defines dirty, which
   no replayed or kept draw passes. A mesh's stamp keeps its geometry's stamp while its geometry stays (no lookup a
   frame), and a reflection's spherical polynomial is read without making an array.

## Consequences

- A/B at Ultra (six alternating rounds): frame 29.8 -> 29.3 ms (this machine ran slower that hour; the earlier A/B of
  ADR 0798 read 28.7 for the same control).
- A script that edits `levels` in place must assign it to take effect.
