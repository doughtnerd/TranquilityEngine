# Render program: decision log

## Summary for the owner

- **Needs you:** nothing yet.
- **Biggest calls so far:** D1–D3 below.

## Decisions

1. **D1. ADR 0779 accepted by the coordinator** (2026-12-16), under the owner's "build it all … I trust you to make
   decisions".
   - *Why:* it is the frame's foundation; every later milestone adds passes to it.
   - *Revert:* set ADR 0779 back to Proposed.
2. **D2. Godot 4 Forward+ is the reference for frame structure; Unreal's papers and docs for the Unreal-class systems
   (M3–M6).**
   - *Why:* Godot is MIT, so its code can be read and ported. Unreal's source is under Epic's EULA, so it is used for
     ideas only.
   - *Revert:* n/a.
3. **D3. Program order: queues, then upscaling and the benchmark, then GPU-driven geometry, virtual shadow maps, many
   lights, dynamic GI, the HDRP gaps, world scale.**
   - *Why:* upscaling and GPU culling buy the frame time that everything after them spends.
   - *Revert:* reorder the plan's table.
