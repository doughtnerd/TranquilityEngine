<script lang="ts">
  // A station's brass plaque (plan §2.2, §2.3): a world-space view (UIView mode "world", ADR 0423) on the plate of the
  // plaque prefab, showing its node's `Station` data. World canvases draw unlit at paper white over the exposure
  // (ADR 0718), so a bright face would glow from across the bay at golden hour: it is dull, dark bronze with engraved,
  // light lettering (contrast ≥ 5:1 on the lightest of the face), and while the viewer is near (the StationSystem's
  // `near`) only its rim brightens, no glow.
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
    gap: 8px;
    padding: 20px;
    border-radius: 14px;
    border: 6px solid #3a2410;
    /* Aged bronze, nearly flat: a faint brushed falloff, darkest #4a2f12, lightest #6a4720. */
    background-image: linear-gradient(170deg, #6a4720, #5a3a18 55%, #4a2f12);
    color: #f6e7c4;
    /* Engraved: the cut's shadow falls below each letter. */
    text-shadow: 0 2px 0 #1e1206;
    transition: border-color 400ms ease-out;
  }
  #plaque.near {
    border-color: #8a5c1e;
  }
  #plaque-number {
    font-size: 26px;
    font-weight: bold;
    color: #e6cf98;
  }
  #plaque-name {
    font-size: 42px;
    font-weight: bold;
  }
  #plaque-features {
    font-size: 29px;
  }
  #plaque-adrs {
    font-size: 25px;
    color: #e6cf98;
  }
  span {
    raycast-target: false;
  }
</style>
