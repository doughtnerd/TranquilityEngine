/**
 * Floats a module writes again every frame (a line's points, a ribbon's vertices, a batch's instances), kept between
 * frames so steady play allocates nothing (ADR 0821 gap 22). The room only grows, by doubling, and keeps what it held;
 * the array of the part in use is made again only when its length changes, so a caller that hands it on (a host that
 * reads `length`) hands the same array while the count holds. Internal: not public API.
 */

const EMPTY = new Float32Array(0);

/** The least room kept: small lists don't grow several times on their way to a few vertices. */
const LEAST_ROOM = 16;

export class ReusedFloats {
  private all: Float32Array = EMPTY;
  private part: Float32Array = EMPTY;

  /**
   * The whole room, at least `length` floats long: the same array, with what was written to it, until more is asked
   * for than it has. Then a new one at least twice as long, holding the old floats at its start.
   */
  room(length: number): Float32Array {
    if (length <= this.all.length) return this.all;
    let room = Math.max(LEAST_ROOM, this.all.length * 2);
    while (room < length) room *= 2;
    const grown = new Float32Array(room);
    grown.set(this.all);
    this.all = grown;
    this.part = EMPTY; // a view of the old room
    return grown;
  }

  /**
   * The first `length` floats of the room as an array of exactly that length, with what was written to them. The same
   * array as the last call's while the length is the same and the room didn't grow; a new view of the room otherwise.
   */
  sized(length: number): Float32Array {
    if (this.part.length === length) return this.part;
    const all = this.room(length);
    this.part = length === all.length ? all : all.subarray(0, length);
    return this.part;
  }
}
