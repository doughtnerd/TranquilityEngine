// The night-city bench's URL flags (ADR 0780 §3.2). The bench runs only when the page's URL has `bench=`; without it
// nothing in scripts/bench/ does anything, so the sample plays as it always does (in the editor too).
//
//   bench=path|poses     the whole fixed path (1,800 frames by default) or 8 fixed poses (for slow machines)
//   modes=a,b            the upscaling modes to measure, in order (`Graphics.upscaling`: nativeAA, quality, balanced,
//                        performance, ultraPerformance; "native" is nativeAA; default "native")
//   dynamic=0|1          dynamic resolution (recorded; it has no effect until ADR 0780 Part 2 lands)
//   size=WxH             the drawing buffer's size, in device pixels (the page's own size when absent)
//   tier=NAME            the graphics quality tier to apply first (`Graphics.quality`)
//   warmup=N             frames before a mode's samples start (default 60)
//   frames=N             bench=path: the path's frames (default 1800)
//   settle=N, samples=N  bench=poses: frames held before a pose's samples, and samples per pose (default 5 and 15)
//   station=clusters     the cluster station (ADR 0781 §9) instead of the path or the poses: the dense district's path, a still
//                        camera and a fast turn, with clusters on and with them off, paired (ClusterStation.ts)
//   station=shadows      the shadow station (ADR 0782 §10): the city's seven shadow views (BenchStations), with virtual
//                        shadow maps and with cascades, paired (FeatureStation.ts)
//   station=lights       the many-lights station (ADR 0783 §11): the city's seven lighting views, with the lights sampled
//                        and clustered, paired (FeatureStation.ts)
//   station=gi           the GI station (ADR 0784 §12, stations 8-17): the city's ten GI views, with global illumination
//                        traced and off, paired (FeatureStation.ts)
//   station=partition    the partition station (ADR 0786 §1.10) on the bench world (generate.mjs --world): the drive up the
//                        boulevard at 30 m/s, there and back (`laps=`), the teleport to the far corner without and with
//                        hold, the rooftop overview and the far corner (PartitionStation.ts)
//   station=crowds       the crowd station (ADR 0786 §4.10) on the city: the walkers as a Crowd at 1,000, 2,500 and 5,000
//                        agents, 60 s at 5,000 (pool misses, hero refusals), the plaza from above, the street walk, and
//                        250 agents against the 250 walker entities (CrowdStation.ts; `still` is each still view's frames)
//   station=core         the render core's proof stage (ADR 0827, 0829): the path's frames drawn with the TypeScript path
//                        (`Graphics.renderCore` all false) and with the core's extraction and caster feed (both true),
//                        the sides swapping every `block` frames inside the one page (CoreStation.ts); `shadows=vsm|cascades`
//                        here is a fixed setting for both sides, `frames` the path's frames, `pairs` the passes of it
//   station=seam         the proof's seam check (SeamStation.ts): `Graphics.renderCore.cascades` (or the switches `flip=` names)
//                        off and on, the sides swapping every `block` frames inside the one page
//   block=N, arms=ab|aa|cc  station=core: frames an arm holds before the sides swap (default 30), and which sides run: ab,
//                        ts then core (default); aa, the TypeScript path on both (the harness's A/A run); cc, the core's on both
//   cold=N               station=core: whole passes of the path run first, exactly as a measured one and recorded by nobody
//                        (default 1: the first pass compiles pipelines and streams assets, which skews the arms it lands on)
//   pictures=1           station=core: after the measured passes, capture fixed views with the ts arm, the core's and the ts
//                        arm again (check 1's picture; the runner asks for it in a headline run only)
//   flip=a,b|all         station=seam: the `Graphics.renderCore` switches the sides differ by (default cascades; all is the
//                        three: extraction, casterFeed, cascades)
//   hold=a,b             station=seam: switches held on on both sides (default none); every other switch is off on both.
//                        station=core: the same, any `Graphics.renderCore` name (stage (b): cascades on a tier that draws them)
//   lists=a,b            station=core: the `Graphics.renderCore` switches the core arm turns on and the ts arm off (default
//                        extraction,casterFeed: check 1's arms; stage (b)'s come from tools/render-core-proof/rows.mjs)
//   laps=N               station=partition: the drive's laps (default 2: the first warms the pool, the gates read the rest)
//   pairs=N              station: how many on/off pairs to run (default 3; each pair alternates which side goes first)
//   clusters=ab|on|off   station=clusters: both sides (default), or only one (no A/B gate then)
//   shadows=vsm|cascades the sun's and the shadowed lights' maps (`Graphics.virtualShadows`): on the path and the poses, the
//                        run's (absent: the tier's); station=shadows: one side only (both, paired, when absent or "ab")
//   lights=sampled|clustered  the local lights (`Graphics.manyLights`): on the path and the poses, the run's (absent: the
//                        tier's); station=lights: one side only (both, paired, when absent or "ab")
//   gi=off|low|medium|high  global illumination (`Graphics.globalIllumination`): off turns it off; a level keeps it on, the
//                        level being the tier's (a warning when it isn't the one named: choose it with tier=). On the
//                        path and the poses, the run's (absent: the tier's); station=gi: one side only (both, paired,
//                        when absent or "ab")
//   reflections=off|medium|high  traced reflections (`Graphics.tracedReflections`), as gi=: off turns them off, a level
//                        keeps the tier's; on the path, the poses and station=gi (absent: the tier's)
//   still=N, turn=N      station=clusters: sampled frames of the still camera (default 120) and of the fast turn (default
//                        90: one full turn in a second and a half); `frames` is the path's (default 600 in a station),
//                        `warmup` and `settle` as for the path; station=shadows|lights: `still` is each still view's
//                        sampled frames (default 120), the other views' come from their motion (FeatureStation.ts)
//   planar=on|off        ADR 0785 §8, on the path and the poses: the city's planar reflection probes (shop windows, the
//                        station 8 mirror) left on or turned off, so each feature's cost is an A/B in the build log
//   cookies=on|off       the floodlights' and fan lights' cookies kept or cleared
//   tubes=on|off         the signs' tube lights on or off
//   decals=on|off        the street's manhole decals (colour and normal) on or off
//   report=post          also POST the report to the server that served the page (tools/nightcity-bench/run.mjs --serve)

export type BenchKind = "path" | "poses";
export type StationKind = "clusters" | "shadows" | "lights" | "gi" | "partition" | "crowds" | "core" | "seam";
/** station=core: which sides run (`arms=`). */
export type CoreArms = "ab" | "aa" | "cc";
export type ClustersSide = "ab" | "on" | "off";
export type ShadowsFlag = "ab" | "vsm" | "cascades";
export type LightsFlag = "ab" | "sampled" | "clustered";
export type GiFlag = "ab" | "off" | "low" | "medium" | "high";
export type ReflectionsFlag = "off" | "medium" | "high";
/** ADR 0785 §8: one of the city's features as built (`on`) or turned off. */
export type FeatureFlag = "on" | "off";
/** The ADR 0785 features the bench can turn off, by flag. */
export const CONTENT_FLAGS = ["planar", "cookies", "tubes", "decals"] as const;
export type ContentFlag = (typeof CONTENT_FLAGS)[number];

export interface BenchFlags {
  readonly bench: BenchKind;
  readonly modes: readonly string[];
  readonly dynamic: boolean;
  readonly size: readonly [number, number] | null;
  readonly tier: string | null;
  readonly warmup: number;
  readonly frames: number;
  readonly settle: number;
  readonly samples: number;
  readonly post: boolean;
  /** The station to run (`station=`), or null for the path or the poses. */
  readonly station: StationKind | null;
  readonly pairs: number;
  readonly clusters: ClustersSide;
  /** `shadows=`, or null when absent. */
  readonly shadows: ShadowsFlag | null;
  /** `lights=`, or null when absent. */
  readonly lights: LightsFlag | null;
  /** `gi=`, or null when absent. */
  readonly gi: GiFlag | null;
  /** `reflections=`, or null when absent. */
  readonly reflections: ReflectionsFlag | null;
  /** ADR 0785 §8: `planar=`, `cookies=`, `tubes=` and `decals=`, each null when absent (the city as built). */
  readonly content: Readonly<Record<ContentFlag, FeatureFlag | null>>;
  readonly still: number;
  readonly turn: number;
  /** station=partition: the drive's laps. */
  readonly laps: number;
  /** station=core: frames an arm holds before the sides swap (`block=`). */
  readonly block: number;
  /** station=core: whole passes of the path run first and recorded by nobody (`cold=`, default 1). */
  readonly cold: number;
  /** station=core: which sides run (`arms=`, default ab). */
  readonly arms: CoreArms;
  /** station=core: capture check 1's views after the measured passes (`pictures=1`). */
  readonly pictures: boolean;
  /** station=seam: the switches the sides differ by (`flip=`, default cascades alone). */
  readonly flip: readonly RenderCoreSwitch[];
  /** station=seam: the switches held on on both sides (`hold=`, default none; a switch named in both is flipped). */
  readonly hold: readonly RenderCoreSwitch[];
  /**
   * station=core: the `Graphics.renderCore` switches the core arm turns on and the ts arm turns off (`lists=`; default
   * extraction and casterFeed, check 1's arms). Names as given, not checked here: stage (b)'s lists may take a switch this
   * file does not list, and CoreStation.ts refuses a name the build's `Graphics.renderCore` lacks.
   */
  readonly lists: readonly string[];
  /** station=core: switches on on both arms (`hold=`, as given; default none). Stage (b): `cascades` on a tier that draws them. */
  readonly coreHold: readonly string[];
}

/** station=core's default `lists=`: check 1's arms. */
export const CORE_DEFAULT_LISTS: readonly string[] = ["extraction", "casterFeed"];

/** A comma list as names, in order, each once (empty for none). */
function nameList(raw: string | null): string[] {
  if (raw === null) return [];
  return [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))];
}

/** `Graphics.renderCore`'s switches, by name. */
export const RENDER_CORE_SWITCHES = ["extraction", "casterFeed", "cascades"] as const;
export type RenderCoreSwitch = (typeof RENDER_CORE_SWITCHES)[number];

/** A `flip=` or `hold=` value as switch names (`all`: the three); unknown names are warned about and dropped. */
function switchList(key: string, raw: string | null, fallback: readonly RenderCoreSwitch[]): readonly RenderCoreSwitch[] {
  if (raw === null) return fallback;
  if (raw === "all") return RENDER_CORE_SWITCHES;
  const names = raw.split(",").map((s) => s.trim()).filter(Boolean);
  for (const n of names) if (!(RENDER_CORE_SWITCHES as readonly string[]).includes(n)) console.warn(`[nightcity-bench] ${key}=${n} isn't a switch (${RENDER_CORE_SWITCHES.join(", ")}): ignored.`);
  const out = RENDER_CORE_SWITCHES.filter((s) => names.includes(s));
  return out.length || key === "hold" ? out : fallback;
}

/** The 8 fixed poses of bench=poses (ADR 0780 §3.2). */
export const POSE_COUNT = 8;

/** The bench's flags from a URL query string, or null when it has no `bench=` (the bench is off). */
export function readBenchFlags(search: string): BenchFlags | null {
  const q = new URLSearchParams(search);
  const kind = q.get("bench");
  if (kind === null) return null;
  const station = q.get("station");
  const stationKind = station === "clusters" || station === "shadows" || station === "lights" || station === "gi" || station === "partition" || station === "crowds" || station === "core" || station === "seam" ? station : null;
  if (station !== null && !stationKind) console.warn(`[nightcity-bench] station=${station} isn't a station: use station=clusters, shadows, lights, gi, partition, crowds, core or seam.`);
  const choice = <T extends string>(key: string, options: readonly T[]): T | null => {
    const v = q.get(key);
    if (v === null) return null;
    if ((options as readonly string[]).includes(v)) return v as T;
    console.warn(`[nightcity-bench] ${key}=${v} isn't one of ${options.join(", ")}: ignored.`);
    return null;
  };
  if (kind !== "path" && kind !== "poses") {
    console.warn(`[nightcity-bench] bench=${kind} isn't a bench: use bench=path or bench=poses.`);
    return null;
  }
  const count = (key: string, fallback: number, min: number) => {
    const raw = q.get(key);
    const v = raw === null ? NaN : Number(raw);
    return Number.isInteger(v) && v >= min ? v : fallback;
  };
  const sizeText = /^(\d+)x(\d+)$/i.exec(q.get("size") ?? "");
  const flip = switchList("flip", q.get("flip"), ["cascades"]);
  const modes = (q.get("modes") ?? "native")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  return {
    bench: kind,
    modes: modes.length ? modes : ["native"],
    dynamic: q.get("dynamic") === "1",
    size: sizeText ? [Number(sizeText[1]), Number(sizeText[2])] : null,
    tier: q.get("tier"),
    warmup: count("warmup", 60, 0),
    frames: count("frames", station === "clusters" ? 600 : 1800, 2),
    settle: count("settle", 5, 0),
    samples: count("samples", 15, 1),
    post: q.get("report") === "post",
    station: stationKind,
    pairs: count("pairs", 3, 1),
    clusters: ((c) => (c === "on" || c === "off" ? c : "ab"))(q.get("clusters")),
    shadows: choice<ShadowsFlag>("shadows", ["ab", "vsm", "cascades"]),
    lights: choice<LightsFlag>("lights", ["ab", "sampled", "clustered"]),
    gi: choice<GiFlag>("gi", ["ab", "off", "low", "medium", "high"]),
    reflections: choice<ReflectionsFlag>("reflections", ["off", "medium", "high"]),
    content: {
      planar: choice<FeatureFlag>("planar", ["on", "off"]),
      cookies: choice<FeatureFlag>("cookies", ["on", "off"]),
      tubes: choice<FeatureFlag>("tubes", ["on", "off"]),
      decals: choice<FeatureFlag>("decals", ["on", "off"]),
    },
    still: count("still", 120, 2),
    turn: count("turn", 90, 2),
    laps: count("laps", 2, 1),
    block: count("block", 30, 2),
    cold: count("cold", 1, 0),
    arms: choice<CoreArms>("arms", ["ab", "aa", "cc"]) ?? "ab",
    pictures: q.get("pictures") === "1",
    flip,
    // The seam station's held switches are its three known ones (it warns about another name); the core station's are any names.
    hold: stationKind === "seam" ? switchList("hold", q.get("hold"), []).filter((s) => !flip.includes(s)) : [],
    lists: q.get("lists") === null ? CORE_DEFAULT_LISTS : nameList(q.get("lists")),
    coreHold: nameList(q.get("hold")),
  };
}
