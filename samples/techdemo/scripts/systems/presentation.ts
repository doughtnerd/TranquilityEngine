// The tech demo's presentation systems (plan §1.12, §1.20, §2.3; ADR 0679 class systems):
// - `techdemo.ScreenCues`: a `ScreenCue` node a timeline switches on pushes its screen once (the finale's last beat opens
//   the credits);
// - `techdemo.Music`: plays the interactive harbour music (`music/harbour.playlist.json`, a Switch on `Area`) and sets
//   its area from the game's mode and the station the StationSystem picked: Exterior, Market, Tavern (a quiet bed under
//   the tavern's own fiddler, who stays a spatial source in the room) and Finale;
// - `techdemo.Stats`: the F3 overlay's frame time, tier and station, a few times a second while it's shown.
// None allocates per frame in steady state: queries and handles are cached on the instance, string fields compare
// against the strings they hold, and the overlay writes only while shown.
import { Audio, Graphics, InputPlayers, PresentationSystemGroup, UIScreens, UISystemGroup, system, updateAfter, updateBefore, updateInGroup, type AudioPlaylistHandle, type ISystem, type QueryOf, type SystemState } from "myco";
import { NO_STATION, ScreenCue, Station, Stats, Tour } from "../data";
import { StationSystem } from "./stations";

/** The interactive music: one Switch playlist whose `Area` parameter follows the stations. */
export const HARBOUR_MUSIC = "music/harbour.playlist.json";
/** The stats overlay's toggle (the free-roam and cinematic contexts bind it to F3 and the gamepad's View button). */
export const STATS_ACTION = "tourStats";

@system("techdemo.ScreenCues")
@updateInGroup(PresentationSystemGroup)
@updateBefore(UISystemGroup)
export class ScreenCueSystem implements ISystem {
  private cues!: QueryOf<typeof ScreenCue>;

  onCreate(state: SystemState): void {
    this.cues = state.query(ScreenCue);
  }

  onUpdate(state: SystemState): void {
    for (const c of this.cues) {
      const cue = c.screenCue;
      if (cue.fired) continue;
      cue.fired = true;
      UIScreens.push(cue.screen);
    }
  }
}

/** The music area for the game's mode: the finale's own segment at the end, the open air on the title, else the station's. */
function musicArea(mode: string, stationMusic: string): string {
  if (mode === "finale" || mode === "credits") return "finale";
  if (mode === "loading" || mode === "title" || !stationMusic) return "exterior";
  return stationMusic;
}

@system("techdemo.Music")
@updateInGroup(PresentationSystemGroup)
@updateAfter(StationSystem)
export class MusicSystem implements ISystem {
  private handle: AudioPlaylistHandle | null = null;
  private area = "";

  onUpdate(state: SystemState): void {
    const tour = state.single(Tour);
    if (!tour) return;
    const area = musicArea(tour.mode, tour.music);
    if (!this.handle || !this.handle.playing) {
      this.handle = Audio.play(HARBOUR_MUSIC, { parameters: { Area: area } });
      this.area = area;
      return;
    }
    if (area !== this.area) {
      this.handle.setParameter("Area", area);
      this.area = area;
    }
  }

  onDestroy(): void {
    this.handle?.stop(1);
    this.handle = null;
  }
}

/** Seconds between the overlay's updates. */
const STATS_INTERVAL = 0.25;

@system("techdemo.Stats")
@updateInGroup(PresentationSystemGroup)
@updateBefore(UISystemGroup)
export class StatsSystem implements ISystem {
  private stations!: QueryOf<typeof Station>;
  private smoothed = 1 / 60;
  private wait = 0;

  onCreate(state: SystemState): void {
    this.stations = state.query(Station);
  }

  onUpdate(state: SystemState): void {
    const stats = state.single(Stats);
    if (!stats) return;
    if (InputPlayers.get(0)?.performed(STATS_ACTION)) stats.shown = !stats.shown;
    const dt = state.time.unscaledDeltaTime;
    if (dt > 0) this.smoothed += (dt - this.smoothed) * 0.1;
    if (!stats.shown) return;
    this.wait -= dt;
    if (this.wait > 0) return;
    this.wait = STATS_INTERVAL;
    stats.frameMs = Math.round(this.smoothed * 10000) / 10;
    stats.fps = Math.round(1 / Math.max(1e-4, this.smoothed));
    stats.tier = Graphics.tier.name;
    const index = state.single(Tour)?.station ?? NO_STATION;
    stats.station = index;
    let name = "";
    if (index !== NO_STATION) for (const row of this.stations) if (row.station.index === index) name = row.station.name;
    stats.stationName = name;
  }
}
