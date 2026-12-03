<script lang="ts">
  // "Leave the match?" (ADR 0668): a screen (route `leave`) the HUD script pushes on the `leave` action (Escape, Start)
  // and pops on it again; the UI's cancel (Escape, the east button) closes it too. `choice`, the `LeaveChoice` on its node
  // (ADR 0681, written by scripts/hudSystems.ts), says whether the match has a harbour to go back to (as authored, yes, in
  // edit mode). Its buttons perform input actions: Leave `confirmLeave`, which the HUD script answers by leaving, and Keep
  // sailing `leave`, which closes it. Keep sailing has focus when it opens.
  import type { Readable } from "svelte/store";
  import type { LeaveChoiceValues } from "../scripts/hudData";

  let { choice, commands }: { choice: Readable<LeaveChoiceValues>; commands: { perform(action: string): boolean } } = $props();
  // svelte-ignore state_referenced_locally
  const leaveChoice = choice;
  const canLeave = $derived($leaveChoice.canLeave);
  const detail = $derived(canLeave ? "A bot takes your ship's place." : "This match has no harbour to go back to.");
</script>

<div id="leave">
  <div id="leave-box">
    <span class="title">Leave the match?</span>
    <span class="detail" text={detail}></span>
    <div id="leave-buttons">
      <button id="leave-go" class:hidden={!canLeave} onclick={() => commands.perform("confirmLeave")}><span>Leave</span></button>
      <button id="leave-stay" onclick={() => commands.perform("leave")}><span>Keep sailing</span></button>
    </div>
    <span id="leave-hint">Esc: keep sailing</span>
  </div>
</div>

<style>
  #leave {
    --gold: rgb(100%, 90%, 60%);
    --text: rgb(95%, 93%, 85%);
    --flag: rgb(100%, 85%, 40%);
  }
  .hidden { display: none; }
  #leave {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
    height: 100%;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    background-color: rgba(0, 0, 0, 0.45);
  }
  #leave-box {
    flex-direction: column;
    align-items: center;
    gap: 14px;
    padding: 24px;
    border-radius: 12px;
    background-color: rgba(7%, 10%, 14%, 0.95);
    border-width: 2px;
    border-color: var(--flag);
  }
  #leave-box .title { font-size: 30px; color: var(--gold); font-weight: bold; text-align: center; }
  #leave-box .detail { font-size: 17px; color: var(--text); text-align: center; }
  #leave-buttons { gap: 14px; }
  #leave-buttons button { width: 170px; height: 48px; border-radius: 8px; font-size: 20px; font-weight: bold; }
  #leave-go { background-color: rgb(70%, 20%, 15%); color: rgb(100%, 97%, 92%); }
  #leave-go:hover { background-color: rgb(82%, 28%, 20%); }
  #leave-go:pressed { background-color: rgb(55%, 14%, 10%); }
  #leave-stay { background-color: rgb(85%, 60%, 18%); color: rgb(10%, 7%, 3%); }
  #leave-stay:hover { background-color: rgb(95%, 70%, 26%); }
  #leave-stay:pressed { background-color: rgb(65%, 45%, 12%); }
  #leave-hint { font-size: 13px; color: rgba(80%, 85%, 90%, 0.8); text-align: center; }
</style>
