// The Sequence Inspector on a marker (proto A9; ADR 0362, 0538): Name, At, its type, its flag colour and a note.
import { markColourCss, markColourOf } from "../../../../engine/audio/markColour";
import type { SequenceMarker } from "../../../../engine/audio/playlist/types";
import { SegmentedControl } from "../../../../editor/widgets/SegmentedControl";
import { ColourPicker, type ColourPreset } from "../../../components/ColourPicker";
import { savedColours } from "../../samples/samplesState";
import { Fld, Header, NameField, Timecode, type InspectorKit } from "./inspectorKit";
import { moveMarker, setMarkerColour, setMarkerNote, setMarkerType } from "./loopMarkerEdits";
import { markerTypeCss } from "./markerLook";

/** ADR 0362 item 4: marker flag swatches after its type's colour (theme tokens). */
const MARKER_COLOURS: readonly ColourPreset[] = [
  { name: "Amber", color: "var(--warning)" }, { name: "Cyan", color: "var(--accent)" }, { name: "Green", color: "var(--accent2)" },
  { name: "Red", color: "var(--danger)" }, { name: "Violet", color: "var(--series-6)" },
];

export function MarkerInspector({ kit, marker: m }: { readonly kit: InspectorKit; readonly marker: SequenceMarker }) {
  const { writable, runSeq } = kit;
  const typeColour = markerTypeCss(m.type);
  return (
    <div class="sq-inspector">
      <Header color={m.colour ? markColourCss(m.colour) : typeColour} kind="Marker" title={m.name} />
      <div class="sq-isec">
        <Fld label="Name"><NameField value={m.name} label="Marker name" disabled={!writable} onValue={(v) => kit.cmd.renameMarkerTo(m.id, v)} /></Fld>
        <Fld label="At"><Timecode kit={kit} label="Marker time" value={m.at} onValue={(v) => runSeq("Move marker", (q) => moveMarker(q, m.id, v))} /></Fld>
        <Fld label="Type">
          <SegmentedControl<"note" | "cue" | "exit" | "entry"> size="small" label="Marker type" value={m.type ?? "note"} onChange={(v) => writable && runSeq("Marker type", (q) => setMarkerType(q, m.id, v))}
            options={[
              { value: "note", label: "Note", title: "A note for you; the runtime ignores it" }, { value: "cue", label: "Cue", title: "Reported to the game when the playhead passes it" },
              { value: "exit", label: "Exit", title: "Music may leave here; what follows the first Exit marker is the tail that rings on" },
              { value: "entry", label: "Entry", title: "A Switch lands this point on its beat or bar; the audio before it starts early" },
            ]} />
        </Fld>
        <Fld label="Colour" title="The flag's colour on the timeline (the first swatch: its type's colour)">
          <ColourPicker label="Marker colour" value={m.colour ? markColourCss(m.colour) : typeColour} presets={[{ name: "Its type's colour", color: typeColour }, ...MARKER_COLOURS]} saved={savedColours.value} disabled={!writable}
            onChange={(css) => runSeq("Marker colour", (q) => setMarkerColour(q, m.id, css === typeColour ? null : markColourOf(css)))} onSavedChange={(list) => (savedColours.value = list)} />
        </Fld>
        <Fld label="Note" title="A note for the team; the runtime ignores it">
          <textarea class="sq-note" aria-label="Marker note" rows={3} placeholder="Add a note" value={m.note ?? ""} disabled={!writable}
            onChange={(e) => { const v = (e.currentTarget as HTMLTextAreaElement).value; if (v !== (m.note ?? "")) runSeq("Marker note", (q) => setMarkerNote(q, m.id, v)); }} />
        </Fld>
      </div>
    </div>
  );
}
