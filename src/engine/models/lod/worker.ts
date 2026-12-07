// The model import worker (ADR 0542 §1, ADR 0690 §2): a module Worker the editor spawns (`workerGenerator.ts`,
// `new Worker(new URL("./worker.ts", import.meta.url), { type: "module" })`) that runs `generateLods` or
// `lightmapUvsFor` on each mesh it is sent. meshoptimizer's wasm is embedded in its module; xatlas's is fetched beside
// `xatlas-wasm`'s module on first use.
import { serveImportGeneration, type LodPort } from "./workerGenerator";

serveImportGeneration(self as unknown as LodPort);
