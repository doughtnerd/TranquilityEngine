/**
 * `<model>.crowdclips` (ADR 0786 §4.2): a skeleton's clip palettes (`palettes.ts`) and, when the far tier has one, its
 * reduced skeleton's palettes, in the crowd file container (`crowdFile.ts`, magic `MYCOCLIP`). Sections: the full
 * palettes' rows (f32), then the reduced palettes' rows and the reduced skeleton's kept bones (i32) when present. The
 * renderer uploads the rows as the palette pass's clip buffer (`render/crowds/layout.ts`'s `BONE` and `CLIP` records).
 * Pure. Internal: not public API.
 */
import { asFloat32, decodeCrowdFile, encodeCrowdFile } from "./crowdFile";
import type { BakedClip, ClipPalettes } from "./palettes";

export const CROWD_CLIPS_MAGIC = "MYCOCLIP";

/** A model's baked clips. */
export interface CrowdClipsFile {
  readonly palettes: ClipPalettes;
  /** The far tier's palettes over its reduced skeleton, and which original bones it kept (§4.2). */
  readonly reduced: { readonly palettes: ClipPalettes; readonly kept: Int32Array } | null;
}

interface Header {
  readonly rate: number;
  readonly bones: number;
  readonly clips: readonly BakedClip[];
  readonly reduced: { readonly rate: number; readonly bones: number; readonly clips: readonly BakedClip[] } | null;
}

export function encodeCrowdClips(file: CrowdClipsFile): Uint8Array {
  const { palettes: p, reduced: r } = file;
  const header: Header = { rate: p.rate, bones: p.bones, clips: p.clips, reduced: r ? { rate: r.palettes.rate, bones: r.palettes.bones, clips: r.palettes.clips } : null };
  return encodeCrowdFile(CROWD_CLIPS_MAGIC, header, r ? [p.rows, r.palettes.rows, r.kept] : [p.rows]);
}

/** Null when the bytes aren't a crowd clips file of this version. */
export function decodeCrowdClips(bytes: Uint8Array): CrowdClipsFile | null {
  const f = decodeCrowdFile<Header>(CROWD_CLIPS_MAGIC, bytes);
  if (!f || f.sections.length < 1) return null;
  const h = f.header;
  const palettes: ClipPalettes = { rate: h.rate, bones: h.bones, clips: h.clips, rows: asFloat32(f.sections[0]!) };
  if (!h.reduced || f.sections.length < 3) return { palettes, reduced: null };
  const kept = f.sections[2]!;
  return {
    palettes,
    reduced: { palettes: { rate: h.reduced.rate, bones: h.reduced.bones, clips: h.reduced.clips, rows: asFloat32(f.sections[1]!) }, kept: new Int32Array(kept.slice().buffer) },
  };
}

/**
 * The palettes of a reduced skeleton (§4.2): each kept bone's rows, which are the full skeleton's (a kept bone's
 * model × inverse bind doesn't change when others are dropped; the mesh's weights are remapped onto it instead).
 */
export function selectBones(palettes: ClipPalettes, kept: Int32Array): ClipPalettes {
  const n = kept.length, src = palettes.rows, stride = palettes.bones;
  const frames = palettes.clips.reduce((s, c) => s + c.frames, 0);
  const rows = new Float32Array(frames * n * 12);
  const clips: BakedClip[] = [];
  let out = 0;
  for (const c of palettes.clips) {
    clips.push({ ...c, firstRow: out });
    for (let f = 0; f < c.frames; f++) {
      for (let k = 0; k < n; k++) rows.set(src.subarray((c.firstRow + f * stride + kept[k]!) * 12, (c.firstRow + f * stride + kept[k]! + 1) * 12), (out + f * n + k) * 12);
    }
    out += c.frames * n;
  }
  return { rate: palettes.rate, bones: n, clips, rows };
}
