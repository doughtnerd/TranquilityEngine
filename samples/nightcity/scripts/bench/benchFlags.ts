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
//   pairs=N              station: how many on/off pairs to run (default 3; each pair alternates which side goes first)
//   clusters=ab|on|off   station: both sides (default), or only one (no A/B gate then)
//   still=N, turn=N      station: sampled frames of the still camera (default 120) and of the fast turn (default 90: one
//                        full turn in a second and a half); `frames` is the path's (default 600 in a station), `warmup`
//                        and `settle` as for the path
//   report=post          also POST the report to the server that served the page (tools/nightcity-bench/run.mjs --serve)

export type BenchKind = "path" | "poses";
export type StationKind = "clusters";
export type ClustersSide = "ab" | "on" | "off";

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
  readonly still: number;
  readonly turn: number;
}

/** The 8 fixed poses of bench=poses (ADR 0780 §3.2). */
export const POSE_COUNT = 8;

/** The bench's flags from a URL query string, or null when it has no `bench=` (the bench is off). */
export function readBenchFlags(search: string): BenchFlags | null {
  const q = new URLSearchParams(search);
  const kind = q.get("bench");
  if (kind === null) return null;
  const station = q.get("station");
  if (station !== null && station !== "clusters") console.warn(`[nightcity-bench] station=${station} isn't a station: use station=clusters.`);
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
    station: station === "clusters" ? "clusters" : null,
    pairs: count("pairs", 3, 1),
    clusters: ((c) => (c === "on" || c === "off" ? c : "ab"))(q.get("clusters")),
    still: count("still", 120, 2),
    turn: count("turn", 90, 2),
  };
}
