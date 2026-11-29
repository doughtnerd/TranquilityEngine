// ADR 0248, 0508: the output device a context plays to, read the same way by the core's host (`core/context.ts`) and the
// Babylon fallback (`AudioOutputDevice.outputSink`).

/** The context's `sinkId` as a string: "" for the default device, and where the browser has no `sinkId`. */
export function contextSinkId(ctx: AudioContext): string {
  const id = (ctx as AudioContext & { sinkId?: unknown }).sinkId;
  return typeof id === "string" ? id : "";
}
