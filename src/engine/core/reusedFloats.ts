/**
 * Floats a module writes again every frame (a line's points, a ribbon's vertices, a batch's instances), kept between
 * frames so steady play allocates nothing (ADR 0821 gap 22). The room only grows, by doubling, and keeps what it held;
 * the array of the part in use is made again only when its length is a new one, so a caller that hands it on (a host
 * that reads `length`) hands the same array while the count holds. The arrays of the last few lengths are kept too: a
 * trail whose point count goes between two or three values as it moves makes none. Internal: not public API.
 */

const EMPTY = new Float32Array(0);

/** The least room kept: small lists don't grow several times on their way to a few vertices. */
const LEAST_ROOM = 16;

/** How many lengths' arrays are kept: a count that goes back and forth between a few values finds its array again. */
const LENGTHS_KEPT = 4;

export class ReusedFloats {
  private all: Float32Array = EMPTY;
  /** The arrays of the lengths last asked for, the latest first: each the first floats of `all`. */
  private readonly parts: Float32Array[] = [];

  /**
   * The whole room, at least `length` floats long: the same array until more is asked for than it holds. Then it is at
   * least twice as long, and starts with the floats the old one held.
   */
  room(length: number): Float32Array {
    if (length <= this.all.length) return this.all;
    let room = Math.max(LEAST_ROOM, this.all.length * 2);
    while (room < length) room *= 2;
    const grown = new Float32Array(room);
    grown.set(this.all);
    this.all = grown;
    this.parts.length = 0; // they were of the old room
    return grown;
  }

  /**
   * The first `length` floats as an array of exactly that length: the same array as the last time this length was
   * asked for, while it is one of the last few lengths asked for and the room hasn't grown since.
   */
  sized(length: number): Float32Array {
    const parts = this.parts;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (part.length !== length) continue;
      for (let k = i; k > 0; k--) parts[k] = parts[k - 1]!;
      parts[0] = part;
      return part;
    }
    const all = this.room(length);
    const part = length === all.length ? all : all.subarray(0, length);
    if (parts.length < LENGTHS_KEPT) parts.push(part);
    for (let k = parts.length - 1; k > 0; k--) parts[k] = parts[k - 1]!;
    parts[0] = part;
    return part;
  }
}
