// The Crowds plugin's runtime half (ADR 0786 §4): the Crowd Component and the World service that runs crowds and
// writes the rows the renderer draws (`render/crowds/frames.ts`). `myco` exports its public parts (`./public.ts`).
// Runtime code: never imports from `src/editor/` or the plugin's `editor/` folder; never imports Babylon.
import type { RuntimePlugin } from "../../runtimeContext";
import { crowdsManifest } from "../manifest";
import { Crowd } from "./Crowd";
import { CROWDS_SERVICE, CROWDS_SYSTEM } from "./crowdService";

export * from "./public";

export const crowdsRuntimePlugin: RuntimePlugin = {
  manifest: crowdsManifest,
  activate(context) {
    context.registerComponents([Crowd]);
    context.registerWorldService(CROWDS_SERVICE);
    context.registerEngineSystems([CROWDS_SYSTEM]);
  },
};
