<script lang="ts">
  // The loading screen (plan §2.3): a progress bar and what the start waits for. Its node's `Loading` data (ADR 0681,
  // `dataProps`) is written by scripts/behaviors/TourGame.ts; `detail` is a string key.
  import { t } from "myco";
  import type { Readable } from "svelte/store";
  import type { LoadingValues } from "../scripts/data";
  import "./Theme.svelte";

  let { loading }: { loading?: Readable<LoadingValues | null> } = $props();
  const progress = $derived(loading ? ($loading?.progress ?? 0) : 0);
  const detail = $derived(loading ? ($loading?.detail ?? "") : "");
</script>

<div id="loading-screen" class="screen">
  <span id="loading-title" class="heading">{t("ui.loading.title")}</span>
  <progress id="loading-bar" value={progress} max="1"></progress>
  <span id="loading-detail" class="muted">{detail ? t(detail) : ""}</span>
</div>

<style>
  #loading-screen {
    gap: 18px;
    background-image: linear-gradient(180deg, #10141f, #2a2235 60%, #5a3a2a);
  }
  #loading-bar {
    width: 520px;
    height: 10px;
    border-radius: 5px;
    background-color: #ffffff22;
  }
  #loading-bar::-webkit-progress-value {
    background-color: #e8b75a;
  }
</style>
