// Which part of its clip a slot play plays (ADR 0372, 0549): the whole clip from a normalized start, clip seconds, or
// a cue's section (`clipCues.ts`), its start moved on by a late start (a replicated or re-simulated play, T33).
import type { ClipEntry } from "../instances";
import { readClipCues, sectionRange } from "./clipCues";
import { warnOnce } from "./warnOnce";

/** @internal A section to play: a cue name of the clip, or clip seconds. */
export type SlotSection = string | { readonly start: number; readonly end?: number } | undefined;

/** What a section depends on of a slot play. */
export interface SectionedPlay {
  readonly clip: ClipEntry;
  readonly section: SlotSection;
  readonly normalizedTime: number;
  /** Clip seconds it starts late by. */
  readonly offset: number;
}

/**
 * A play's section `[start, end)` in clip seconds, before any late start (end 0: the clip's end); null (warned once,
 * naming `who`) when the cue isn't in the clip. `cues` gives the loaded clip's bytes (null: none).
 */
export function sectionRangeOf(p: SectionedPlay, cues: () => Uint8Array | null, who: string): { start: number; end: number } | null {
  const duration = p.clip.info?.duration ?? 0;
  if (p.section === undefined) return { start: Math.min(1, Math.max(0, p.normalizedTime)) * duration, end: 0 };
  if (typeof p.section === "object") {
    const start = Number.isFinite(p.section.start) ? Math.max(0, p.section.start) : 0;
    const end = p.section.end !== undefined && Number.isFinite(p.section.end) && p.section.end > start ? p.section.end : 0;
    return { start, end };
  }
  const bytes = cues();
  const range = bytes ? sectionRange(readClipCues(bytes), p.section) : null;
  if (!range) warnOnce(`section:${p.clip.path}:${p.section}`, `[myco] ${who}: the clip "${p.clip.path}" has no section (cue) "${p.section}"; the play was refused.`);
  return range;
}

/** `sectionRangeOf` with its start moved on by the play's late start (`offset`), kept within the section. */
export function sectionToPlay(p: SectionedPlay, cues: () => Uint8Array | null, who: string): { start: number; end: number } | null {
  const range = sectionRangeOf(p, cues, who);
  if (!range || !p.offset) return range;
  const last = range.end > range.start ? range.end : (p.clip.info?.duration ?? range.start);
  return { start: Math.min(last, range.start + p.offset), end: range.end };
}
