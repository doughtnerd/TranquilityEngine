// Under a DecalProjector's fields in the Inspector (ADR 0395): the built-in material's rows (`texture`, and ADR 0785
// §6.7's maps, roughness and metalness) greyed while a material is set (the material's own values draw then), with a note; and a note when the box is flat on an axis (it projects nowhere).
import { useLayoutEffect, useRef } from "preact/hooks";
import { sectionField, type InspectorSectionProps } from "../../../editor/sdk";
import "./decals.css";

/** Marks the card's rows for `fields` greyed (or clears them): the Inspector owns the rows, so this sets an attribute it never touches. */
function greyRows(card: Element | null, titles: readonly string[], greyed: boolean): void {
  if (!card) return;
  for (const label of card.querySelectorAll<HTMLElement>(".fields .label-cell > label")) {
    if (!titles.includes(label.title)) continue;
    for (const cell of [label.parentElement, label.parentElement?.nextElementSibling]) {
      if (!cell) continue;
      if (greyed) cell.setAttribute("data-decals-greyed", "");
      else cell.removeAttribute("data-decals-greyed");
    }
  }
}

/** The fields only the built-in decal material uses: greyed while a material asset is set. */
const BUILT_IN_ONLY: readonly string[] = ["texture", "normalMap", "maskMap", "roughness", "metallic"];

const vec3 =(v: unknown): [number, number, number] => (Array.isArray(v) ? [Number(v[0] ?? 0), Number(v[1] ?? 0), Number(v[2] ?? 0)] : [1, 1, 1]);

export function DecalProjectorSection({ info }: InspectorSectionProps) {
  const root = useRef<HTMLDivElement>(null);
  const material = String(sectionField(info, "material") ?? "");
  const size = vec3(sectionField(info, "size"));
  // The built-in material's own rows (ADR 0785 §6.7 adds its normal map, mask map, roughness and metalness).
  const titles = info.fields.filter((f) => BUILT_IN_ONLY.includes(f.name)).map((f) => f.options?.description || f.name);
  useLayoutEffect(() => {
    const card = root.current?.closest("section") ?? null;
    greyRows(card, titles, material !== "");
    return () => greyRows(card, titles, false);
  }, [material, titles.length]);
  const flat = size.some((s) => Math.abs(s) < 1e-4);
  return (
    <div class="decals-section" ref={root} aria-label="Decal projector notes">
      {material !== "" && <p class="decals-note">The material's own textures draw: the greyed rows are for the built-in decal material.</p>}
      {flat && (
        <p class="decals-note decals-note-warning" role="status">
          The box is flat on an axis, so the decal covers nothing. Give Size some depth.
        </p>
      )}
    </div>
  );
}
