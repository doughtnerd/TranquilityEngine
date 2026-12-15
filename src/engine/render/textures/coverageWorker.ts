// The coverage mip worker (ADR 0760 §1): a module Worker (`coverageBuilder.ts` starts it with
// `new Worker(new URL("./coverageWorker.ts", import.meta.url), { type: "module" })`) that decodes each image it is sent
// and builds its coverage-preserving levels.
import { serveCoverage, type CoveragePort } from "./coverageBuilder";

serveCoverage(self as unknown as CoveragePort);
