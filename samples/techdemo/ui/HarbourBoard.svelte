<script lang="ts">
  // The harbour master's board (station 12, ADR 0423): a world-space panel on the office's front (its UIView's mode is
  // "world"). scripts/behaviors/HarbourBoard.ts passes every text in, already translated (strings/office*.strings.json),
  // and `on`, what the buttons do. Dynamic texts go in the `text` attribute, which keeps line breaks.
  interface BoardActions {
    latency(): void;
    loss(): void;
    rebind(): void;
  }

  let {
    title = "Harbour Master",
    subtitle = "",
    latency = "",
    loss = "",
    latencyButton = "",
    lossButton = "",
    status = "",
    blue = "",
    red = "",
    farMark = "",
    rebind = "",
    debugLink = "",
    splitScreen = "",
    on = null,
  }: {
    title?: string;
    subtitle?: string;
    latency?: string;
    loss?: string;
    latencyButton?: string;
    lossButton?: string;
    status?: string;
    blue?: string;
    red?: string;
    farMark?: string;
    rebind?: string;
    debugLink?: string;
    splitScreen?: string;
    on?: BoardActions | null;
  } = $props();
</script>

<div id="board">
  <span id="title" text={title}></span>
  <span id="subtitle" text={subtitle}></span>
  <div class="row">
    <span class="setting" text={latency}></span>
    <button id="latency" onclick={() => on?.latency()}><span text={latencyButton}></span></button>
  </div>
  <div class="row">
    <span class="setting" text={loss}></span>
    <button id="loss" onclick={() => on?.loss()}><span text={lossButton}></span></button>
  </div>
  <span id="status" text={status}></span>
  <div class="legend">
    <span class="swatch blue"></span><span class="line" text={blue}></span>
  </div>
  <div class="legend">
    <span class="swatch red"></span><span class="line" text={red}></span>
  </div>
  <div class="legend">
    <span class="swatch mark"></span><span class="line" text={farMark}></span>
  </div>
  <button id="rebind" onclick={() => on?.rebind()}><span class="wrap" text={rebind}></span></button>
  <span class="note" text={debugLink}></span>
  <span class="note" text={splitScreen}></span>
</div>

<style>
  #board {
    --ink: rgb(93%, 90%, 82%);
    --dim: rgb(72%, 70%, 64%);
    --brass: rgb(88%, 70%, 36%);
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    flex-direction: column;
    gap: 10px;
    padding: 28px 34px;
    background-color: rgb(10%, 16%, 19%);
    border-width: 6px;
    border-color: var(--brass);
  }
  #title { font-size: 40px; font-weight: bold; color: var(--brass); }
  #subtitle { font-size: 19px; color: var(--dim); white-space: pre-wrap; }
  .row { flex-direction: row; align-items: center; justify-content: space-between; gap: 16px; }
  .setting { font-size: 24px; color: var(--ink); flex-grow: 1; flex-shrink: 1; }
  button { height: 44px; padding: 0 18px; border-radius: 6px; font-size: 19px; font-weight: bold; background-color: rgb(80%, 60%, 22%); color: rgb(10%, 7%, 3%); flex-shrink: 0; }
  button:hover { background-color: rgb(92%, 72%, 30%); }
  button:pressed { background-color: rgb(62%, 44%, 14%); }
  #status { font-size: 22px; color: rgb(70%, 88%, 78%); }
  .legend { flex-direction: row; align-items: center; gap: 12px; }
  .swatch { width: 18px; height: 18px; border-radius: 9px; }
  .blue { background-color: rgb(25%, 52%, 86%); }
  .red { background-color: rgb(84%, 28%, 22%); }
  .mark { background-color: rgb(100%, 78%, 30%); }
  .line { font-size: 18px; color: var(--ink); white-space: pre-wrap; }
  #rebind { align-self: stretch; height: auto; padding: 8px 18px; }
  .wrap { white-space: pre-wrap; }
  .note { font-size: 15px; color: var(--dim); white-space: pre-wrap; }
</style>
