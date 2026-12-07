<script lang="ts">
  // The settings screen (plan §2.3), five tabs:
  // - Graphics: the quality tier, and a switch per effect, greyed where the tier doesn't allow it (its Graphics.tier field);
  // - Audio: a slider per mixer bus (audio.json's buses);
  // - Language: English, French or German (every text here is by key in strings/ui*.strings.json);
  // - Controls: shows the rebinding screen (a UIControlMapper on its own node, which TourGame switches with `on.showControls`);
  // - Accessibility: subtitle size and background, reduced motion.
  // Each change applies at once and is saved: scripts/settings.ts says where each one goes.
  import { Graphics, Locale, Subtitles, UIPreferences, t } from "myco";
  import "./Theme.svelte";
  import { BUSES, EFFECTS, setBusVolume, setEffect, setLanguage, setReducedMotion, setSubtitles, setTier, settings, type EffectKey } from "../scripts/settings";

  interface Actions {
    back(): void;
    showControls(show: boolean): void;
  }
  const NOTHING = () => {};
  let { on = { back: NOTHING, showControls: NOTHING } }: { on?: Actions } = $props();

  const TABS = ["graphics", "audio", "language", "controls", "accessibility"] as const;
  const SIZES = ["small", "medium", "large", "extraLarge"] as const;
  let tab = $state<(typeof TABS)[number]>("graphics");
  let tier = $state(Graphics.quality);
  let effects = $state({ ...settings().effects });
  let buses = $state({ ...settings().buses });
  let language = $state(Locale.language);
  let subtitleSize = $state(Subtitles.settings.size);
  let subtitleBackground = $state(Subtitles.settings.background);
  let reducedMotion = $state(UIPreferences.reducedMotion === true);
  // The tier's own fields, read again when the tier changes.
  const allowed = $derived.by(() => {
    void tier;
    const fields = Graphics.tier;
    return Object.fromEntries(EFFECTS.map((e) => [e.key, e.allowed(fields)])) as Record<EffectKey, boolean>;
  });

  $effect(() => on.showControls(tab === "controls"));
</script>

<div id="settings-screen" class="screen">
  <div id="settings-card" class="glass">
    <span class="heading">{t("ui.settings.title")}</span>
    <div id="settings-body">
      <nav id="tabs">
        {#each TABS as name (name)}
          <button id={`tab-${name}`} class="tab" class:selected={tab === name} onclick={() => (tab = name)}><span>{t(`ui.settings.tab.${name}`)}</span></button>
        {/each}
        <div class="grow"></div>
        <button id="settings-back" onclick={() => on.back()}><span>{t("ui.settings.back")}</span></button>
      </nav>

      <section id="page" class:hidden={tab === "controls"}>
        {#if tab === "graphics"}
          <label class="row" for="tier"><span class="label">{t("ui.settings.tier")}</span></label>
          <select id="tier" bind:value={tier} onchange={() => setTier(tier)}>
            {#each Graphics.tiers as name (name)}
              <option value={name}>{name}</option>
            {/each}
          </select>
          <span class="label">{t("ui.settings.effects")}</span>
          <div id="effects">
            {#each EFFECTS as e (e.key)}
              <label class="toggle" class:off={!allowed[e.key]}>
                <input type="checkbox" id={`effect-${e.key}`} bind:checked={effects[e.key]} interactable={String(allowed[e.key])} onchange={() => setEffect(e.key, effects[e.key])} />
                <span>{t(e.label)}</span>
                {#if !allowed[e.key]}<span class="note">{t("ui.settings.effect.offByTier")}</span>{/if}
              </label>
            {/each}
          </div>
        {:else if tab === "audio"}
          {#each BUSES as bus (bus)}
            <div class="row">
              <label class="label" for={`bus-${bus}`}>{t(`ui.settings.bus.${bus}`)}</label>
              <input type="range" id={`bus-${bus}`} min="0" max="1" step="0.05" bind:value={buses[bus]} oninput={() => setBusVolume(bus, buses[bus])} />
              <span class="value">{Math.round(buses[bus] * 100)}%</span>
            </div>
          {/each}
        {:else if tab === "language"}
          <span class="label">{t("ui.settings.language")}</span>
          {#each Locale.languages as l (l.code)}
            <label class="toggle">
              <input type="radio" name="language" id={`language-${l.code}`} value={l.code} bind:group={language} onchange={() => void setLanguage(language)} />
              <span>{l.name}</span>
            </label>
          {/each}
        {:else if tab === "accessibility"}
          <label class="label" for="subtitle-size">{t("ui.settings.subtitles.size")}</label>
          <select id="subtitle-size" bind:value={subtitleSize} onchange={() => setSubtitles({ size: subtitleSize })}>
            {#each SIZES as size (size)}
              <option value={size}>{t(`ui.settings.subtitles.size.${size}`)}</option>
            {/each}
          </select>
          <div class="row">
            <label class="label" for="subtitle-background">{t("ui.settings.subtitles.background")}</label>
            <input type="range" id="subtitle-background" min="0" max="1" step="0.05" bind:value={subtitleBackground} oninput={() => setSubtitles({ background: subtitleBackground })} />
          </div>
          <label class="toggle">
            <input type="checkbox" id="reduced-motion" bind:checked={reducedMotion} onchange={() => setReducedMotion(reducedMotion)} />
            <span>{t("ui.settings.reducedMotion")}</span>
          </label>
        {/if}
      </section>
      <section id="controls-note" class:hidden={tab !== "controls"}>
        <span class="muted">{t("ui.settings.controls.note")}</span>
      </section>
    </div>
  </div>
</div>

<style>
  #settings-screen {
    background-color: #10141f55;
    justify-content: flex-start;
    align-items: flex-start;
    padding: 48px;
  }
  #settings-card {
    width: 100%;
    height: 100%;
  }
  #settings-body {
    flex-grow: 1;
    gap: 28px;
  }
  #tabs {
    flex-direction: column;
    gap: 8px;
  }
  .tab {
    min-width: 230px;
    justify-content: flex-start;
  }
  .tab.selected {
    border: 2px solid var(--brass);
    background-color: #3c4d70;
  }
  #page,
  #controls-note {
    flex-direction: column;
    gap: 14px;
    flex-grow: 1;
  }
  #effects {
    flex-direction: column;
    gap: 8px;
  }
  .row {
    align-items: center;
    gap: 16px;
  }
  .label {
    min-width: 200px;
    color: var(--ink-muted);
    font-size: 18px;
  }
  .toggle {
    align-items: center;
    gap: 10px;
    font-size: 18px;
  }
  .toggle.off {
    opacity: 0.5;
  }
  .note {
    color: var(--ink-muted);
    font-size: 14px;
  }
  .value {
    width: 60px;
    font-size: 16px;
  }
  .grow {
    flex-grow: 1;
  }
  .hidden {
    display: none;
  }
</style>
