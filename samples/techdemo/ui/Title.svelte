<script lang="ts">
  // The title screen (plan §2.2 station 0, §2.3): over station 0's high wide shot of the bay, the demo's name, a brass
  // compass, and the four choices. scripts/behaviors/TourGame.ts passes `on`, what the buttons do.
  import { t } from "myco";
  import "./Theme.svelte";
  import Compass from "./Compass.svelte";

  interface Actions {
    tour(): void;
    explore(): void;
    settings(): void;
    credits(): void;
  }
  const NOTHING = () => {};
  let { on = { tour: NOTHING, explore: NOTHING, settings: NOTHING, credits: NOTHING } }: { on?: Actions } = $props();
</script>

<div id="title-screen" class="screen">
  <div id="masthead">
    <Compass size={132} heading={-38} />
    <div id="titles">
      <span id="title">{t("ui.title")}</span>
      <span id="subtitle">{t("ui.subtitle")}</span>
    </div>
  </div>
  <nav id="menu" class="glass">
    <button id="tour" class="primary" onclick={() => on.tour()}><span>{t("ui.title.tour")}</span></button>
    <button id="explore" onclick={() => on.explore()}><span>{t("ui.title.explore")}</span></button>
    <button id="settings" onclick={() => on.settings()}><span>{t("ui.title.settings")}</span></button>
    <button id="credits" onclick={() => on.credits()}><span>{t("ui.title.credits")}</span></button>
  </nav>
  <span id="hint" class="muted">{t("ui.title.hint")}</span>
</div>

<style>
  #title-screen {
    justify-content: flex-start;
    padding-top: 90px;
    gap: 36px;
    background-image: linear-gradient(180deg, #0000, #0000 55%, #10141f99);
  }
  #masthead {
    align-items: center;
    gap: 26px;
    animation: rise 900ms ease-out;
  }
  #titles {
    flex-direction: column;
    gap: 4px;
  }
  #title {
    font-size: 72px;
    font-weight: bold;
    color: var(--brass-light);
    text-shadow: 0 3px 12px #000c;
  }
  #subtitle {
    font-size: 24px;
    color: var(--ink);
    text-shadow: 0 2px 6px #000c;
  }
  #menu {
    align-items: stretch;
    animation: rise 900ms ease-out 150ms backwards;
  }
  #hint {
    position: absolute;
    bottom: 36px;
    raycast-target: false;
  }
  span {
    raycast-target: false;
  }
  @keyframes rise {
    from {
      opacity: 0;
      translate: 0 24px;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    #masthead,
    #menu {
      animation: none;
    }
  }
</style>
