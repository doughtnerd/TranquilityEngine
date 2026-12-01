// What a window's preview is holding (ADR 0633): the one component it plays on (the Animation window's Animator, the
// Timeline window's TimelineDirector) and every field the versions it showed there animate. The windows' sessions show
// through it, so turning the preview off, or the window binding something else while it previews (another node
// selected, the scene reopened, another clip or nested timeline shown), lets go of exactly the component it was showing
// on and puts back every field it wrote, as the scene holds them, before anything else is shown.
import { parseFieldPath, resolveNodePath } from "../../../../engine/animation/bindingPath";
import type { Binding } from "../../../../engine/animation/tracks";
import type { GameObject } from "../../../../engine/core/GameObject";
import { editor, type OpenScene } from "../../../../editor/sdk";

/** Where a preview shows: the component it plays on, in `scene`, with bindings relative to `node`. */
export interface PreviewPlace<H> {
  readonly holder: H;
  readonly scene: OpenScene;
  readonly node: GameObject;
}

const bindingKey = (b: Binding) => `${b.nodePath}|${b.component}|${b.field}`;

/** One window's preview hold: `letGo` ends the play on a holder; `bindingsOf` lists the fields a shown value animates. */
export class PreviewHold<H, V> {
  private held: { place: PreviewPlace<H>; value: V | null; readonly bindings: Map<string, Binding> } | null = null;

  constructor(private readonly letGo: (holder: H) => void, private readonly bindingsOf: (value: V) => readonly Binding[]) {}

  /**
   * About to show `value` on `place` (null: there's nothing to show on now). A different holder (or scene) than the one
   * held is let go first, its fields put back.
   */
  showing(place: PreviewPlace<H> | null, value: V | null): void {
    const held = this.held;
    if (held && (!place || place.holder !== held.place.holder || place.scene !== held.place.scene)) this.release();
    if (!place || value === null) return;
    const now = (this.held ??= { place, value: null, bindings: new Map() });
    now.place = place;
    if (now.value === value) return;
    now.value = value;
    for (const b of this.bindingsOf(value)) now.bindings.set(bindingKey(b), b);
  }

  /** Let go of the holder shown on (if any) and put back every field the shown versions animate. */
  release(): void {
    const held = this.held;
    this.held = null;
    if (!held) return;
    this.letGo(held.place.holder);
    restoreBindings(held.place.scene, held.place.node, [...held.bindings.values()]);
  }
}

/** Put the fields `bindings` name (nodes relative to `root`) back to what the open scene holds, after a preview wrote them. */
export function restoreBindings(scene: OpenScene, root: GameObject, bindings: readonly Binding[]): void {
  for (const b of bindings) {
    if (!b.component) continue;
    const node = resolveNodePath(root, b.nodePath);
    const path = node && scene.sync.pathOf(node);
    if (!node || !path) continue;
    const field = parseFieldPath(b.field).head;
    const [id, ...inner] = path;
    const stored = inner.length ? scene.doc.overrideValue(id!, inner, b.component, field) : scene.doc.fieldValue(id!, b.component, field);
    if (stored !== undefined) editor.scene.writeField({ node, type: b.component }, field, stored);
  }
}
