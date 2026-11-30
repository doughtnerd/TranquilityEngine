// Seconds as text (ADR 0487): one rule for every clock, timecode, ruler label and length the editor and the Studio
// write. The value is rounded once, up front, to the precision shown, and the parts are cut from that whole number, so
// a carry reaches the minute ("0:59.97" at one decimal reads "1:00.0", never "0:60.0"). Negative times get a "−" (U+2212)
// when what is shown isn't zero; a time that isn't a number reads as 0. Pure.

export interface ClockOptions {
  /** Digits after the seconds' point (0 to 6; default 0). */
  readonly decimals?: number;
  /** Two-digit minutes ("01:02.345", spec §3.14). */
  readonly padMinutes?: boolean;
  /** Hours from an hour ("1:02:03"); without it minutes keep counting ("62:03"). */
  readonly hours?: boolean;
  /** Drop trailing zeros after the point, and the point with them ("1:02.5", "1:02"). */
  readonly trim?: boolean;
  /** "down" truncates (a counter that reads 0:00 until a whole second has passed); default "nearest". */
  readonly round?: "nearest" | "down";
}

export interface SecondsOptions {
  /** Digits after the point under a minute (default 0). */
  readonly decimals?: number;
  /** Drop trailing zeros under a minute ("2.6 s", "2 s"). */
  readonly trim?: boolean;
  /** How a minute or more is written. */
  readonly clock?: ClockOptions;
}

const MINUS = "−";

const places = (decimals: number | undefined): number => Math.min(6, Math.max(0, Math.floor(decimals ?? 0)));

/** |t| in whole units of 10^-decimals, rounded once; the sign apart. */
function units(t: number, decimals: number, round: "nearest" | "down"): { readonly n: number; readonly negative: boolean } {
  const v = Number.isFinite(t) ? t : 0;
  const scaled = Math.abs(v) * 10 ** decimals;
  // Truncating reads the product to 15 significant digits first, so float noise below a unit (1.001 * 1000 is
  // 1000.9999999999999) doesn't take away a unit that the value has.
  const n = round === "down" ? Math.floor(Number(scaled.toPrecision(15))) : Math.round(scaled);
  return { n, negative: v < 0 && n > 0 };
}

function fraction(n: number, decimals: number, trim: boolean): string {
  if (decimals === 0) return "";
  const digits = String(n % 10 ** decimals).padStart(decimals, "0");
  const shown = trim ? digits.replace(/0+$/, "") : digits;
  return shown === "" ? "" : `.${shown}`;
}

/** `t` seconds as a clock: "m:ss", "mm:ss.mmm", "h:mm:ss" per `options`. */
export function clock(t: number, options: ClockOptions = {}): string {
  const d = places(options.decimals);
  const { n, negative } = units(t, d, options.round ?? "nearest");
  const whole = Math.floor(n / 10 ** d);
  const h = options.hours ? Math.floor(whole / 3600) : 0;
  const m = Math.floor((whole - h * 3600) / 60);
  const s = whole % 60;
  const mm = h > 0 || options.padMinutes ? String(m).padStart(2, "0") : String(m);
  return `${negative ? MINUS : ""}${h > 0 ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}${fraction(n, d, !!options.trim)}`;
}

/** `t` seconds as "4.200 s" under a minute (after rounding to `decimals`), else as `clock(t, options.clock)`. */
export function secondsText(t: number, options: SecondsOptions = {}): string {
  const d = places(options.decimals);
  const { n, negative } = units(t, d, "nearest");
  if (n >= 60 * 10 ** d) return clock(t, options.clock);
  const shown = (n / 10 ** d).toFixed(d);
  return `${negative ? MINUS : ""}${options.trim && d > 0 ? shown.replace(/\.?0+$/, "") : shown} s`;
}

/** The timecode of spec §3.14: two-digit minutes and milliseconds ("00:20.480", "61:05.250"). */
export const timecode = (t: number): string => clock(t, { decimals: 3, padMinutes: true });

/** Seconds of a typed clock "m:ss" or "m:ss.fff" (any digit counts), or null when it isn't one. */
export function parseClock(text: string): number | null {
  const m = /^(\d+):(\d+(?:\.\d*)?)$/.exec(text.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
