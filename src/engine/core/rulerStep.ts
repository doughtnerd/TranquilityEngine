// A time ruler's label step (ADR 0488, moved here by 0501): the Samples, Sequence, Take and Profiler rulers and the audio
// plugin's mix timeline ruler each pick the smallest step from their own list of round steps that keeps labels far
// enough apart. The lists differ on purpose (bars and beats, sample counts, the prototype's "0, 4 s, 8 s" run ruler);
// the choice is one rule. Pure.

/** Sample-count steps, 1-2-5 from one sample to a million. */
export const SAMPLE_STEPS: readonly number[] = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000];

/** The smallest of `steps` (ascending) that puts at most `maxLabels` labels over `span`; the largest when none does. */
export function pickStep(steps: readonly number[], span: number, maxLabels: number): number {
  return steps.find((step) => span / step <= maxLabels) ?? steps[steps.length - 1]!;
}
