<script lang="ts">
  // The heads-up display (ADR 0423), on the HUD node of prefabs/hud.prefab.json. scripts/behaviors/Hud.ts hands over its
  // view model (`model`, one store per part of the HUD; scripts/hudModel.ts) and the dialog's callbacks (`on`) once it
  // starts, which can be after this view mounts: the screen (HudScreen.svelte) shows from then on.
  import HudScreen from "./HudScreen.svelte";
  import type { HudModel } from "../scripts/hudModel";

  let { model, on }: { model?: HudModel; on?: { leave(): void; stay(): void } } = $props();
</script>

{#if model && on}
  <HudScreen {model} {on} />
{/if}
