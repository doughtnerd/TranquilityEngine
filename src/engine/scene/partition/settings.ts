/**
 * A scene's `partition` settings read leniently (ADR 0786 §1.1; 0279, 0306): a bad value falls back to its default
 * with one problem line, a value out of range is clamped with one, nothing throws. Renderer-free. Internal: not public
 * API.
 */
import { LenientReader, isRecord } from "../../core/lenientRead";
import { DEFAULT_PARTITION, MAX_LEVELS, type PartitionSettings } from "./types";

/** The largest cell, metres (a level-0 cell wider than this is almost surely a typo). */
export const MAX_CELL_SIZE = 16384;

/**
 * The settings in `raw` (a scene's `partition` value): null when the scene has none (`undefined` or `null`); otherwise
 * every field read with its default from `DEFAULT_PARTITION`. `activateRange` is kept within `loadRange` (a cell can't
 * activate before it loads). Problems are appended to `problems`, each under `partition.<field>`.
 */
export function readPartitionSettings(raw: unknown, problems: string[]): PartitionSettings | null {
  if (raw === undefined || raw === null) return null;
  const r = new LenientReader(problems);
  if (!isRecord(raw)) {
    r.problem("partition", "must be an object; the scene isn't partitioned");
    return null;
  }
  const d = DEFAULT_PARTITION;
  const cellSize = r.num(raw.cellSize, "partition.cellSize", d.cellSize, 1, MAX_CELL_SIZE, { ranged: true, unit: "metres" });
  const loadRange = r.num(raw.loadRange, "partition.loadRange", d.loadRange, 0, Infinity, { unit: "metres" });
  let activateRange = r.num(raw.activateRange, "partition.activateRange", d.activateRange, 0, Infinity, { unit: "metres" });
  if (activateRange > loadRange) {
    r.problem("partition.activateRange", `is past loadRange (${loadRange}); clamped to it`);
    activateRange = loadRange;
  }
  const levels = r.int(raw.levels, "partition.levels", d.levels, 1, MAX_LEVELS, { whole: true, ranged: true });
  const origin = readOrigin(raw.physicsOrigin, r);
  return {
    enabled: r.bool(raw.enabled, "partition.enabled", d.enabled),
    cellSize,
    loadRange,
    activateRange,
    levels,
    is2D: r.bool(raw.is2D, "partition.is2D", d.is2D),
    physicsOrigin: origin,
    hlod: r.strOrNull(raw.hlod, "partition.hlod", d.hlod),
  };
}

function readOrigin(raw: unknown, r: LenientReader): readonly [number, number, number] {
  if (raw === undefined) return DEFAULT_PARTITION.physicsOrigin;
  if (!Array.isArray(raw) || raw.length !== 3) {
    r.problem("partition.physicsOrigin", "must be three numbers [x, y, z]; using [0, 0, 0]");
    return DEFAULT_PARTITION.physicsOrigin;
  }
  return [r.num(raw[0], "partition.physicsOrigin[0]", 0), r.num(raw[1], "partition.physicsOrigin[1]", 0), r.num(raw[2], "partition.physicsOrigin[2]", 0)];
}

/** The settings as a scene file writes them: only fields that differ from the defaults, `enabled` always. */
export function writePartitionSettings(s: PartitionSettings): Record<string, unknown> {
  const d = DEFAULT_PARTITION;
  const out: Record<string, unknown> = { enabled: s.enabled };
  if (s.cellSize !== d.cellSize) out.cellSize = s.cellSize;
  if (s.loadRange !== d.loadRange) out.loadRange = s.loadRange;
  if (s.activateRange !== d.activateRange) out.activateRange = s.activateRange;
  if (s.levels !== d.levels) out.levels = s.levels;
  if (s.is2D !== d.is2D) out.is2D = s.is2D;
  if (s.physicsOrigin.some((v, i) => v !== d.physicsOrigin[i])) out.physicsOrigin = [...s.physicsOrigin];
  if (s.hlod !== d.hlod) out.hlod = s.hlod;
  return out;
}
