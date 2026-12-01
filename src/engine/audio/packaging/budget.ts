// ADR 0351 §8, given one owner by ADR 0643: the audio budgets' rules, which the export's `audio-report.json` and the
// Studio's Packages Report both apply. The static memory bound is the preload packages plus the largest other package
// (each as loaded); past a budget a build gets a warning in these words, never a failure (budgets are tripwires). Pure.
import type { AudioBudget } from "../encoding/types";

const MB = 1024 * 1024;

/** The static memory bound of `packages`: every preload package plus the largest other one. */
export function audioMemoryBound(packages: readonly { readonly preload: boolean; readonly memoryBytes: number }[]): number {
  let preload = 0, largest = 0;
  for (const p of packages) {
    if (p.preload) preload += p.memoryBytes;
    else largest = Math.max(largest, p.memoryBytes);
  }
  return preload + largest;
}

/** The warnings of `shipped` download and `memory` bytes against `platform`'s `budget`, and which budgets they pass. */
export function audioBudgetWarnings(platform: string, budget: AudioBudget, shipped: number, memory: number): { warnings: string[]; overDownload: boolean; overMemory: boolean } {
  const warnings: string[] = [];
  const overDownload = budget.downloadMB !== undefined && shipped > budget.downloadMB * MB;
  const overMemory = budget.memoryMB !== undefined && memory > budget.memoryMB * MB;
  if (overDownload) warnings.push(`audio download ${(shipped / MB).toFixed(1)} MB is over the ${platform} budget of ${budget.downloadMB} MB.`);
  if (overMemory) warnings.push(`audio memory ${(memory / MB).toFixed(1)} MB (preload packages plus the largest other package) is over the ${platform} budget of ${budget.memoryMB} MB.`);
  return { warnings, overDownload, overMemory };
}
