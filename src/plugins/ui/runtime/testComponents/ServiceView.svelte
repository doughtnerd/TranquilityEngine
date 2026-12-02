<script lang="ts">
  // ADR 0668: a view fed by a UI service: `model` is the service's (a store here), `commands` presses input actions.
  import type { Readable } from "svelte/store";

  let { model, commands }: { model?: { label: Readable<string> }; commands: { perform(action: string): boolean } } = $props();
  // svelte-ignore state_referenced_locally
  const label = model?.label;
</script>

<span id="label" text={label ? $label : "none"}></span>
<button id="honk" onclick={() => commands.perform("honk")}><span>Honk</span></button>
