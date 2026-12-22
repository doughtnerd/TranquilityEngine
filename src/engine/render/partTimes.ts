/**
 * Where a stretch of work went, by named part (ADR 0821, gap 20): each part's time is the time since the part before
 * it ended, so the parts add up to the stretch. Made for work that runs every frame: nothing is allocated once every
 * name has been seen, and the text (`top`) is built only when it is asked for.
 */
export class PartTimes {
  private readonly names: string[] = [];
  private readonly ms: number[] = [];
  private count = 0;
  private mark = 0;

  constructor(private readonly clock: () => number = () => performance.now()) {}

  /** Start a stretch: the first part is timed from now. */
  begin(): void {
    this.count = 0;
    this.mark = this.clock();
  }

  /** The part `name` ends now. A name given twice in a stretch adds up. */
  lap(name: string): void {
    const now = this.clock();
    const took = now - this.mark;
    this.mark = now;
    for (let i = 0; i < this.count; i++) {
      if (this.names[i] === name) {
        this.ms[i]! += took;
        return;
      }
    }
    this.names[this.count] = name;
    this.ms[this.count] = took;
    this.count++;
  }

  /** The `most` longest parts of the stretch that took `least` ms or more, longest first, as "name 12 · name 3"; "" for none. */
  top(most: number, least = 1): string {
    const order: number[] = [];
    for (let i = 0; i < this.count; i++) if (this.ms[i]! >= least) order.push(i);
    order.sort((a, b) => this.ms[b]! - this.ms[a]!);
    return order
      .slice(0, most)
      .map((i) => `${this.names[i]} ${Math.round(this.ms[i]!)}`)
      .join(" · ");
  }
}
