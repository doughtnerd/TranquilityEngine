// The `sprites` builtin (ADR 0827 §2.3): `BabylonSprites` from the renderer's shared services, as the Sprites plugin
// built it. Loaded by `hostBuiltins.ts` on first need.
import { facade, type BuiltinMaker } from "./builtinFacade";
import { BabylonSprites } from "./sprites";

/** @internal */
export const make: BuiltinMaker<"sprites"> = ({ babylon: host }) =>
  facade(
    host,
    new BabylonSprites({
      scene: host.scene,
      pixelsPerUnit: () => host.settings.render.pixelsPerUnit,
      quads: host.quads, // a lone sprite's batch, and every sprite's place (ADR 0450)
      texture: (path, onReady) => host.materials.texture(path, "color", onReady && (() => onReady())),
      materials2D: host.materials2D,
      drawPolicy: () => host.policy().drawPolicy,
      warnOnce: (key, message) => host.warnOnce(key, message),
    }),
  );
