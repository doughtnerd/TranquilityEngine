// The tech demo's data components (ADR 0680, 0681, 0683; plan §1.21, §2.2, §2.3). They are authored on prefabs and scene
// nodes (`tools/ui.mjs` writes them); the systems in `systems/` and the `TourGame` behaviour write their live fields, and
// the Svelte views in `ui/` show them through their `UIView`s' `dataProps`. Strings that the UI shows are string-table
// keys (`station.6.name`), resolved by the view with `t()`, so a language switch needs no write.
import { GameObject, bool, defineComponent, f32, list, ref, str16, str32, u8, type DataValues } from "myco";

/** "No station": the value of a station index field when none applies. */
export const NO_STATION = 255;

/**
 * A station of the route (plan §2.2): on the node of its world-space brass plaque, whose `UIView` shows it. The
 * `StationSystem` switches the station's heavy parts on near the viewer and off far away, marks it near when the viewer
 * is within `captionRadius` (the caption card and the plaque's glow), and picks the music area of the nearest station.
 */
export const Station = defineComponent("techdemo.Station", {
  /** The row of plan §2.2 (0 to 13). */
  index: u8,
  /** String keys: the station's name and its feature list. */
  name: str32,
  features: str32,
  /** The decision records it shows, as written on the plaque ("0423 · 0668 · 0681"). */
  adrs: str32,
  /** The viewpoint node the pause menu's teleport and the free camera use. */
  view: ref(GameObject),
  /** Metres from the plaque within which the caption shows. */
  captionRadius: f32,
  /** Metres from the plaque within which the heavy parts run. */
  heavyRadius: f32,
  /** Nodes switched off beyond `heavyRadius` (particles, interior lights, animated figures). */
  heavy: list(ref(GameObject), 12),
  /** The interactive music area near it (`exterior`, `market`, `tavern`): a label of the music's `Area` parameter. */
  music: str16,
  /** Written by the StationSystem: the viewer is within `captionRadius`. */
  near: bool,
  /** Written by the StationSystem: the heavy parts are on. */
  heavyOn: bool,
});
export type StationValues = DataValues<typeof Station.schema>;

/** The caption card's facts (on its view's node): which station it shows, written by the StationSystem. */
export const Caption = defineComponent("techdemo.Caption", {
  shown: bool,
  index: u8,
  name: str32,
  features: str32,
  adrs: str32,
});
export type CaptionValues = DataValues<typeof Caption.schema>;

/**
 * A caption cue of the fly-through (on a child node of its director): the timeline's activation track switches the
 * node on for the span the caption shows, and the StationSystem shows the station whose index it names while it's on.
 */
export const CaptionCue = defineComponent("techdemo.CaptionCue", { station: u8 });

/** A screen cue (the finale's last beat): when the timeline switches its node on, the screen it names is pushed once. */
export const ScreenCue = defineComponent("techdemo.ScreenCue", {
  /** The screen's route (`credits`). */
  screen: str16,
  /** Written by the cue system: it has pushed the screen since its node came on. */
  fired: bool,
});

/** A camera the stations measure distance from (on the free camera, the title camera and the cinematic cameras); the active one counts. */
export const Viewer = defineComponent("techdemo.Viewer", { priority: u8 });

/** The demo's mode, on the game node: written by `TourGame`, read by the systems. */
export const Tour = defineComponent("techdemo.Tour", {
  /** `loading`, `title`, `tour`, `finale`, `explore`, `credits`. */
  mode: str16,
  /** The station nearest the viewer (or the fly-through's current one), `NO_STATION` for none. */
  station: u8,
  /** The music area the StationSystem chose for it. */
  music: str16,
});
export type TourValues = DataValues<typeof Tour.schema>;

/** The loading screen's facts: how far the start has got (0 to 1) and what it waits for (a string key). */
export const Loading = defineComponent("techdemo.Loading", { progress: f32, detail: str32 });
export type LoadingValues = DataValues<typeof Loading.schema>;

/** The stats overlay's facts (F3): written by the stats system a few times a second while shown. */
export const Stats = defineComponent("techdemo.Stats", {
  shown: bool,
  /** Milliseconds per frame, smoothed. */
  frameMs: f32,
  fps: f32,
  /** The graphics tier's name. */
  tier: str16,
  /** The current station's index and name key. */
  station: u8,
  stationName: str32,
});
export type StatsValues = DataValues<typeof Stats.schema>;
