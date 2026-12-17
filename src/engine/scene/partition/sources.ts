/**
 * Streaming sources (ADR 0786 §1.4): each frame, every enabled `StreamingSource`'s node position, its velocity (from the
 * last frame's position) and its fields, written into the service's source slots in place; with none, the World's main
 * camera through a port (the renderer owns cameras; this module stays renderer-free). Sources that went away are
 * removed. No allocation in the steady state. Internal: not public API.
 */
import type { World } from "../../core/World";
import { StreamingSource } from "./components";
import type { PartitionService } from "./service";

/** Where the default source is (the main camera, §1.4): writes the position to `out` and returns true, or false with none. */
export interface PointSource {
  position(out: Float64Array): boolean;
}

/** The id the default source uses (component sources use their node's entity). */
export const DEFAULT_SOURCE_ID = -1;

/** Feeds a service its sources from a World. */
export class StreamingSources {
  private readonly ids: number[] = [];
  /** x, y, z per tracked source, last frame. */
  private prev: number[] = [];
  private readonly seen: number[] = [];
  private frame = 0;
  private readonly point = new Float64Array(3);

  constructor(private readonly service: PartitionService) {}

  /** Reads `world`'s sources, `dt` seconds after the last call (0 the first time: no velocity). */
  update(world: World, dt: number, fallback: PointSource | null): void {
    this.frame++;
    const sources = world._componentsOfType(StreamingSource);
    let any = false;
    for (let i = 0; i < sources.length; i++) {
      const c = sources[i]!;
      if (!c.isActiveAndEnabled) continue;
      const e = c.node.entity;
      if (!world.hasTransform[e]) continue;
      const m = world.worldMatrix64(e), o = e * 16;
      const s = this.track(e, m[o + 12]!, m[o + 13]!, m[o + 14]!, dt);
      s.rangeScale = c.rangeScale > 0 ? c.rangeScale : 0;
      s.priority = c.priority;
      s.predict = c.predict > 0 ? c.predict : 0;
      any = true;
    }
    if (!any && fallback && fallback.position(this.point)) {
      const s = this.track(DEFAULT_SOURCE_ID, this.point[0]!, this.point[1]!, this.point[2]!, dt);
      s.rangeScale = 1;
      s.priority = "normal";
      s.predict = 1.5;
    }
    for (let k = this.ids.length - 1; k >= 0; k--) {
      if (this.seen[k] === this.frame) continue;
      this.service.removeSource(this.ids[k]!);
      this.forget(k);
    }
  }

  private track(id: number, x: number, y: number, z: number, dt: number) {
    let k = this.ids.indexOf(id);
    const s = this.service.source(id);
    if (k < 0) {
      k = this.ids.length;
      this.ids.push(id);
      this.seen.push(0);
      this.prev.push(x, y, z);
      s.vx = s.vy = s.vz = 0;
    } else if (dt > 0) {
      s.vx = (x - this.prev[k * 3]!) / dt;
      s.vy = (y - this.prev[k * 3 + 1]!) / dt;
      s.vz = (z - this.prev[k * 3 + 2]!) / dt;
    }
    this.seen[k] = this.frame;
    this.prev[k * 3] = x;
    this.prev[k * 3 + 1] = y;
    this.prev[k * 3 + 2] = z;
    s.x = x;
    s.y = y;
    s.z = z;
    return s;
  }

  private forget(k: number): void {
    const last = this.ids.length - 1;
    this.ids[k] = this.ids[last]!;
    this.seen[k] = this.seen[last]!;
    for (let a = 0; a < 3; a++) this.prev[k * 3 + a] = this.prev[last * 3 + a]!;
    this.ids.pop();
    this.seen.pop();
    this.prev.length = last * 3;
  }
}
