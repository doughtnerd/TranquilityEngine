// The cell loader worker (ADR 0786 §1.5 step 3, T13): a module Worker the partition's cell loader spawns
// (`new Worker(new URL("./cellLoader.worker.ts", import.meta.url), { type: "module" })`). It range-reads cell entries
// from `cells.mycocells`, inflates and checks them into pooled buffers and transfers them back (`cellLoaderCore.ts`).
import { serveCellLoader, type CellWorkerPort, type CellWorkerReply, type CellWorkerRequest } from "./cellLoaderCore";
import { fetchRange } from "./fetchRange";

serveCellLoader(self as unknown as CellWorkerPort<CellWorkerRequest, CellWorkerReply>, fetchRange);
