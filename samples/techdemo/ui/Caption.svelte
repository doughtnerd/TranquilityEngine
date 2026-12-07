<script lang="ts">
  // The caption card (plan §2.3): the station's name, its feature list and its decision records, in the player's
  // language. Its node's `Caption` data (ADR 0681) is written by the StationSystem (scripts/systems/stations.ts): in free
  // roam the station whose plaque the camera is near, during the fly-through the station of the timeline's caption cue.
  import { t } from "myco";
  import type { Readable } from "svelte/store";
  import type { CaptionValues } from "../scripts/data";
  import "./Theme.svelte";

  let { caption }: { caption?: Readable<CaptionValues | null> } = $props();
  const c = $derived(caption ? $caption : null);
  const shown = $derived(!!c?.shown);
</script>

<div id="caption-layer">
  <div id="caption-card" class="glass" class:shown>
    <div id="caption-head">
      <span id="caption-index">{c?.index ?? ""}</span>
      <span id="caption-name">{c?.name ? t(c.name) : ""}</span>
    </div>
    <span id="caption-features">{c?.features ? t(c.features) : ""}</span>
    <span id="caption-adrs">{c?.adrs ? t("ui.caption.adrs", { adrs: c.adrs }) : ""}</span>
  </div>
</div>

<style>
  #caption-layer {
    width: 100%;
    height: 100%;
    justify-content: flex-start;
    align-items: flex-end;
    padding: 40px;
  }
  #caption-card {
    width: 480px;
    gap: 8px;
    padding: 18px 22px;
    opacity: 0;
    translate: 0 16px;
    transition: opacity 400ms ease-out, translate 400ms ease-out;
  }
  #caption-card.shown {
    opacity: 1;
    translate: 0 0;
  }
  #caption-head {
    align-items: baseline;
    gap: 12px;
  }
  #caption-index {
    font-size: 30px;
    font-weight: bold;
    color: var(--brass);
  }
  #caption-name {
    font-size: 26px;
    font-weight: bold;
    color: var(--brass-light);
  }
  #caption-features {
    font-size: 16px;
    color: var(--ink);
  }
  #caption-adrs {
    font-size: 14px;
    color: var(--ink-muted);
  }
  span,
  div {
    raycast-target: false;
  }
  @media (prefers-reduced-motion: reduce) {
    #caption-card {
      transition: opacity 150ms linear;
      translate: 0 0;
    }
  }
</style>
