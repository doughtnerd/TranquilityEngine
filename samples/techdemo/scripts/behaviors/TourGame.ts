import { Camera, GameBehavior, GameObject, InputPlayers, Light, Terrain, Time, TimelineDirector, UIControlMapper, UIScreens, UIView, behavior, field, t } from "myco";
import { Loading, NO_STATION, ScreenCue, Station, Tour } from "../data";
import { applyToCamera, loadSettings, setLastStation, settings } from "../settings";
import { FreeFlyCamera } from "./FreeFlyCamera";

/** The demo's actions (`input/tour.actions.json`), bound by the free-roam and cinematic contexts. */
const TOUR_ACTIONS = { pause: "tourPause", skip: "tourSkip", playPause: "tourPlayPause" } as const;

/** The actions the rebinding screen lists (the scene's UIControlMapper `actions` names the same ones). */
const CONTROL_ACTIONS = ["tourPause", "tourStats", "tourSkip", "tourPlayPause", "throwCrate", "swingCrane"] as const;

/** A row of the pause menu's station list. */
export interface StationRow {
  readonly index: number;
  readonly name: string;
}

type Mode = "loading" | "title" | "tour" | "finale" | "credits" | "explore";

/**
 * The demo's flow (plan §2.3): the loading screen, the title over a high wide shot of the bay (station 0), the
 * fly-through (`flythrough.timeline.json` on a TimelineDirector, its cameras cut by activation tracks), the finale at
 * dusk (`finale.timeline.json`, whose last cue opens the credits), free roam with the pause menu (resume, teleport to a
 * station, settings, back to the title), and the settings and last station saved through `scripts/settings.ts`.
 *
 * It only switches nodes and components the scene authored (cameras, the cinematic input context, the directors'
 * nodes) and writes the `Tour` and `Loading` data the systems and views read; the views call back through the `on`
 * prop it gives them.
 */
@behavior("techdemo.TourGame")
export class TourGame extends GameBehavior {
  /** The free-roam camera (Camera, AudioListener, FreeFlyCamera). */
  @field(GameObject) freeCamera: GameObject | null = null;
  /** Station 0's camera: the high wide shot behind the title. */
  @field(GameObject) titleCamera: GameObject | null = null;
  /** The fly-through's director node (inactive until the tour starts). */
  @field(GameObject) flythrough: GameObject | null = null;
  /** The finale's director node (inactive until the finale). */
  @field(GameObject) finale: GameObject | null = null;
  /** The sun, whose intensity the finale dims and this puts back. */
  @field(GameObject) sun: GameObject | null = null;
  /** The node of the Cinematic input context (on during the fly-through and the finale). */
  @field(GameObject) cinematicContext: GameObject | null = null;
  /** The rebinding screen's node (the Settings screen's Controls tab shows it). */
  @field(GameObject) controls: GameObject | null = null;
  /** The views of the title, pause, settings and credits screens. */
  @field(GameObject) titleView: GameObject | null = null;
  @field(GameObject) pauseView: GameObject | null = null;
  @field(GameObject) settingsView: GameObject | null = null;
  @field(GameObject) creditsView: GameObject | null = null;
  /** The loading screen's view (its node holds the `Loading` data). */
  @field(GameObject) loadingView: GameObject | null = null;
  /**
   * The cameras of station 0, the fly-through's shots and the finale. Outside free roam the free camera's node follows
   * the one that is on, so its AudioListener (and everything that measures from it) goes where the picture goes.
   */
  @field([GameObject]) shotCameras: (GameObject | null)[] = [];
  /** The stations' plaque nodes, in route order (the pause menu lists them). */
  @field([GameObject]) stations: (GameObject | null)[] = [];
  /** Where free roam starts the first time when no station was saved (plan §2.3: the pier foot). */
  @field(Number) startStation = 3;
  /** Frames drawn behind the loading screen before the title, so the first shaders compile out of sight. */
  @field(Number) warmFrames = 30;

  private mode: Mode = "loading";
  private settingsLoaded = false;
  private frames = 0;
  private sunIntensity = 0;
  private visited = false;
  private hadMenu = false;
  private readonly rows: StationRow[] = [];

  /** The demo's mode. */
  get current(): Mode {
    return this.mode;
  }

  start(): void {
    const on = {
      tour: () => this.watchTour(),
      explore: () => this.explore(),
      settings: () => void UIScreens.push("settings"),
      credits: () => void UIScreens.push("credits"),
      resume: () => this.resume(),
      teleport: (index: number) => this.teleport(index),
      quit: () => this.toTitle(),
      back: () => this.back(),
      showControls: (show: boolean) => this.showControls(show),
    };
    for (const node of this.stations) {
      const s = node?.getData(Station);
      if (s) this.rows.push({ index: s.index, name: s.name });
    }
    for (const v of [this.titleView, this.pauseView, this.settingsView, this.creditsView]) {
      const view = v?.getComponent(UIView);
      if (view) view.props = { ...view.props, on, stations: this.rows };
    }
    this.sunIntensity = this.sun?.getComponent(Light)?.intensity ?? 0;
    this.useCamera("title");
    this.setMode("loading");
    UIScreens.push("loading");
    void loadSettings().finally(() => (this.settingsLoaded = true));
  }

  update(): void {
    if (this.mode === "loading") return this.load();
    const input = InputPlayers.get(0);
    const top = UIScreens.current?.name ?? "";
    if (this.mode === "explore") {
      // Any screen over free roam (pause, settings) holds the game; Escape pops them (the screens' cancelPops).
      const menu = UIScreens.stack.length > 0;
      Time.timeScale = menu ? 0 : 1;
      // Only when a menu opens or closes, so others that take the camera meanwhile (the arcade cabinet) keep it.
      if (menu !== this.hadMenu) {
        const fly = this.freeCamera?.getComponent(FreeFlyCamera);
        if (fly) fly.enabled = !menu;
      }
      // Not on the frame a menu closed: the Escape that popped it (the screen's cancelPops) mustn't open the pause menu again.
      if (!menu && !this.hadMenu && input?.performed(TOUR_ACTIONS.pause)) UIScreens.push("pause");
      this.hadMenu = menu;
      const station = this.node.getData(Tour)?.station ?? NO_STATION;
      if (station !== NO_STATION) setLastStation(station);
    } else if (this.mode === "tour" || this.mode === "finale") {
      if (input?.performed(TOUR_ACTIONS.skip)) return this.explore();
      if (input?.performed(TOUR_ACTIONS.playPause)) this.togglePlay();
      if (this.mode === "finale" && top === "credits") this.setMode("credits");
    }
    if (top !== "settings" && this.controls?.active) this.controls.setActive(false);
  }

  lateUpdate(): void {
    if (this.mode === "explore" || !this.freeCamera) return;
    for (const shot of this.shotCameras) {
      if (!shot?.activeInHierarchy) continue;
      const to = this.freeCamera.transform, from = shot.transform;
      if (!to || !from) return;
      to.position = from.worldPosition;
      to.rotation = from.worldRotation;
      return;
    }
  }

  /** Watch the fly-through from the start (the title's Watch tour). */
  watchTour(): void {
    UIScreens.clear();
    Time.timeScale = 1;
    this.finale?.setActive(false);
    this.flythrough?.setActive(true);
    this.applyToShots();
    this.cinematicContext?.setActive(true);
    this.useCamera("cinematic");
    this.setMode("tour");
    const director = this.flythrough?.getComponent(TimelineDirector);
    if (!director) return this.startFinale();
    director.playhead = 0;
    this.play(director, () => this.startFinale());
  }

  /** Roam freely (the title's Explore, or skipping the tour): the first time, from the last station saved (else the pier foot). */
  explore(): void {
    this.stopDirectors();
    UIScreens.clear();
    Time.timeScale = 1;
    this.useCamera("free");
    this.alignFly();
    this.setMode("explore");
    if (!this.visited) {
      this.visited = true;
      const last = settings().lastStation;
      this.teleport(last >= 0 ? last : this.startStation);
    }
  }

  /** Close the pause menu. */
  resume(): void {
    UIScreens.clear();
  }

  /** Put the free camera at a station's viewpoint and resume (the pause menu's station list). */
  teleport(index: number): void {
    const node = this.stations.find((n) => n?.getData(Station)?.index === index);
    const view = node?.getData(Station)?.view;
    const to = this.freeCamera?.transform, from = view?.transform;
    if (!to || !from) return;
    to.position = from.worldPosition;
    to.rotation = from.worldRotation;
    this.alignFly();
    setLastStation(index);
    if (this.mode === "explore") this.resume();
  }

  /** Back to the title (the pause menu's Quit, the credits' Back after the finale). */
  toTitle(): void {
    this.stopDirectors();
    UIScreens.clear();
    Time.timeScale = 1;
    this.useCamera("title");
    this.setMode("title");
    UIScreens.push("title");
  }

  /** The free camera's yaw and pitch from where its node looks now (after a teleport, or a shot it followed). */
  private alignFly(): void {
    const fly = this.freeCamera?.getComponent(FreeFlyCamera);
    if (!fly) return;
    // The node's forward (+Z turned by its rotation) as the free camera's yaw and pitch.
    const q = fly.transform.rotation;
    const fx = 2 * (q.x * q.z + q.w * q.y), fy = 2 * (q.y * q.z - q.w * q.x), fz = 1 - 2 * (q.x * q.x + q.y * q.y);
    fly.yaw = (Math.atan2(fx, fz) * 180) / Math.PI;
    fly.pitch = (Math.asin(Math.max(-1, Math.min(1, fy))) * 180) / Math.PI;
  }

  /** The Settings screen's Controls tab: the rebinding screen, with its title and action names in the current language. */
  private showControls(show: boolean): void {
    const mapper = this.controls?.getComponent(UIControlMapper);
    if (show && mapper) {
      mapper.title = t("ui.controls.title");
      const labels: Record<string, string> = {};
      for (const name of CONTROL_ACTIONS) labels[name] = t(`ui.controls.action.${name}`);
      mapper.actionLabels = labels;
    }
    this.controls?.setActive(show);
  }

  private back(): void {
    if (this.mode === "credits" || this.mode === "finale") return this.toTitle();
    UIScreens.pop();
  }

  private startFinale(): void {
    if (this.mode !== "tour") return;
    this.flythrough?.setActive(false);
    const cue = this.finale?.find("Credits Cue")?.getData(ScreenCue);
    if (cue) cue.fired = false;
    this.finale?.setActive(true);
    this.applyToShots();
    this.setMode("finale");
    const director = this.finale?.getComponent(TimelineDirector);
    if (!director) return;
    director.playhead = 0;
    this.play(director, () => {});
  }

  /** The player's effect switches on the cinematic cameras (off when the settings loaded, so `applyAll` missed them). */
  private applyToShots(): void {
    for (const shot of this.shotCameras) if (shot) applyToCamera(shot);
  }

  private togglePlay(): void {
    const node = this.mode === "tour" ? this.flythrough : this.finale;
    const director = node?.getComponent(TimelineDirector);
    if (!director) return;
    if (this.paused(director)) this.play(director, this.mode === "tour" ? () => this.startFinale() : () => {});
    else director.pause();
  }

  private readonly playing = new WeakSet<TimelineDirector>();
  private paused(director: TimelineDirector): boolean {
    return !this.playing.has(director);
  }

  /** Play a director; `finished` runs when it reaches its end (not when it's stopped, paused or played again). */
  private play(director: TimelineDirector, finished: () => void): void {
    this.playing.add(director);
    void director.play().then((result) => {
      if (result.reason === "interrupted") return;
      this.playing.delete(director);
      if (result.reason === "finished") finished();
    });
  }

  private stopDirectors(): void {
    for (const node of [this.flythrough, this.finale]) {
      const director = node?.getComponent(TimelineDirector);
      if (director && node?.activeInHierarchy) director.stop();
      if (director) this.playing.delete(director);
      node?.setActive(false);
    }
    this.cinematicContext?.setActive(false);
    const sun = this.sun?.getComponent(Light);
    if (sun) sun.intensity = this.sunIntensity;
  }

  /**
   * Which camera draws: the title's, the cinematic ones (their directors' nodes switch them), or the free camera. The
   * free camera's AudioListener stays on: its node follows the camera that draws (`lateUpdate`).
   */
  private useCamera(which: "title" | "cinematic" | "free"): void {
    this.titleCamera?.setActive(which === "title");
    const free = which === "free";
    const cam = this.freeCamera;
    if (!cam) return;
    const camera = cam.getComponent(Camera);
    if (camera) camera.enabled = free;
    const fly = cam.getComponent(FreeFlyCamera);
    if (fly) fly.enabled = free;
  }

  private setMode(mode: Mode): void {
    this.mode = mode;
    const tour = this.node.getData(Tour);
    if (tour) tour.mode = mode;
  }

  /** The loading screen: the saved settings, the terrain's heights, then a few frames to warm the pipelines. */
  private load(): void {
    this.frames++;
    const terrain = GameObject.findObjectOfType(Terrain);
    const terrainReady = !terrain || terrain.loaded;
    const warm = Math.min(1, this.frames / Math.max(1, this.warmFrames));
    const progress = (this.settingsLoaded ? 0.3 : 0) + (terrainReady ? 0.3 : 0) + 0.4 * warm;
    const loading = this.loadingView?.getData(Loading);
    if (loading) {
      loading.progress = progress;
      loading.detail = !this.settingsLoaded ? "ui.loading.settings" : !terrainReady ? "ui.loading.terrain" : warm < 1 ? "ui.loading.warm" : "ui.loading.ready";
    }
    if (progress < 1) return;
    this.setMode("title");
    UIScreens.replace("title");
  }
}

