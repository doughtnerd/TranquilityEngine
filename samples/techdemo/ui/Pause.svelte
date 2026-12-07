<script lang="ts">
  // The pause menu (plan §2.3): resume, teleport to a station, settings, back to the title. The game holds while it's
  // open (TourGame sets the time scale); Escape or the east button closes it (the screen's cancelPops).
  // scripts/behaviors/TourGame.ts passes `on` and `stations` (each station's plan §2.2 index and name key).
  import { t } from "myco";
  import "./Theme.svelte";
  import Compass from "./Compass.svelte";

  interface Actions {
    resume(): void;
    teleport(index: number): void;
    settings(): void;
    quit(): void;
  }
  const NOTHING = () => {};
  let { on = { resume: NOTHING, teleport: NOTHING, settings: NOTHING, quit: NOTHING }, stations = [] }: { on?: Actions; stations?: readonly { index: number; name: string }[] } = $props();
</script>

<div id="pause-screen" class="screen">
  <div id="pause-card" class="glass">
    <div id="pause-head">
      <Compass size={56} />
      <span class="heading">{t("ui.pause.title")}</span>
    </div>
    <div id="pause-columns">
      <div class="column">
        <button id="resume" class="primary" onclick={() => on.resume()}><span>{t("ui.pause.resume")}</span></button>
        <button id="pause-settings" onclick={() => on.settings()}><span>{t("ui.pause.settings")}</span></button>
        <button id="quit" onclick={() => on.quit()}><span>{t("ui.pause.quit")}</span></button>
      </div>
      <div class="column">
        <span class="muted">{t("ui.pause.stations")}</span>
        <div id="station-list">
          {#each stations as s (s.index)}
            <button class="station" id={`station-${s.index}`} onclick={() => on.teleport(s.index)}>
              <span class="number">{s.index}</span>
              <span class="name">{t(s.name)}</span>
            </button>
          {/each}
        </div>
      </div>
    </div>
  </div>
</div>

<style>
  #pause-screen {
    background-color: #10141f66;
  }
  #pause-head {
    align-items: center;
    gap: 14px;
  }
  #pause-columns {
    gap: 28px;
  }
  .column {
    flex-direction: column;
    gap: 10px;
  }
  #station-list {
    flex-direction: column;
    gap: 6px;
    max-height: 420px;
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: #d9a54a #0003;
  }
  .station {
    min-width: 320px;
    height: 42px;
    justify-content: flex-start;
    gap: 12px;
    font-size: 18px;
  }
  .number {
    width: 30px;
    color: var(--brass-light);
    font-weight: bold;
  }
  span {
    raycast-target: false;
  }
</style>
