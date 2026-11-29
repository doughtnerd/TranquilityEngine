// The Sample panel's words under and beside the lanes (spec §4.1.6, ADR 0530): the Audio track's badge (rate, channels,
// length, tempo), the readout's Play scope and the level at the playhead. Pure.
import { formatDb, NO_FLOOR } from "../../../engine/audio/dbText";
import type { SampleEdits } from "../../../engine/audio/sample/types";
import type { WavMetadata } from "../../../engine/audio/sample/wavChunks";
import type { PeakMips } from "../../../plugins/audio/editor/music/peaksMip";
import { waveColumns } from "../../components/waveformModel";
import { shortLength } from "./sampleLibrary";

/** The Audio track's badge: "48 kHz · stereo · 2.4 s · 120 BPM 4/4" (the file's rate before the peaks'). */
export function audioInfo(wav: Pick<WavMetadata, "sampleRate"> | null, mips: Pick<PeakMips, "rate" | "channels"> | null, length: number, tempo: SampleEdits["tempo"]): string {
  const rate = wav?.sampleRate || mips?.rate;
  return [
    rate ? `${Math.round(rate / 100) / 10} kHz` : null,
    mips ? (mips.channels === 1 ? "mono" : mips.channels === 2 ? "stereo" : `${mips.channels} ch`) : null,
    shortLength(length),
    tempo ? `${tempo.bpm} BPM ${tempo.meter}` : null,
  ].filter(Boolean).join(" · ");
}

/** The level the lane shows at timeline time `t` (±10 ms), "silent" outside the trim or below −80 dB. */
export function levelAt(mips: PeakMips | null, t: number, inTrim: boolean): string {
  if (!inTrim) return "silent";
  const c = waveColumns(mips, { start: t - 0.01, end: t + 0.01 }, 1);
  const a = Math.max(Math.abs(c.min[0] ?? 0), Math.abs(c.max[0] ?? 0));
  return Number.isFinite(a) && a > 0.0001 ? formatDb(20 * Math.log10(a), NO_FLOOR) : "silent";
}

/**
 * The readout's Play item: what plays ("playing · Loop 1", "holding · …") while auditioning, else what Play would play
 * (the selection's kind and span; the trim for the whole sample), else "—".
 */
export function playScopeText(
  playing: { readonly plan: { readonly held?: boolean; readonly scope: string }; readonly released: boolean } | null,
  scope: { readonly start: number; readonly end: number } | null,
  kind: string,
  timeText: (t: number) => string,
): string {
  if (playing) return `${playing.plan.held && !playing.released ? "holding" : "playing"} · ${playing.plan.scope}`;
  if (!scope) return "—";
  return `${kind === "sample" ? "Trim" : kind[0]!.toUpperCase() + kind.slice(1)} · ${timeText(scope.start)} – ${timeText(scope.end)}`;
}
