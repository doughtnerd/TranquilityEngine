// The message bus the desktop app's windows talk over (ADR 0059, 0341, 0513): the Projects window's hand-off
// (`launcher/handoff.ts`) and the Audio Studio's (`studioHandoff.ts`) both send Tauri events through it, and tests pass
// their own.

export interface Bus {
  emit(event: string, payload?: unknown): Promise<void>;
  /** Resolves to a function that stops listening. */
  listen<T>(event: string, handler: (payload: T) => void): Promise<() => void>;
}

/** Tauri's events, every window of the app hearing each other. */
export async function tauriBus(): Promise<Bus> {
  const { emit, listen } = await import("@tauri-apps/api/event");
  return {
    emit: (event, payload) => emit(event, payload),
    listen: (event, handler) => listen(event, (e) => handler(e.payload as never)),
  };
}
