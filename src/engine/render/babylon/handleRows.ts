/**
 * @internal Backend objects named by the render interface's handles (ADR 0827 §2.2, §3.2), until the render core
 * allocates them (stage b): each object a hook names takes a row, and its handle is `index | generation << 22`, as the
 * core's are, index 0 being the null handle. A row freed steps its generation, so a handle kept past its object resolves
 * to null rather than to the object that took the row next. The generation runs over 8 of its 10 bits, so every handle is
 * a small integer (below 2^30): kept in arrays and fields, it is never boxed. A row whose generations are used up is
 * retired, never handed out again (as the core retires a row), so a generation never comes round to a handle still kept.
 *
 * The object keeps its own handle under a symbol (`handleOf` is a field read), and the row keeps the object (`objectOf`
 * is an array read): neither allocates. A symbol, because Babylon's `DeepCopier` (what `Mesh.clone` copies with) copies
 * named properties only, so a clone takes a row of its own.
 */

const INDEX_BITS = 22;
const INDEX_MASK = (1 << INDEX_BITS) - 1;
/** The generations used: 8 bits, so `index + generation * 2^22` stays below 2^30 (a small integer). The last is the retired row's: no handle carries it. */
const GENERATIONS = 256;
const RETIRED = GENERATIONS - 1;

/** What a row's object must offer: a way to hear it was disposed (a Babylon node's, notified with the node itself). */
export interface Disposable {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Babylon's own signature: notified with the node
  readonly onDisposeObservable: { add(callback: (self: any) => void): unknown };
}

/** @internal One kind's rows (drawables' meshes, views' cameras). */
export class HandleRows<T extends Disposable> {
  private readonly key: symbol;
  private readonly rows: (T | null)[] = [null];
  private generations = new Uint8Array(64);
  private readonly free: number[] = [];
  /** Frees `object`'s row; one function for every object of the kind. */
  private readonly release = (object: T): void => {
    const handle = this.tagOf(object);
    if (handle === undefined) return;
    const index = handle & INDEX_MASK;
    if (this.rows[index] !== object) return;
    this.rows[index] = null;
    const generation = this.generations[index]! + 1;
    this.generations[index] = generation;
    if (generation < RETIRED) this.free.push(index);
  };

  /** `kind` names the symbol the objects keep their handle under (debugging only). */
  constructor(kind: string) {
    this.key = Symbol(`myco.${kind}`);
  }

  private tagOf(object: T): number | undefined {
    return (object as unknown as Record<symbol, number | undefined>)[this.key];
  }

  /** `object`'s handle: its own from the first call on, while it lives (until it is disposed). */
  handleOf(object: T): number {
    const handle = this.tagOf(object);
    if (handle !== undefined && this.rows[handle & INDEX_MASK] === object) return handle;
    return this.add(object);
  }

  /** The object `handle` names, or null: the null handle, a handle never given, or one whose object was disposed. */
  objectOf(handle: number): T | null {
    const object = this.rows[handle & INDEX_MASK];
    return object !== undefined && object !== null && this.tagOf(object) === handle ? object : null;
  }

  private add(object: T): number {
    const free = this.free;
    const index = free.length > 0 ? free.pop()! : this.rows.length;
    if (index > INDEX_MASK) throw new Error(`[myco] more than ${INDEX_MASK} objects named by render interface handles at once`);
    if (index === this.rows.length) this.rows.push(object);
    else this.rows[index] = object;
    if (index >= this.generations.length) {
      const grown = new Uint8Array(this.generations.length * 2);
      grown.set(this.generations);
      this.generations = grown;
    }
    const handle = index | (this.generations[index]! << INDEX_BITS); // bit operations: an int32, kept as a small integer (a sum with a product of doubles can be kept as a boxed double)
    (object as unknown as Record<symbol, number>)[this.key] = handle;
    object.onDisposeObservable.add(this.release);
    return handle;
  }
}
