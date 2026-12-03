<script lang="ts">
  // ADR 0681: a view bound to data. `stats` is a component of its node (a store of plain values, null without it),
  // `units` a bound query (a store of plain rows, keyed by entity).
  import type { Readable } from "svelte/store";

  type Stats = { hp: number; name: string; pos: { x: number }; tags: readonly string[] } | null;
  type Row = { entity: number; id: string; unit: { name: string; hp: number } };
  let { stats, units }: { stats: Readable<Stats>; units: Readable<readonly Row[]> } = $props();
  // svelte-ignore state_referenced_locally
  const s = stats;
  // svelte-ignore state_referenced_locally
  const u = units;
</script>

<span id="hp" text={$s ? String($s.hp) : "none"}></span>
<span id="name" text={$s?.name ?? ""}></span>
<span id="x" text={$s ? String($s.pos.x) : ""}></span>
<span id="tags" text={$s ? $s.tags.join(",") : ""}></span>
<div id="units">
  {#each $u as row (row.entity)}
    <span class="unit" text={`${row.unit.name}:${row.unit.hp}`}></span>
  {/each}
</div>
