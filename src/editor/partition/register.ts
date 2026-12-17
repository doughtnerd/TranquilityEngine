// World partition in the editor (ADR 0786 §1.8, §2.5; T26, T30): registers, as Core (not a plugin), the World
// Partition panel, the Profiler's World Partition table (Play Stats) and the partition's debug views. `corePanels.ts`
// calls it at start-up.
import { playStatsTables } from "../contributions";
import { partitionStatsOf } from "../../engine/scene/partition/runtime";
import { partitionStatsRows } from "../../engine/scene/partition/stats";

/** Register the editor's World Partition contributions. Returns a function that removes them again. */
export function registerPartitionEditor(): () => void {
  const undo = [
    playStatsTables.register({
      id: "myco.partition.stats",
      title: "World Partition",
      rows: (world) => {
        const stats = partitionStatsOf(world);
        return stats ? partitionStatsRows(stats) : null;
      },
    }),
  ];
  return () => undo.forEach((u) => u());
}
