# 0718. World-space UI is drawn unlit at the inverse of the view's exposure

- **Status:** Accepted, amended by [0777](0777-world-canvases-draw-with-a-depth-bias-in-depth-steps.md) (the canvas material draws with a depth bias in depth steps)
- **Date:** 2026-12-11
- **Deciders:** Chris Carlson
- **Related:** 0076, 0080, 0126, 0423, 0686, 0707

## Context

The tech demo's station plaques (world-space `UIView`s) drew as blank, glowing white panels at High and pale cream at
Low; the text never showed. Their GUI textures were right: brass plates with dark text.

A world canvas drew with Babylon GUI's own material, a StandardMaterial lit only by its emissive texture. Its shader
clamps that colour to 1 and converts it from gamma to linear at the end. The scene is lit in physical units (ADR 0686),
where the tour's adapted EV100 is about 14.7 outdoors, so 1 is far too dim to see; but the height fog (ADR 0126) is
added to a standard material before that conversion, so the fog's light, in nits, was raised to the power 2.2 along
with the panel, and came out white. Lowering the canvas's brightness only exposed the same clamp: a canvas can't be
seen at all in a scene lit in physical units.

HDRP gives emissive surfaces an exposure weight, and world-space UI is drawn with a weight of 0 so it keeps its look at
any exposure; Unreal's widget components are drawn with their exposure compensated.

## Decision

1. A world canvas draws with an unlit PBR material: colour and alpha from its GUI texture, blended, not culled. The
   warm-up's canvas plane uses the same material, so it compiles what canvases draw with.
2. Its colour is multiplied by `1 / exposure`, where `exposure` is what the main view's finish pass multiplies
   scene-linear colour by before tone mapping (its fixed exposure, or its compensation over the adapted EV), so a
   texture colour lands after exposure where it was authored. White (1) is `PAPER_WHITE` after exposure.
3. The exposure reaches the UI through the feature host (`BabylonFeatureHost.exposure()`, the UI host's `exposure()`,
   `BabylonUIOptions.exposure`), from `BabylonFrame.exposureScale(camera)`. Automatic exposure's adapted EV100 is read
   back from its 1×1 result one read at a time, a frame or two late (`BabylonAutoExposure.meteredEv()`). While it's
   unknown (the first frames, a view not drawn) the canvas keeps its last brightness.

## Consequences

- The plaques read as brass with dark text at every tier, outdoors and in.
- The canvas follows the exposure a frame or two late; after a camera cut, which jumps the exposure, it can be too
  bright or dark for those frames.
- Where adaptation runs without compute shaders (WebGL2), the adapted EV isn't read back, and canvases keep the
  brightness of the fixed exposure they last saw.
- World canvases now get the fog, TAA and the PBR fixes that every PBR material gets.
- Every view draws world canvases at the main view's exposure; a render-texture camera with a different exposure sees
  them too bright or too dark.
- Standard materials still get height fog before their conversion to linear (ADR 0126); world canvases no longer use
  one.

## Alternatives considered

- **Sampling the exposure texture in the canvas shader:** no lag, but a material plugin in both shader languages, and
  a per-camera binding of a texture the frame graph owns (WebGL2) or doesn't (WebGPU).
- **A fixed brightness for canvases:** right in one place only; the tour's exposure spans about eight stops between the
  quay and the tavern.
- **Lighting the canvas like a surface:** a sign then needs a light to be read, and its text loses contrast in shadow.
