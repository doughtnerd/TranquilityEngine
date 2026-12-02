<script lang="ts">
  // ADR 0668: a screen: its `route` prop, a counter it keeps across being taken off and shown again (`snapshot`).
  let { route }: { route?: { name: string; path: string; params: Record<string, string> } } = $props();
  let count = $state(0);

  export const snapshot = {
    capture: () => count,
    restore: (value: number) => {
      count = value;
    },
  };
</script>

<span id="where" text={route?.path ?? ""}></span>
<span id="count" text={String(count)}></span>
<button id="more" onclick={() => count++}><span>More</span></button>
