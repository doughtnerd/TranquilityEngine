/**
 * Internal (ADR 0482): the one way a byte count reads as text, in the editor (assets, Start screen, Network and Play
 * stats panels) and the Audio Studio (encoding estimates, packages, plugin memory). Pure.
 *
 * - Binary steps of 1024, labelled B, KB, MB, GB.
 * - Bytes are a whole number ("812 B"); a larger unit has `decimals` places (default 1: "1.2 MB"), none once the figure
 *   is 100 or more ("340 KB", "150 MB").
 * - The unit is picked after rounding, so a count just under a step reads as the next unit ("1.0 MB", never "1024 KB").
 * - Not a finite number (or negative): "—".
 */

const UNITS = ["B", "KB", "MB", "GB"] as const;

export interface ByteSizeOptions {
  /** Places after the point for KB and up, under 100 (default 1). */
  readonly decimals?: number;
}

/** `bytes` as text by the rule above: "812 B", "12.4 KB", "340 KB", "1.0 MB", "2.5 GB". */
export function formatBytes(bytes: number, options: ByteSizeOptions = {}): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  const decimals = options.decimals ?? 1;
  let value = bytes;
  for (let unit = 0; ; unit++) {
    const places = unit === 0 || Number(value.toFixed(decimals)) >= 100 ? 0 : decimals;
    const text = value.toFixed(places);
    if (Number(text) < 1024 || unit === UNITS.length - 1) return `${text} ${UNITS[unit]}`;
    value /= 1024;
  }
}
