<script lang="ts">
  // The credits screen (plan §2.3, §4): the engine, then every third-party asset with its author and licence, the CC BY
  // one first and in full (the Khronos Rigged Figure needs attribution). The list is ./creditList.ts, which tools/ui.mjs
  // writes from LICENSES.md's third-party table, so the screen can't drift from the licences.
  import { t } from "myco";
  import "./Theme.svelte";
  import { CREDITS } from "./creditList";

  const NOTHING = () => {};
  let { on = { back: NOTHING } }: { on?: { back(): void } } = $props();
  const attributed = CREDITS.filter((c) => c.attribution);
  const cc0 = CREDITS.filter((c) => !c.attribution);
</script>

<div id="credits-screen" class="screen">
  <div id="credits-card" class="glass">
    <span class="heading">{t("ui.credits.title")}</span>
    <div id="credits-scroll">
      <span class="section">{t("ui.credits.engine")}</span>
      <span class="line">Myco Engine · Babylon.js · Rapier · Howler · Svelte</span>
      <span class="section">{t("ui.credits.art")}</span>
      {#each attributed as c (c.title)}
        <div class="credit attributed">
          <span class="what">{c.title}</span>
          <span class="who">{c.author} · {c.licence}</span>
          <span class="where">{c.source}</span>
        </div>
      {/each}
      <span class="section">{t("ui.credits.cc0")}</span>
      {#each cc0 as c (c.title)}
        <div class="credit">
          <span class="what">{c.title}</span>
          <span class="who">{c.author} · {c.licence}</span>
        </div>
      {/each}
      <span class="section">{t("ui.credits.generated")}</span>
    </div>
    <button id="credits-back" class="primary" onclick={() => on.back()}><span>{t("ui.credits.back")}</span></button>
  </div>
</div>

<style>
  #credits-screen {
    background-color: #10141fbb;
  }
  #credits-card {
    width: 760px;
    max-height: 92%;
    align-items: center;
  }
  #credits-scroll {
    flex-direction: column;
    align-items: center;
    gap: 6px;
    width: 100%;
    flex-shrink: 1;
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: #d9a54a #0003;
  }
  .section {
    margin-top: 14px;
    font-size: 20px;
    color: var(--brass-light);
    font-weight: bold;
  }
  .line {
    font-size: 16px;
  }
  .credit {
    flex-direction: column;
    align-items: center;
  }
  .credit.attributed {
    border: 1px solid var(--brass);
    border-radius: 8px;
    padding: 8px 14px;
  }
  .what {
    font-size: 16px;
    color: var(--ink);
  }
  .who,
  .where {
    font-size: 13px;
    color: var(--ink-muted);
  }
  span {
    raycast-target: false;
  }
</style>
