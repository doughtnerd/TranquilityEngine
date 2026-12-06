// Under a Light's fields in the Inspector (ADR 0686, 0131): a warning when the scene mixes lights in legacy units with
// lights in physical units, which are easy to misbalance (a 1,000 lumen lamp beside a sun of intensity 1).
import { Light } from "../../engine/render/components";
import { mixesLightUnits } from "../../engine/render/exposure";
import { docVersion } from "../state";
import type { InspectorSectionProps } from "../inspectorSections";

export function LightUnitsSection({ scene }: InspectorSectionProps) {
  docVersion.value; // re-check as the scene changes
  if (!mixesLightUnits(scene.sync.world._componentsOfType(Light))) return null;
  return (
    <p class="light-units-warning" role="status">
      This scene mixes lights in legacy units with lights in physical units (lux, lumen, candela, nits). Set them all one
      way, or they will be hard to balance.
    </p>
  );
}
