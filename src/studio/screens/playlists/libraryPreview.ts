// The Library's sample preview (ADR 0343, 0517): one sample at a time plays through the audio host; pressing the playing
// one again stops it, and it stops by itself when it ends or after 30 s.
import { signal } from "@preact/signals";
import { audioHost } from "../../shell/studioServices";

/** The sample previewing in the Library, and its stop. */
export const previewing = signal<{ path: string; stop(): void } | null>(null);

/** Preview `path`, or stop it when it's the one previewing. */
export function preview(path: string): void {
  const was = previewing.peek();
  was?.stop();
  previewing.value = null;
  if (was?.path === path) return;
  const h = audioHost().playClip(path);
  if (!h) return;
  const timer = setTimeout(() => stopPreview(), 30_000);
  const watch = setInterval(() => !h.playing && stopPreview(), 250);
  const stopPreview = () => {
    clearTimeout(timer);
    clearInterval(watch);
    h.stop(0.05);
    if (previewing.peek()?.path === path) previewing.value = null;
  };
  previewing.value = { path, stop: stopPreview };
}
