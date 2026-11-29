// The badge beside a renderer's `occlusion` field in the Inspector (ADR 0537 §6), contributed as a field adornment:
// `MeshRenderer`'s, and any other visibility-stage member type's (`SkinnedMeshRenderer`, registered by the animation
// plugin through `registerLodMemberType`), so no plugin imports another. The renderer's effective role (occluder and occludee, or occludee only) with why, from the engine's own rule
// (`occlusionRoleOf`, the one the visibility stage picks occluders with). Looked at again a few times a second, as the
// width test follows the camera.
import { useEffect, useState } from "preact/hooks";
import type { FieldAdornmentProps } from "../../../editor/sdk";
import { occlusionRoleOf } from "../../../engine/render/visibility/service";
import { occlusionMemberType as memberType, occlusionRoleText } from "./occlusionLogic";
import "./occlusion-role.css";

const REFRESH_MS = 500;

/** Shown only on a visibility-stage member's `occlusion` field; every other field row gets nothing. */
export function OcclusionRoleAdornment(props: FieldAdornmentProps) {
  if (props.field !== "occlusion" || !memberType(props.type)) return null;
  return <OcclusionRoleBadge {...props} />;
}

function OcclusionRoleBadge(props: FieldAdornmentProps) {
  const { scene, path, index, value } = props;
  const [text, setText] = useState<{ label: string; title: string } | null>(null);
  useEffect(() => {
    const look = () => {
      const node = scene.sync.nodeFor(path);
      const type = memberType(props.type);
      const renderer = node?.isValid && type ? ((node.getBehaviors(type as never)[index] as unknown as Parameters<typeof occlusionRoleOf>[0] | undefined) ?? null) : null;
      setText(renderer ? occlusionRoleText(occlusionRoleOf(renderer)) : null);
    };
    look();
    const timer = setInterval(look, REFRESH_MS);
    return () => clearInterval(timer);
  }, [scene, path, index, value, props.type]);
  if (!text) return null;
  return (
    <span class="occlusion-role" role="note" aria-label={`Occlusion role: ${text.label}`} title={text.title}>
      {text.label}
    </span>
  );
}
