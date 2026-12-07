<script lang="ts">
  // A station's brass plaque (plan §2.2, §2.3): a world-space view (UIView mode "world", ADR 0423) on the plate of the
  // plaque prefab, showing its node's `Station` data. It glows while the viewer is near (the StationSystem's `near`).
  import { t } from "myco";
  import type { Readable } from "svelte/store";
  import type { StationValues } from "../scripts/data";
  import "./Theme.svelte";

  let { station }: { station?: Readable<StationValues | null> } = $props();
  const s = $derived(station ? $station : null);
</script>

<div id="plaque" class="theme" class:near={!!s?.near}>
  <span id="plaque-number">{s ? t("ui.plaque.station", { index: s.index }) : ""}</span>
  <span id="plaque-name">{s?.name ? t(s.name) : ""}</span>
  <span id="plaque-features">{s?.features ? t(s.features) : ""}</span>
  <span id="plaque-adrs">{s?.adrs ? t("ui.plaque.adrs", { adrs: s.adrs }) : ""}</span>
</div>

<style>
  #plaque {
    width: 100%;
    height: 100%;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    gap: 10px;
    padding: 24px;
    border-radius: 18px;
    border: 6px solid var(--brass-dark);
    background-image: linear-gradient(160deg, #f3cf7f, #b98432 55%, #8a5c1e);
    color: #3a2410;
    transition: box-shadow 400ms ease-out, border-color 400ms ease-out;
  }
  #plaque.near {
    border-color: var(--brass-light);
    box-shadow: 0 0 40px #ffd57acc;
  }
  #plaque-number {
    font-size: 30px;
    font-weight: bold;
  }
  #plaque-name {
    font-size: 46px;
    font-weight: bold;
  }
  #plaque-features {
    font-size: 26px;
  }
  #plaque-adrs {
    font-size: 22px;
    color: #5a3a18;
  }
  span {
    raycast-target: false;
  }
</style>
