/**
 * Which colliders touch (ADR 0093, 0571): contact pairs kept per pair of collider Components, across the backend
 * colliders that make them up. A Component's backend collider changes when it's rebuilt (its size, scale, layer,
 * trigger flag or body changed) and a ShapeCollider2D has many, so pairs can't be keyed by backend ids: a rebuilt
 * collider's new contact continues its pair (no second Enter), and a pair a release left without any contact ends
 * (Exit) at the next `settle` unless a new contact took it up. Pure bookkeeping: the sync core turns what it returns
 * into hooks and buffer entries.
 */

/** Two colliders touching (or overlapping, for triggers). */
export interface ContactPair<C> {
  readonly a: C;
  readonly b: C;
  /** Reported as a trigger pair (either side a trigger) when it began. */
  trigger: boolean;
  /** Began this step: no Stay until the next. */
  fresh: boolean;
}

interface Pair<C> extends ContactPair<C> {
  readonly key: string;
  /** The backend contacts making it up (`"id1:id2"`, smaller id first). */
  readonly contacts: Set<string>;
  /** A release took its last contact: it ends at `settle` unless a new contact continues it. */
  orphaned: boolean;
}

/** What a backend contact beginning means for its pair. */
export type ContactBegin = "enter" | "continue" | "switch";

const contactKey = (id1: number, id2: number): string => (id1 < id2 ? `${id1}:${id2}` : `${id2}:${id1}`);

/** @internal */
export class ContactPairs<C extends object> {
  private readonly pairs = new Map<string, Pair<C>>();
  /** Each backend contact's pair and its two backend ids. */
  private readonly byContact = new Map<string, { pair: Pair<C>; id1: number; id2: number }>();
  private readonly contactsOf = new Map<number, Set<string>>();
  private readonly serials = new WeakMap<C, number>();
  private nextSerial = 0;

  private serial(c: C): number {
    let s = this.serials.get(c);
    if (s === undefined) this.serials.set(c, (s = this.nextSerial++));
    return s;
  }

  private index(id: number, ck: string): void {
    let set = this.contactsOf.get(id);
    if (!set) this.contactsOf.set(id, (set = new Set()));
    set.add(ck);
  }

  private unindex(id: number, ck: string): void {
    const set = this.contactsOf.get(id);
    if (!set) return;
    set.delete(ck);
    if (!set.size) this.contactsOf.delete(id);
  }

  /**
   * Backend colliders `id1` (of `a`) and `id2` (of `b`) began touching. `"enter"`: the pair begins; `"continue"`: it
   * already touched (a rebuilt collider, or another backend collider of the same Component); `"switch"`: it touched as
   * the other kind (a collider became or stopped being a trigger) and now reports as `trigger`.
   */
  begin(id1: number, id2: number, a: C, b: C, trigger: boolean): { pair: ContactPair<C>; begin: ContactBegin } {
    const ck = contactKey(id1, id2);
    const sa = this.serial(a), sb = this.serial(b);
    const key = sa < sb ? `${sa}:${sb}` : `${sb}:${sa}`;
    let pair = this.pairs.get(key);
    let begin: ContactBegin = "continue";
    if (!pair) {
      this.pairs.set(key, (pair = { key, a, b, trigger, fresh: true, contacts: new Set(), orphaned: false }));
      begin = "enter";
    } else if (pair.trigger !== trigger) {
      pair.trigger = trigger;
      pair.fresh = true;
      begin = "switch";
    }
    pair.orphaned = false;
    if (!pair.contacts.has(ck)) {
      pair.contacts.add(ck);
      this.byContact.set(ck, { pair, id1, id2 });
      this.index(id1, ck);
      this.index(id2, ck);
    }
    return { pair, begin };
  }

  /** Backend colliders `id1` and `id2` stopped touching: their pair when that was its last contact (it ends), else null. */
  end(id1: number, id2: number): ContactPair<C> | null {
    const ck = contactKey(id1, id2);
    const pair = this.byContact.get(ck)?.pair;
    if (!pair) return null;
    this.dropContact(ck);
    if (pair.contacts.size) return null;
    this.pairs.delete(pair.key);
    return pair;
  }

  /** Backend collider `id` is gone (released or rebuilt): its contacts go, and pairs left with none await `settle`. */
  release(id: number): void {
    const cks = this.contactsOf.get(id);
    if (!cks) return;
    for (const ck of [...cks]) {
      const pair = this.byContact.get(ck)?.pair;
      if (!pair) continue;
      this.dropContact(ck);
      if (!pair.contacts.size) pair.orphaned = true;
    }
    this.contactsOf.delete(id);
  }

  /** After the step's contacts are in: the pairs a release ended that no new contact continued, forgotten. */
  settle(): ContactPair<C>[] {
    const ended: ContactPair<C>[] = [];
    for (const pair of this.pairs.values()) {
      if (!pair.orphaned) continue;
      this.pairs.delete(pair.key);
      ended.push(pair);
    }
    return ended;
  }

  /** The pairs touching since an earlier step (`Stay`); this step's new pairs stop being fresh. */
  stays(): ContactPair<C>[] {
    const out: ContactPair<C>[] = [];
    for (const pair of this.pairs.values()) {
      if (pair.fresh) pair.fresh = false;
      else out.push(pair);
    }
    return out;
  }

  /** Forget a pair (one of its colliders is gone). */
  forget(p: ContactPair<C>): void {
    const pair = p as Pair<C>;
    for (const ck of [...pair.contacts]) this.dropContact(ck);
    this.pairs.delete(pair.key);
  }

  private dropContact(ck: string): void {
    const entry = this.byContact.get(ck);
    if (!entry) return;
    entry.pair.contacts.delete(ck);
    this.byContact.delete(ck);
    this.unindex(entry.id1, ck);
    this.unindex(entry.id2, ck);
  }
}
