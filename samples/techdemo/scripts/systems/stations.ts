// The stations of the route (plan §2.2, §2.3; ADR 0679 class systems, 0680 data, 0683 refs). Each station's plaque node
// holds a `Station` data component; this system measures the viewer's distance to each one every frame and:
// - switches the station's heavy parts (particles, interior lights, animated figures) on within `heavyRadius` and off
//   beyond it, only when that changes;
// - marks the station near within `captionRadius` (its plaque glows, its view reads `near`);
// - fills the caption card: in free roam the nearest near station; during the fly-through the station of the caption
//   cue the timeline has switched on (a `CaptionCue` node: activation tracks are the timeline's caption markers);
// - writes the game's current station and its music area into `Tour`, which the music system follows.
//
// The viewer is the active camera that carries a `Viewer` (the free camera, the title camera, a cinematic camera).
// Stations and viewers sit at the top of the scene or under unmoved groups, so their local position is their world
// position and reading it allocates nothing. Fields are written every frame; a write that leaves a value as it was
// doesn't move its row's change version (ADR 0680), so the views only update on real changes.
import { Camera, PresentationSystemGroup, Transform, UISystemGroup, system, updateBefore, updateInGroup, type ISystem, type QueryOf, type SystemState, type Vector3 } from "myco";
import { Caption, CaptionCue, NO_STATION, Station, Tour, Viewer } from "../data";

/** The music area away from every station. */
const OPEN_AIR = "exterior";

@system("techdemo.Stations")
@updateInGroup(PresentationSystemGroup)
@updateBefore(UISystemGroup)
export class StationSystem implements ISystem {
  private stations!: QueryOf<typeof Transform, typeof Station>;
  private viewers!: QueryOf<typeof Transform, typeof Viewer>;
  private cues!: QueryOf<typeof CaptionCue>;

  onCreate(state: SystemState): void {
    this.stations = state.query(Transform, Station);
    this.viewers = state.query(Transform, Viewer);
    this.cues = state.query(CaptionCue);
  }

  onUpdate(state: SystemState): void {
    const at = this.viewerPosition();
    const tour = state.single(Tour);
    const mode = tour?.mode ?? "explore";
    const cinematic = mode === "tour";
    let cue = NO_STATION;
    if (cinematic) for (const c of this.cues) cue = c.captionCue.station;

    let nearest = NO_STATION, nearestScore = Infinity, nearestMusic = OPEN_AIR, captionIndex = NO_STATION, captionDistance = Infinity;
    for (const row of this.stations) {
      const s = row.station;
      const p = row.transform.position;
      const d = at ? Math.hypot(p.x - at.x, p.y - at.y, p.z - at.z) : Infinity;
      const heavyOn = d <= s.heavyRadius;
      if (heavyOn !== s.heavyOn) {
        const parts = s.heavy;
        for (let i = 0; i < parts.length; i++) parts[i]?.setActive(heavyOn);
        s.heavyOn = heavyOn;
      }
      s.near = d <= s.captionRadius;
      if (s.near && d < captionDistance) (captionIndex = s.index), (captionDistance = d);
      // The music follows the station whose heavy radius the viewer is deepest inside.
      const score = d / Math.max(1, s.heavyRadius);
      if (score <= 1 && score < nearestScore) (nearest = s.index), (nearestScore = score), (nearestMusic = s.music);
    }

    const shown = cinematic ? cue : mode === "explore" ? captionIndex : NO_STATION;
    if (tour) {
      const current = cinematic ? cue : nearest;
      tour.station = current;
      tour.music = cinematic ? this.musicOf(cue) : nearestMusic;
    }
    const caption = state.single(Caption);
    if (!caption) return;
    caption.shown = shown !== NO_STATION;
    if (shown === NO_STATION) return;
    for (const row of this.stations) {
      const s = row.station;
      if (s.index !== shown) continue;
      caption.index = s.index;
      caption.name = s.name;
      caption.features = s.features;
      caption.adrs = s.adrs;
      break;
    }
  }

  /** The active viewer's position, the highest `priority` first; null when no viewer's camera is on. */
  private viewerPosition(): Vector3 | null {
    let best: Vector3 | null = null, priority = -1;
    for (const v of this.viewers) {
      if (v.viewer.priority <= priority) continue;
      const cam = v.node.getComponent(Camera);
      if (!cam || !cam.enabled) continue;
      best = v.transform.position;
      priority = v.viewer.priority;
    }
    return best;
  }

  private musicOf(index: number): string {
    if (index === NO_STATION) return OPEN_AIR;
    for (const row of this.stations) if (row.station.index === index) return row.station.music || OPEN_AIR;
    return OPEN_AIR;
  }
}
