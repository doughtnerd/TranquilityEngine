// The occlusion worker (ADR 0795): a module Worker the occlusion pass spawns
// (`new Worker(new URL("./occlusion.worker.ts", import.meta.url), { type: "module" })`). It loads its own occlusion core
// and runs each view's request, transferring the arrays back (`remote.ts`).
import { loadOcclusionCore } from "./core";
import { serveOcclusion, type OcclusionPort, type OcclusionReply, type OcclusionRequest } from "./remote";

serveOcclusion(self as unknown as OcclusionPort<OcclusionRequest, OcclusionReply>, loadOcclusionCore);
