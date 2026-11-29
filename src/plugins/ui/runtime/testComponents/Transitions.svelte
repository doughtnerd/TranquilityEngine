<script lang="ts">
  // ADR 0423 wave Y2: Svelte transitions under the engine's renderer (the patch's `animate` and `measure` hooks).
  import { fade, fly, scale, slide, blur, draw } from "svelte/transition";
  import { cubicOut } from "svelte/easing";

  let {
    show = false,
    kind = "fade",
    log = () => {},
    onnode = () => {},
  }: { show?: boolean; kind?: string; log?: (s: string) => void; onnode?: (node: unknown) => void } = $props();

  // The `probe` kind hands its node (`bind:this`) to the test, which measures it through the renderer's `measure` hook.
  let probe: unknown = $state(null);
  $effect(() => onnode(probe));

  // A `tick` transition: it runs a function each frame instead of CSS.
  function typewriter(node: { textContent: string }, { duration = 100 }: { duration?: number } = {}) {
    const full = "Hello";
    return {
      duration,
      tick: (t: number) => {
        node.textContent = full.slice(0, Math.round(full.length * t));
      },
    };
  }
  // A `tick` transition that writes an inline style each frame (ADR 0423 wave Z3: shown in the frame it's written).
  function grow(node: { style: { width: string } }, { duration = 100 }: { duration?: number } = {}) {
    return {
      duration,
      tick: (t: number) => {
        node.style.width = `${Math.round(t * 600) / 10}px`;
      },
    };
  }
  // A CSS transition whose keyframes use math functions and a variable (ADR 0522: they convert as a stylesheet's do).
  function math(_node: unknown, { duration = 100 }: { duration?: number } = {}) {
    return { duration, css: (t: number) => `opacity: calc(${t} * var(--peak)); width: min(${t * 200}px, 100px)` };
  }
</script>

{#if show && kind === "fade"}
  <div id="box" transition:fade={{ duration: 100 }} onintrostart={() => log("introstart")} onintroend={() => log("introend")} onoutrostart={() => log("outrostart")} onoutroend={() => log("outroend")}></div>
{:else if show && kind === "fly"}
  <div id="box" in:fly={{ x: 100, y: -20, duration: 100, easing: cubicOut }} out:fade={{ duration: 50 }}></div>
{:else if show && kind === "scale"}
  <div id="box" transition:scale={{ start: 0.5, duration: 100 }}></div>
{:else if show && kind === "slide"}
  <div id="box" class="padded" transition:slide={{ duration: 100 }}><p>Sliding</p></div>
{:else if show && kind === "delay"}
  <div id="box" in:fade={{ delay: 50, duration: 50 }}></div>
{:else if show && kind === "blur"}
  <div id="box" transition:blur={{ duration: 100 }}></div>
{:else if show && kind === "draw"}
  <svg id="art" width="100" height="100" viewBox="0 0 100 100"><path d="M0 50 L100 50" stroke="red" in:draw={{ duration: 100 }}></path></svg>
{:else if show && kind === "tick"}
  <p id="box" in:typewriter={{ duration: 100 }}>Hello</p>
{:else if show && kind === "tickstyle"}
  <div id="box" in:grow={{ duration: 100 }}></div>
{:else if show && kind === "math"}
  <div id="box" style="--peak: 0.5" in:math={{ duration: 100 }}></div>
{:else if show && kind === "probe"}
  <div id="box" class="probe" bind:this={probe}></div>
{/if}

<style>
  div {
    width: 100px;
    height: 40px;
    opacity: 0.8;
  }
  .padded {
    padding: 10px;
    height: auto;
  }
  p {
    height: 20px;
  }
  .probe {
    padding: 4px 6px;
    border: 2px solid red;
    transform: translate(10px, 5px) rotate(90deg) scale(2);
    transform-origin: left top;
  }
</style>
