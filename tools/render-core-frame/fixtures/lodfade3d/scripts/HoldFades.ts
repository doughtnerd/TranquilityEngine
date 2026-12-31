import { GameBehavior, GameObject, LODGroup, StreamingSource, Time, WorldPartition, behavior, field } from "myco";

/** Frames everything must have stood still before a fade starts. */
const SETTLED = 60;
/** The proxy's opacity the cell's fade is held at on every even frame, in 32nds: a half. */
const HELD = 16;
/** How far the model's crossfade is held: 6 of the dither's 16 thresholds; casters still draw the outgoing level. */
const FRACTION = 0.375;
/** The source's range when it lets the fading cell go: a hundredth, short of every cell it does not stand in. */
const FAR = 0.01;
/** A crossfade this long, in seconds, stands still. */
const STILL = 1e9;

/**
 * Holds the fixture's two crossfades part-way, the cell's first and then the model's (so the model's level says both are
 * held). The World is paused; this runs on its frames.
 *
 * The cell: a proxy's opacity moves by one 32nd a frame (the tier's `hlodFadeFrames`) toward drawn or not, and nothing
 * stops it. So the streaming source beside this lets the cell go on one frame and wants it back on the next, and the
 * opacity steps between 15 and 16 32nds: on every even frame it is a half, the proxy coming in and the cell going out.
 * The partition's count of drawn proxies says when the opacity leaves 0, which is all a game can read of it.
 *
 * The model: forced to its other level with a crossfade that stands still, which is then given one frame whose length is
 * `FRACTION` of it. Both frames run a crossfade on real time, the World's `Time.realtimeSinceStartup` (Babylon's by the
 * visibility service's clock, the core's by the fade clock its surface gives it: layout revision 14), so the one frame's
 * length is the real seconds since the frame before, and the World stays paused throughout: its own clock reads 0 in
 * every capture.
 */
@behavior("fixture.HoldFades")
export class HoldFades extends GameBehavior {
  /** The node with the LODGroup to hold. */
  @field(GameObject) model: GameObject | null = null;

  private still = 0;
  private last = "";
  /** The proxies drawn before the fade, -1 until everything stands still. */
  private drawn = -1;
  /** The fading proxy's opacity after the last frame, in 32nds. */
  private steps = 0;
  private going = false;
  private seconds = 0;
  private stage: "still" | "forced" | "stepped" | "held" = "still";

  update(): void {
    const source = this.node.getComponent(StreamingSource)!, group = this.model!.getComponent(LODGroup)!;
    const real = Time.realtimeSinceStartup - this.seconds;
    this.seconds = Time.realtimeSinceStartup;
    if (this.drawn < 0) this.settle(group);
    else {
      this.holdCell();
      if (this.steps >= HELD - 1) this.holdModel(group, real);
    }
    source.rangeScale = this.going ? FAR : 1;
  }

  /**
   * Waits until nothing streams, and the cells, their proxies and the model's level stand still, with a proxy drawn over
   * each cell that is not active and over no other. A renderer may hold a cell's rows and the proxies back until their
   * pipelines are made (the core does), which can take longer than any count of frames: a cell let go before it is drawn
   * is unloaded at once, and one wanted back on every other frame never loads again.
   */
  private settle(group: LODGroup): void {
    const s = WorldPartition.stats;
    const now = `${s.active} ${s.hlodLoaded} ${s.hlodDrawn} ${group.currentLevel}`;
    const standing = s.active > 0 && s.loading === 0 && s.cellsPending === 0 && s.hlodDrawn > 0 && s.hlodDrawn === s.hlodLoaded - s.active;
    this.still = standing && now === this.last ? this.still + 1 : 0;
    this.last = now;
    if (this.still >= SETTLED) this.drawn = s.hlodDrawn;
  }

  private holdCell(): void {
    const even = Time.frameCount % 2 === 0;
    if (this.steps === 0 && WorldPartition.stats.hlodDrawn > this.drawn) this.steps = 1; // the first step was the frame before's
    if (this.steps === 0) this.going = !even;
    // a first step on an even frame would hold 15 there: back to 0, and again
    else if (this.steps === 1 && !even) this.going = false;
    else this.going = this.steps < HELD;
    if (this.steps > 0) this.steps += this.going ? 1 : -1;
  }

  private holdModel(group: LODGroup, real: number): void {
    if (this.stage === "still") {
      group.fadeDuration = STILL;
      group.forceLevel = group.currentLevel === 0 ? 1 : 0;
      this.stage = "forced";
    } else if (this.stage === "forced" && group.currentLevel === group.forceLevel) {
      group.fadeDuration = real / FRACTION; // this frame's real seconds are `FRACTION` of the crossfade, on either frame
      this.stage = "stepped";
    } else if (this.stage === "stepped") {
      group.fadeDuration = STILL;
      this.stage = "held";
    }
  }
}
