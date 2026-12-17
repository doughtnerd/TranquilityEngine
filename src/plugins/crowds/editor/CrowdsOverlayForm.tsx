// The Scene toolbar's Crowds popover (ADR 0786 §4.10, T27): what the crowd overlay (`crowdsOverlay.ts`) draws, and the
// tier colours' legend.
import { theme } from "../../../editor/sdk";
import type { CrowdDebugView } from "./crowdsView";
import { crowdDebugView, TIER_NAMES, TIER_TOKENS } from "./crowdsOverlay";
import "./crowds.css";

const OPTIONS: readonly [CrowdDebugView, string][] = [["none", "Off"], ["lanes", "Lanes"], ["tiers", "Agents by tier (playing)"], ["both", "Lanes and agents"]];

export function CrowdsOverlayForm() {
  const tokens = theme.value;
  return (
    <div class="snap-form crowd-overlay-form">
      {OPTIONS.map(([value, label]) => (
        <label class="snap-row check" key={value}>
          <input type="radio" name="crowd-overlay" aria-label={label} checked={crowdDebugView.value === value} onChange={() => (crowdDebugView.value = value)} />
          <span>{label}</span>
        </label>
      ))}
      <div class="crowd-legend" aria-label="Tier colours">
        {TIER_NAMES.map((name, t) => [<span key={`s${t}`} class="crowd-swatch" style={{ background: String(tokens[TIER_TOKENS[t]!]) }} />, <span key={`n${t}`}>{name}</span>])}
      </div>
    </div>
  );
}
