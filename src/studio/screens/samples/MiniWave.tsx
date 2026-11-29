// A Samples row's 46×20 thumbnail (the prototype's): the sample's filled envelope, once its peaks are read; a derived
// sample shows its source's.
import type { EditorProject } from "../../../editor/projects";
import { isDerivedSamplePath, parseDerivedSample } from "../../../engine/audio/sample/format";
import { envelopeRuns, waveColumns } from "../../components/waveformModel";
import { peaksOf } from "./sampleSession";

export function MiniWave(props: { project: EditorProject; path: string }) {
  const src = isDerivedSamplePath(props.path) ? (parseDerivedSample(props.project.assets.get(props.path), props.path).sample.source || null) : props.path;
  const mips = src ? peaksOf(props.project, src) : null;
  if (!mips) return <span class="smp-thumb" aria-hidden="true" />;
  const runs = envelopeRuns(waveColumns(mips, { start: 0, end: mips.frames / mips.rate }, 46));
  const d = runs.map((r) => {
    const top = r.amps.map((a, i) => `${r.x + i},${(10 - Math.max(0.4, a * 9)).toFixed(1)}`);
    const bottom = r.amps.map((a, i) => `${r.x + i},${(10 + Math.max(0.4, a * 9)).toFixed(1)}`).reverse();
    return `M${[...top, ...bottom].join("L")}Z`;
  }).join("");
  return (
    <svg class="smp-thumb" viewBox="0 0 46 20" aria-hidden="true" preserveAspectRatio="none">
      <path d={d} />
    </svg>
  );
}
