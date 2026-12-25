// The `sky` builtin (ADR 0827 §2.3): `BabylonSky` (the procedural sky, drawn behind every camera, baked for lighting and
// driving the sun, ADR 0112) over the renderer's scene and lighting rig, with the World's live sky control the plugin
// passes (`SkyBuiltinOptions.liveSky`). Loaded by `hostBuiltins.ts` on first need.
import { facade, type BuiltinMaker } from "./builtinFacade";
import { BabylonSky } from "./sky/BabylonSky";

/** @internal */
export const make: BuiltinMaker<"sky"> = ({ babylon: host }, options) => facade(host, new BabylonSky(host.scene, host.lighting, options.liveSky));
