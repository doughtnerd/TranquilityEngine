/**
 * @internal What a renderer draws on (ADR 0827, `api-and-models.md` §2.5), opaque to everything but the host that made it.
 * On the web host it is the page's own `HTMLCanvasElement` or `OffscreenCanvas` under a brand: the same object, no wrapper
 * allocated per call. A native host fills it with its window. Only the host's conversion module
 * (`render/webSurface.ts`) turns one into a canvas or back; no other renderer-facing code names a canvas type
 * (`src/engine/tests/surfaceHandleGuard.test.ts`).
 */
declare const surfaceBrand: unique symbol;

export type SurfaceHandle = object & { readonly [surfaceBrand]: "SurfaceHandle" };
