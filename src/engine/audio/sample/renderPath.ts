/**
 * Where a sample's flattened render is (ADR 0342 "Flatten", ADR 0625): the name its edits give (`sample.source`, in an
 * audio file's sidecar or a derived sample) is a project path when the project has it, else a bare name beside the
 * audio file it renders. The one place this rule lives: the runtime's resolver (`resolve.ts`), packaging's
 * dependencies (`packaging/definitions.ts`), the build's encoding plan, the Studio's Flatten and the editor's reference
 * reader all ask here.
 *
 * Pure; no plugin, no DOM.
 */

/**
 * The paths the render `name` of the audio file `audio` can be at, in the order they are tried: `name` as a project
 * path, then (a bare name, `audio` in a folder) the same name in `audio`'s folder.
 */
export function flatRenderCandidates(audio: string, name: string): string[] {
  const slash = audio.lastIndexOf("/");
  if (slash < 0 || name.includes("/")) return [name];
  return [name, audio.slice(0, slash + 1) + name];
}

/**
 * The render `name` of the audio file `audio`: the first candidate `has` (the project has that file), else where it would
 * be (beside `audio` for a bare name, else `name` itself), for reporting it missing.
 */
export function flatRenderPath(audio: string, name: string, has: (path: string) => boolean): string {
  const candidates = flatRenderCandidates(audio, name);
  return candidates.find(has) ?? candidates[candidates.length - 1]!;
}
