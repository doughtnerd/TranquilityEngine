// The Scene toolbar's Partition popover (ADR 0786 §1.8, T26): the scene view's partition debug view.
import { partitionDebugView } from "./partitionOverlay";
import type { PartitionDebugView } from "./partitionView";

const CHOICES: readonly { view: PartitionDebugView; label: string; title: string }[] = [
  { view: "none", label: "Off", title: "Draw no partition lines" },
  { view: "cells", label: "Cells", title: "Cell borders: by level while editing, by streaming state while playing (grey unloaded, yellow loading, blue loaded, green active)" },
  { view: "hlod", label: "HLOD", title: "HLOD proxies' borders, a colour per layer" },
];

export function PartitionViewForm() {
  return (
    <div class="snap-form partition-view-form" role="radiogroup" aria-label="Partition debug view">
      {CHOICES.map((c) => (
        <label key={c.view} class="snap-row check" title={c.title}>
          <input type="radio" name="partition-debug-view" checked={partitionDebugView.value === c.view} aria-label={c.label} onChange={() => (partitionDebugView.value = c.view)} />
          <span>{c.label}</span>
        </label>
      ))}
    </div>
  );
}
