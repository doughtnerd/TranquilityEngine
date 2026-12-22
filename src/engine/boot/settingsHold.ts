/**
 * ADR 0821 (gap 17): the Worlds whose step waits while their surface gets ready for changed graphics settings.
 *
 * A quality tier chosen during play needs every material's shaders and pipelines made again. Left to the frames of
 * play, that showed as seconds of stutter and meshes appearing late (the tech demo after Cinematic → Low: 5 to 25
 * frames a second for most of its tour). Unreal blocks while it applies such a setting: one wait, then play goes on in
 * a frame that has everything. Here the World's step waits the same way, as it does for a scene load's readiness
 * (ADR 0616): its surface is asked once per settings change, and while the surface has work the World gets idle
 * frames that draw without stepping. Game time stands still; the Engine's real time, the network pump and sound go on.
 */
import { LOAD_DEADLINE_MS } from "../core/phaseRun";

/** The part of a World's surface this asks (`RenderSurface.settingsReadiness`). */
export interface SettlingSurface<W> {
  settingsReadiness?(world: W, deadlineAt: number): Promise<void> | null;
}

export class SettingsHold<W extends object> {
  private readonly held = new Set<W>();
  /** The settings version each World's surface was last asked about. */
  private readonly asked = new WeakMap<W, number>();

  /** Whether any World is held now. */
  get active(): boolean {
    return this.held.size > 0;
  }

  /**
   * Before a frame of `world`, which draws to `surface`: whether its step waits. `version` is the graphics settings'
   * (it changes with every change to them); the surface is asked when it differs from the one last asked about, and
   * the World is held from then until the surface's promise settles. `now` is `Date.now()` time.
   */
  holds(world: W, surface: SettlingSurface<W> | null, version: number, now: number): boolean {
    if (this.held.has(world)) return true;
    if (this.asked.get(world) === version) return false;
    this.asked.set(world, version);
    const ready = surface?.settingsReadiness?.(world, now + LOAD_DEADLINE_MS) ?? null;
    if (!ready) return false;
    this.held.add(world);
    const release = (): void => void this.held.delete(world);
    ready.then(release, release);
    return true;
  }
}
