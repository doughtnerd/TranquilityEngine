// The Hierarchy's bone rows (ADR 0373, 0543): the tree view's adapter for the bones plugins list from a node's
// skeleton asset (`registerSkeletonBones`). Read-only: selecting one shows its pose in the Inspector.
import { pathKey } from "../document";
import { skeletonBones, type SkeletonBoneRow, type SkeletonBonesContribution } from "../contributions";
import { BONE_ROW, type HierarchyView } from "../hierarchyView";
import { inspectorTarget, selectBone } from "../inspectorTarget";
import { parseKey } from "../nodeKey";
import { setMember } from "../signalSets";
import type { OpenScene } from "../state";
import type { TreeRow } from "../widgets/TreeView";

/**
 * The bone rows under the node at `key` (ADR 0373): read-only rows the plugins' `registerSkeletonBones` list from the
 * node's skeleton asset, each closed until opened (or until a bone under it is selected). None while searching.
 */
export function boneRows(view: HierarchyView, scene: OpenScene, key: string): TreeRow[] {
  if (view.filter.value) return [];
  const path = parseKey(key);
  return skeletonBones.list().flatMap((c) => c.bones(scene, path).map((b) => boneRow(view, scene, c, path, `${BONE_ROW}${c.id}:${key}`, b)));
}

function boneRow(view: HierarchyView, scene: OpenScene, provider: SkeletonBonesContribution, path: readonly string[], parentKey: string, bone: SkeletonBoneRow): TreeRow {
  const key = `${parentKey}>${bone.name}`;
  const t = inspectorTarget.value;
  const selectedHere = t.kind === "bone" && t.provider === provider.id && pathKey(t.path) === path.join("/") ? t.bone : null;
  const holdsSelected = (b: SkeletonBoneRow): boolean => b.children.some((c) => c.name === selectedHere || holdsSelected(c));
  const open = view.boneExpanded.value.has(key) || (selectedHere !== null && holdsSelected(bone));
  return {
    key,
    label: bone.name,
    expandable: bone.children.length > 0,
    open,
    children: open ? bone.children.map((c) => boneRow(view, scene, provider, path, key, c)) : undefined,
    selected: selectedHere === bone.name,
    className: "bone-row",
    attrs: { "data-bone": bone.name },
    title: `Bone ${bone.name} of the skeleton: read from the skeleton asset, not saved in the scene. Select it to see its pose and add a BoneAttachment.`,
    icon: (
      <span class="bone-row-icon" aria-hidden="true">
        ⟡
      </span>
    ),
    setOpen: (on) => setMember(view.boneExpanded, key, on),
    select: () => selectBone(scene, [...path], bone.name, provider.id),
  };
}

