# 0492. One shared material look cache

- **Status:** Accepted
- **Date:** 2026-11-28
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0127, 0395, 0396

## Context

Decal batches (`render/babylon/decals.ts`) and dynamic meshes (`render/babylon/dynamicMeshes.ts`) each kept a cache of
shared material looks with the same logic: a reference count per key; a copy of a material asset (never the asset),
or no material while assets load, and a warning once nothing is loading; otherwise a built-in PBR material
(non-metallic, rough, alpha from its texture) whose texture is applied when it loads, guarded by a `gone` flag after
disposal.

They had drifted on a look that wasn't ready. Dynamic meshes re-checked readiness on later builds with
`material.isReady() !== false && textureReady`. Decals did nothing once a material existed. The dynamic meshes' check
was in effect dead: a PBR material's `isReady()` with no mesh is always false (`PushMaterial`), and only the built-in
material is ever unready.

## Decision

We will keep one cache in `src/engine/render/babylon/sharedLooks.ts`:

```ts
class SharedLooks<K extends string = string> {
  constructor(deps: { scene; materials: BabylonMaterialLibrary; warnOnce(key, message) })
  acquire(key: K, recipe: LookRecipe): SharedLook   // { material | null, ready }; one more user; built now
  refresh(key: K): void                             // retry the asset, or finish the texture
  release(key: K): void                             // the last user frees the material
  dispose(): void
}
interface LookRecipe { asset; texture; name; missing: { key; message }; adapt(copy); configure(builtIn) }
```

The rule for an unready look: `refresh` retries a look with no material. For a built-in material still waiting on its
texture, it takes the texture once the library has loaded it (`loadedTexture`), as the load callback would. Each
backend gives the recipe its names, warning, `adapt` (decal plugin; ribbon plugin and two sides) and `configure`.

## Consequences

**Positive**
- One cache. Decals now also pick up a texture that loaded without the callback reaching them. Dynamic meshes take it
  on instead of relying on `isReady()`, which never passed.

**Negative / costs**
- Material names, warnings and settings are unchanged. The only behaviour change is the readiness rule above.

## Deprecates

Removed: both private `SharedLook` caches (`acquire`/`build`/`release` bodies) and `dynamicMeshes.ts`'s `textureReady`.
The backends' `build` calls become `refresh(key)`.

## As built

- `src/engine/render/babylon/sharedLooks.ts`; `BabylonDecals` and `BabylonDynamicMeshes` own one each.
- Test: `babylonDecalsAndRibbons.test.ts`.
