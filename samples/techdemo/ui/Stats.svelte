<script lang="ts">
  // The stats overlay (plan §2.3), toggled with F3 (the `tourStats` action): smoothed frame time, the graphics tier and
  // the current station. The stats system (scripts/systems/presentation.ts) writes its node's `Stats` data a few times a
  // second while it's shown, so the overlay doesn't re-render every frame.
  import { t } from "myco";
  import type { Readable } from "svelte/store";
  import type { StatsValues } from "../scripts/data";
  import { NO_STATION } from "../scripts/data";
  import "./Theme.svelte";

  let { stats }: { stats?: Readable<StatsValues | null> } = $props();
  const s = $derived(stats ? $stats : null);
</script>

{#if s?.shown}
  <div id="stats" class="glass">
    <span class="title">{t("ui.stats.title")}</span>
    <span id="stats-frame">{t("ui.stats.frame", { ms: s.frameMs.toFixed(1), fps: Math.round(s.fps) })}</span>
    <span id="stats-tier">{t("ui.stats.tier", { tier: s.tier })}</span>
    <span id="stats-station">{s.station === NO_STATION ? t("ui.stats.none") : t("ui.stats.station", { index: s.station, name: s.stationName ? t(s.stationName) : "" })}</span>
  </div>
{/if}

<style>
  #stats {
    position: absolute;
    top: 16px;
    right: 16px;
    padding: 10px 14px;
    gap: 2px;
    font-family: monospace;
    font-size: 14px;
    color: var(--ink);
    raycast-target: false;
  }
  .title {
    color: var(--brass-light);
    font-weight: bold;
  }
  span {
    raycast-target: false;
  }
</style>
