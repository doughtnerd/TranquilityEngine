// The `probeVolumes` builtin (ADR 0827 §2.3): `BabylonProbeVolumes` (light probe volumes, ADR 0687 §1) from the renderer's
// scene, as the Environment plugin built it. Loaded by `hostBuiltins.ts` on first need.
import { facade, type BuiltinMaker } from "./builtinFacade";
import { BabylonProbeVolumes } from "./probeVolumes";

/** @internal */
export const make: BuiltinMaker<"probeVolumes"> = ({ babylon: host }) => facade(host, new BabylonProbeVolumes(host.scene, (key, message) => host.warnOnce(key, message)));
