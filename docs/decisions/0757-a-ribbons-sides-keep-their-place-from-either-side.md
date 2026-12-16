# 0757. A ribbon's sides keep their place from either side of it

- **Status:** Proposed (built, awaiting acceptance); amended by 0773 (within 30 degrees of upright, side +1 is towards the camera's right)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0396 (amends: the across vector's sign)

## Context

ADR 0396 turns each vertex of a 3D ribbon to the camera in the vertex shader: the vertex moves along
`normalize(cross(tangent, toEye)) × halfWidth × side`. `buildRibbon` gives texture V = 0 to side −1 and V = 1 to
side +1. `cross(tangent, toEye)` changes sign when the camera crosses to the ribbon's other side, so the two sides swap
and the texture turns over. In the tech demo the bunting is one textured ribbon a line (`alignment: "view"`,
`tools/village.mjs`): from one side of the street its pennants hang down, from the other they point up.

## Decision

We will turn the across vector, once normalised, so that side +1 is towards world up, measured off the line's own
direction (`up − dir × dir.y`); for an upright line, where that is about zero, towards world +X. In both shaders
(`ribbonPlugin.ts`, WGSL and GLSL):

```
up = (0, 1, 0) − dir × dir.y;  if |up| < 1e-3: up = (1, 0, 0)
if dot(across, up) < 0: across = −across
```

The ribbon still faces the camera; only which edge is which stays put. Seen exactly from above or below a level line
the sign is undecided, as the ribbon is seen edge-on there anyway.

## Alternatives considered

- **Flip V in the fragment shader by the facing sign** — the same result for textures, but a width curve or colour
  across the ribbon would still swap sides.
- **Leave it to content (two-sided textures, `alignment: "local"`)** — local ribbons don't face the camera, and every
  textured view ribbon would need the workaround.
- **Unity's LineRenderer** has the same flip in `View` alignment; Unreal's ribbons keep a facing reference vector. We
  follow Unreal.

## Consequences

**Positive**
- Bunting, flags and arrows drawn on view-facing ribbons read the same from both sides.

**Negative / costs**
- Three more shader lines a vertex.
- A ribbon whose texture relied on the flip (none in the samples) now shows its other edge from one side.

## Deprecates

Nothing.

## Open questions

- A per-renderer reference vector (as Unreal's facing mode) if a line needs another "up" than world up.

## References

- `src/engine/render/babylon/ribbonPlugin.ts`; test in `src/engine/tests/babylonDecalsAndRibbons.test.ts`.
- `src/plugins/lines/runtime/ribbon.ts` (`buildRibbon`, side and V).
