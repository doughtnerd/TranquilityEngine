/**
 * The render origin's listeners (ADR 0786 §3.2): every module that keeps positions in render space (`world − O`)
 * registers here and shifts what it keeps when the origin moves (a rebase). Instance tables (0740, 0781, crowds), light
 * and decal tables (0783, 0785), probe boxes, fog volumes, particles' world-space state, the VSM caster table (0782)
 * and the distance field's instance table (0784) are listeners once wave 2 (T16) wires them. A rebase is a frame with
 * more uploads, not a reset. The maths (snapping, the rebase rule, f64 → f32) is `core/renderOrigin.ts`'s.
 * Renderer-neutral. Internal: not public API.
 *
 * Contract written by the M8 lead before wave 1.
 */

/**
 * A module keeping render-space positions. `rebase` receives the origin's move `(dx, dy, dz)` (new − old, whole
 * multiples of 1,024 m): subtract it from every render-space position kept, previous-frame ones included (motion
 * vectors and histories then need no reset).
 */
export interface RenderOriginListener {
  /** Names the listener in the guard test that lists them (§Consequences) and in errors. */
  readonly name: string;
  rebase(dx: number, dy: number, dz: number): void;
}

/** The listeners of one renderer, and the origin they are relative to. */
export class RenderOriginListeners {
  private readonly list: RenderOriginListener[] = [];
  private ox = 0;
  private oy = 0;
  private oz = 0;

  /** The current origin, world space. */
  get x(): number {
    return this.ox;
  }
  get y(): number {
    return this.oy;
  }
  get z(): number {
    return this.oz;
  }

  /** Adds a listener; returns its removal. A name already listed throws (each store registers once). */
  add(listener: RenderOriginListener): () => void {
    if (this.list.some((l) => l.name === listener.name)) throw new Error(`render origin: a listener named "${listener.name}" is already registered`);
    this.list.push(listener);
    return () => {
      const i = this.list.indexOf(listener);
      if (i >= 0) this.list.splice(i, 1);
    };
  }

  /** The registered listeners' names, in order. */
  names(): string[] {
    return this.list.map((l) => l.name);
  }

  /** Moves the origin to `(x, y, z)` and tells every listener the delta; nothing when it doesn't move. */
  moveTo(x: number, y: number, z: number): void {
    const dx = x - this.ox, dy = y - this.oy, dz = z - this.oz;
    if (dx === 0 && dy === 0 && dz === 0) return;
    this.ox = x;
    this.oy = y;
    this.oz = z;
    for (let i = 0; i < this.list.length; i++) this.list[i]!.rebase(dx, dy, dz);
  }
}
