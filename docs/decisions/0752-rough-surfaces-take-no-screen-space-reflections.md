# 0752. Rough surfaces take no screen-space reflections

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-14
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0687

## Context

Screen-space reflections took 4.0 ms in the town. Babylon traces a ray of up to 128 steps for every pixel whose material reflects at all, however rough, then blurs the result widely.

It also looked wrong. The blur spread over whatever was drawn in front, so the bunting lost its colours against the houses, and dry cobbles shone as if wet.

## Decision

`ssrShaders.ts` changes Babylon's two shaders:

- **A roughness limit, as Unreal's:** none from a roughness of 0.6, fading in to full at 0.3. Rougher surfaces keep their reflection probe. HDRP's default is stricter (0.1).
- **Reflections that would make up under 2 % of a pixel aren't traced.** Stronger ones are lowered to meet that, so there's no edge.

## Alternatives considered

- **Trace at half resolution on Cinematic.** It would blur the sea's and the glass's reflections, which are the ones worth having.
- **A setting for the limit.** Unreal has one. It can be added when a project needs it.

## Consequences

**Positive**
- Harbour: 2.7 → 0.9 ms. Town: 4.0 → 2.8 ms.
- Bunting, walls and awnings keep their own colours.

**Negative / costs**
- **The town's paving looks dry.** For a damp square, lower the paving's roughness.
- Two more of Babylon's shaders to check on an upgrade. Importing the module throws if they no longer match.

## Deprecates

Nothing.

## Open questions

- The e2e specs haven't run on it.

## References

- Build log, "The town's GPU time" (2026-12-14).
