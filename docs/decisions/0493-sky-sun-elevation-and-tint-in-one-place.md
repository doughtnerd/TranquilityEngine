# 0493. Sky sun elevation and tint in one place

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0112

## Context

The sun's elevation and its tint through the atmosphere were worked out twice. The scene light (`sky/skyMath.ts`
`skyLight`) and the sky shader's uniforms (`render/babylon/sky/skyUniforms.ts` `packSkyUniforms`) each computed
`asin(dir.y)` in degrees, the transmittance at that elevation over the zenith's, and for gradient skies the warmth
`1 - smoothstep(0, 20, el)` giving `[1, 1 - 0.3w, 1 - 0.6w]`. Each also had its own private `smoothstep`.

## Decision

We will export these from `skyMath.ts`; the uniforms import them:

```ts
sunElevation(dir): number            // degrees above the horizon, asin of the clamped y
sunTint(sky, elevation): Vec3        // per channel, relative to the noon sun
smoothstep(a, b, x): number          // clamped Hermite, as the sky shader's
```

`skyLight` uses the same private `sunThrough(sky, el)`, which gives the tint and the brightness against noon. The
uniforms' sun disc tint is `disc[i] * sunTint[i]`.

## Consequences

**Positive**
- The scene light and the drawn sun can't disagree on elevation or tint.

**Negative / costs**
- The uniforms' elevation was `asin * 180 / PI`. It is now skyMath's `asin / (PI / 180)`, which differs in the last bit
  of a double for about a quarter of inputs. No difference survives the Float32Array the uniforms are packed into (a
  million samples). Everything else is bit-identical.

## Deprecates

Removed: the uniforms' private `smoothstep`, elevation and tint code.

## As built

- `src/engine/sky/skyMath.ts`, `src/engine/render/babylon/sky/skyUniforms.ts`.
- Test: `skyMath.test.ts` covers `sunElevation` and `sunTint`.
