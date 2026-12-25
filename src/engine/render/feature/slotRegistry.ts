/**
 * @internal The backend-neutral half of the slot registry (ADR 0827 §6.2, §6.3): the composer's lint and the ordered
 * store of registered contributions. A backend's `SlotRegistry` keeps one and composes what it lists (the Babylon
 * adapter: `render/babylon/babylonSlots.ts`).
 */
import { GBUFFER_READS, SLOTS, SHADING_MODELS, type SlotContribution, type SlotInfo, type SlotRegistry } from "./slots";

/**
 * What is wrong with `contribution`, one sentence a fault; empty when the composer takes it. A slot it names must
 * exist; a lighting slot's code must declare its `reads`, each one a field of the G-buffer (`GBUFFER_READS`) or of the
 * slot's own context, so that it runs wherever lighting is evaluated (§6.3); a shading model must be one of
 * `SHADING_MODELS`; a layer is a whole number from 0.
 */
export function lintContribution(contribution: SlotContribution): string[] {
  const faults: string[] = [];
  const who = `contribution "${contribution.owner}"`;
  if (!contribution.owner) faults.push("a contribution has no owner");
  for (const code of contribution.slots) {
    const info = (SLOTS as Readonly<Record<string, SlotInfo | undefined>>)[code.slot];
    if (!info) {
      faults.push(`${who} names the slot "${code.slot}", which no template has`);
      continue;
    }
    if (code.layer !== undefined && !(Number.isInteger(code.layer) && code.layer >= 0)) faults.push(`${who}: slot "${code.slot}" has layer ${code.layer}, not a whole number from 0`);
    if (code.wgsl === null && code.glsl == null) faults.push(`${who}: slot "${code.slot}" has code in neither language`);
    if (info.half !== "lighting") continue;
    if (!code.reads) {
      faults.push(`${who}: lighting slot "${code.slot}" declares no reads`);
      continue;
    }
    const context = info.context ?? [];
    const provided = new Set<string>([...GBUFFER_READS, ...context]);
    for (const name of code.reads) if (!provided.has(name)) faults.push(`${who}: lighting slot "${code.slot}" reads "${name}", which the slot does not provide (the G-buffer's ${GBUFFER_READS.join(", ")}; its own ${context.join(", ")})`);
  }
  for (const model of contribution.shadingModel ?? []) if (!(SHADING_MODELS as readonly string[]).includes(model)) faults.push(`${who} names the shading model "${model}", which is not one of ${SHADING_MODELS.join(", ")}`);
  return faults;
}

/** A registered contribution and its place. */
interface Entry {
  readonly contribution: SlotContribution;
  readonly rank: number;
  readonly sequence: number;
}

/**
 * The registered contributions, linted on the way in, listed in a stable, deterministic order: by the owner's rank
 * (the plugin order the host gives, ADR 0130 `after`), then by registration. One contribution an owner.
 */
export class SlotContributions implements SlotRegistry {
  private readonly entries: Entry[] = [];
  private sequence = 0;

  /** `rank` places an owner among the others (lower first); without it, registration order alone. */
  constructor(private readonly rank: (owner: string) => number = () => 0) {}

  register(contribution: SlotContribution): () => void {
    const faults = lintContribution(contribution);
    if (faults.length > 0) throw new Error(`The shader composer refuses ${faults.length === 1 ? "a contribution" : "contributions"}: ${faults.join("; ")}`);
    if (this.entries.some((e) => e.contribution.owner === contribution.owner)) throw new Error(`contribution "${contribution.owner}" is registered already: one an owner`);
    const entry: Entry = { contribution, rank: this.rank(contribution.owner), sequence: this.sequence++ };
    const at = this.entries.findIndex((e) => e.rank > entry.rank);
    this.entries.splice(at < 0 ? this.entries.length : at, 0, entry);
    return () => {
      const i = this.entries.indexOf(entry);
      if (i >= 0) this.entries.splice(i, 1);
    };
  }

  /** The registered contributions in composing order. */
  list(): readonly SlotContribution[] {
    return this.entries.map((e) => e.contribution);
  }
}
