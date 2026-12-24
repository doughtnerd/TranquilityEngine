// The night-city bench's seam station (ADR 0827 proof stage, the seam check): with `?bench=path&station=seam` it is
// registered and empty. It reports "not implemented" and does nothing else, so a run of `--station seam` ends with a report
// instead of waiting for one. The seam check's task fills this file; the runner (tools/render-core-proof/run.mjs) and the
// flags (benchFlags.ts) already accept the station, and `shadows=vsm|cascades` is its fixed setting for both sides.
//
// Public `myco` API and the browser's own only.
import { PresentationSystemGroup, system, updateAfter, updateInGroup, type ISystem } from "myco";
import { REPORT_PREFIX } from "./benchReport";
import { readBenchFlags, type BenchFlags } from "./benchFlags";

const flags: BenchFlags | null = typeof location === "undefined" ? null : readBenchFlags(location.search);

@system("nightcity.SeamStation")
@updateInGroup(PresentationSystemGroup)
@updateAfter("engine.LateUpdateScripts")
export class SeamStationSystem implements ISystem {
  private reported = false;

  onUpdate(): void {
    if (this.reported || flags?.station !== "seam") return;
    this.reported = true;
    const json = JSON.stringify({ version: 1, bench: "seam", implemented: false, reason: "the seam station is not implemented yet" });
    console.log(`${REPORT_PREFIX} ${json}`);
    if (!flags.post) return;
    fetch("/nightcity-bench/report", { method: "POST", headers: { "Content-Type": "application/json" }, body: json }).catch((err: unknown) => console.warn("[nightcity-bench] couldn't send the report to the server:", err));
  }
}
