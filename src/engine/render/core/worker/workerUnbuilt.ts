/**
 * @internal The uploads the worker has no builder for yet (protocol 12, CM3's seam S0i; `protocol.ts`'
 * `UPLOAD_BUILT`): wave 3's registrations, host passes, cluster bytes, occluders and palettes are named in the
 * protocol before the tasks that build them, so a worker that is sent one says so, by the upload's name and with the
 * task that builds it ("not built: W12b"), and draws the frame without it. Nothing is dropped without a word, and
 * nothing is half applied: an upload listed as not built reaches no call of the core's.
 *
 * Each one refused is counted (`framed`'s `hostRefusals`: a call of the page's the worker's side refused); a kind is
 * said once a worker, on the page's console (`warned`). A frame that carries none costs a look at each upload's kind
 * and allocates nothing. The page sends none today (`pageUploads.ts` makes none of these kinds).
 */
import { UNBUILT_UPLOADS, UPLOAD_BUILT, type Upload } from "./protocol";

/** See the file's header. One a worker's core. */
export class UnbuiltUploads {
  /** How many uploads were refused since the worker started. */
  refused = 0;
  private readonly said = new Set<Upload["kind"]>();

  /** Refuses every upload of `uploads` that has no builder: counted, and its kind said once through `warn`. */
  refuse(uploads: readonly Upload[] | null, warn: (text: string) => void): void {
    if (!uploads) return;
    for (let i = 0; i < uploads.length; i++) {
      const kind = uploads[i]!.kind;
      if (UPLOAD_BUILT[kind]) continue;
      this.refused++;
      if (this.said.has(kind)) continue;
      this.said.add(kind);
      warn(`the core frame's worker refuses the upload "${kind}" (${UNBUILT_UPLOADS}): the frame is drawn without it. Said once a kind of upload.`);
    }
  }
}
