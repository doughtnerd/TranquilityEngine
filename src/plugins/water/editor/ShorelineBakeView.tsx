// The "Bake shoreline" row under a WaterSurface's fields (ADR 0663 §2), as drawn: the button, the bake's progress and
// its Cancel while it runs, and a status line (not baked, out of date, baked). No state of its own: the section
// (`ShorelineBakeSection.tsx`) owns the bake and passes what to show.
import type { WaterDepthMap } from "../../../engine/render/water/depthMap";
import type { ShorelineProgress } from "./shorelineBake";
import "../../../editor/ui/bake.css";
import "./shorelineBake.css";

/** What the status line says about a surface's shore map. */
export type ShorelineStatus =
  | { readonly kind: "none" }
  | { readonly kind: "loading" }
  | { readonly kind: "stale"; readonly map: WaterDepthMap }
  | { readonly kind: "current"; readonly map: WaterDepthMap };

/**
 * The status of a surface whose `depthMap` field is `field`, with `map` loaded (or null) and the bake's inputs hashing
 * to `currentHash` now (null: not worked out yet, so a loaded map isn't called stale).
 */
export function shorelineStatus(field: unknown, map: WaterDepthMap | null, currentHash: string | null): ShorelineStatus {
  if (typeof field !== "string" || field === "") return { kind: "none" };
  if (!map) return { kind: "loading" };
  return currentHash !== null && map.hash !== currentHash ? { kind: "stale", map } : { kind: "current", map };
}

/** The status line's text. */
export function shorelineStatusText(status: ShorelineStatus): string {
  switch (status.kind) {
    case "none":
      return "No shoreline baked: waves keep their open-sea shape.";
    case "loading":
      return "The shore map isn't loaded (missing or unreadable file?).";
    case "stale":
      return "Shoreline out of date — bake again";
    case "current": {
      const walls = status.map.impactPoints.length;
      return `Baked: ${status.map.resolution}² texels, ${walls} wall point${walls === 1 ? "" : "s"}.`;
    }
  }
}

export interface ShorelineBakeViewProps {
  readonly status: ShorelineStatus;
  /** Rays cast of all while baking; null when not baking. */
  readonly progress: ShorelineProgress | null;
  /** Why the project can't be written (no bake then), or null. */
  readonly readOnly: string | null;
  readonly error: string | null;
  readonly onBake: () => void;
  readonly onCancel: () => void;
}

export function ShorelineBakeView(props: ShorelineBakeViewProps) {
  const { status, progress, readOnly, error } = props;
  const baking = progress !== null;
  const percent = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
  return (
    <div class="nav-chunk-bake water-shore-bake" aria-label="Shoreline bake">
      <div class="nav-chunk-bake-row">
        <button
          disabled={readOnly !== null || baking}
          title={readOnly ?? "Cast rays down over the surface against static meshes and save the shore map beside the scene"}
          onClick={props.onBake}
        >
          {baking ? "Baking…" : "Bake shoreline"}
        </button>
        {baking && (
          <>
            <progress class="water-shore-progress" max={100} value={percent} aria-label="Shoreline bake progress" />
            <button onClick={props.onCancel}>Cancel</button>
          </>
        )}
      </div>
      {baking ? (
        <span class="nav-chunk-bake-status" aria-live="polite">{`Casting rays: ${percent}%`}</span>
      ) : readOnly ? (
        <span class="nav-chunk-bake-status" aria-live="polite">{readOnly}</span>
      ) : (
        <span class={status.kind === "stale" ? "water-shore-stale" : "nav-chunk-bake-status"} role="status">{shorelineStatusText(status)}</span>
      )}
      {error && <p class="nav-chunk-error" role="alert">{error}</p>}
    </div>
  );
}
