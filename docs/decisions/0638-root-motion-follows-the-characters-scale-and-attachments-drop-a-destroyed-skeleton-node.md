# 0638. Root motion follows the character's scale, and attachments drop a destroyed skeleton node

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0370, 0372, 0012

## Context

Wave 31 took a second look at the animation runtime (`src/plugins/animation/runtime/`). Two things were wrong:

- **Root motion ignored scale.** The core reports each step's root delta in the character's frame (D35), in the skeleton's units. The pose is drawn under the Animator's node, so its world scale scales the pose. But `applyRootDelta` turned the delta into world space by the node's world rotation only. A character scaled 2× took strides twice as long while its node moved the unscaled distance, so its feet slid. The networked predicted root motion (`network/predicted.ts`) did the same. Unity scales root motion by the character's scale.
- **A BoneAttachment could follow a stranger.** `BoneAttachment.skeleton` names a node. When that node was destroyed, the follow pass still looked up the Skeleton by the stale handle's entity index. Entities are generational and reused (0012). A node created later on the same index, with a Skeleton of its own, then pulled the attachment to it.

## Decision

- Root translations go to world space through one function, `rootDeltaToWorld(transform, x, y, z)` in `features/playback/rootMotion.ts`. It scales the delta by the node's `worldScale` per axis, then rotates it by `worldRotation`. Every `rootMotion` mode uses it (`transform`, `characterController`, and `rigidBody` both kinematic and dynamic), and so does `animation.PredictedRootMotion`. The `RootMotion` buffer still holds the raw delta in the character's frame. The turn about +Y is unchanged.
- `skeletonFor` in `features/attachments/follow.ts` returns no Skeleton when the `skeleton` field names a destroyed node. The attachment then stays where it is, as with a node that has no Skeleton. The fix also covers `isFollowed` and `followedBones`, so a server's gameplay-only check doesn't count the wrong rig.

## Alternatives considered

- **Leave root motion unscaled and document it.** Rejected: feet slide on every scaled character, and scale is a common way to size characters.
- **Fall back to the nearest ancestor's Skeleton when the named node is gone.** Rejected: the field named one rig on purpose. Silently moving to another is the same surprise as the bug.

## Consequences

**Positive**
- Scaled characters move as far as their scaled pose shows, in every root motion mode and in network prediction on both ends.
- A destroyed rig can't hand its attachments to whatever node takes its entity next.

**Negative / costs**
- Behaviour change: scenes with scaled root-motion characters now move them farther (by their scale). `worldScale` is lossy (column lengths), so a mirrored (negative) scale moves the character as its magnitude does, and a skewed hierarchy is approximated.

## Deprecates

Nothing.

## Open questions

None.

## References

- Tests: `src/plugins/animation/runtime/features/playback.node.test.ts` ("scales the move by the node's scale…", "stops following when its skeleton node is destroyed…").
