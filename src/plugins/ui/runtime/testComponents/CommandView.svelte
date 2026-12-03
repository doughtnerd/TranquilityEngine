<script lang="ts">
  // ADR 0668: `commands` presses input actions for the view's player; `label` is an ordinary prop.
  let { label, commands }: { label?: string; commands: { perform(action: string): boolean } } = $props();
</script>

<span id="label" text={label ?? "none"}></span>
<button id="honk" onclick={() => commands.perform("honk")}><span>Honk</span></button>
