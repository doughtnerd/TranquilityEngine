# 0658. A debug link peer says when it closed and takes several error listeners

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0376, 0403, 0404, 0417, 0617

## Context

Wave 35 took a second look at the debug link on both sides (`engine/debugLink/`, `editor/debugLink/`,
`studio/debugLink/`, the audio link client). Three faults and one copy came out of it:

- **An upload the link closed under waited for good.** A `DebugLinkPeer` drops its subscriptions without a word when
  it closes. The audio link client counted on its caller to call `linkClosed`. The Studio's build session does, but
  a one-off client doesn't: `fetchBuildAudio` (download a build's audio into a set) made its own client. When the
  build went between a `build.file` reply and its chunks, the download never settled, and nor did a follow on such a
  client.
- **The Mixer wiped the link's error recorder.** A peer had one `onError` slot. The editor link set it to keep the
  build's last link error (it logs "… closed the link: <why>" on the close). The Studio's Mixer (`remoteMix.ts`)
  overwrote it to report command refusals, and set it to `null` when disposed. After the first live mix edit the
  Studio never said why a build closed the link.
- **Builds the link connected to, or that joined an offered room, never said why they closed.** Only the listener's
  `onClose` logged the recorded error. The connectors' and the offered room's `onClose` just forgot the build, and the
  connectors' peers had no recorder at all.
- **Two readings of "this machine".** `engine/debugLink/session.ts` had `sameMachineRemote` and a private
  `remoteHost`. `editor/debugLink/debugLinkLogic.ts` had its own `remoteHost` and `isLocalRemote`, the same rules
  written again.

## Decision

We will:

- **Give `DebugLinkPeer` a `whenClosed: Promise<string>`.** It resolves with `closedReason` once the peer closes,
  however it closed. It settles a microtask after the close is handled, so the listener's or connector's `onClose`
  runs first.
- **Have the audio link client cut on it.** The first request, upload or follow that can be cut watches
  `peer.whenClosed` and calls `linkClosed("The build is gone (<reason>).")`. A caller that calls `linkClosed` from
  its own close handler gets there first, so its reason stands. `AudioLinkPeer` now includes `whenClosed`.
- **Replace `DebugLinkPeer.onError` with `listenErrors(on): () => void`.** Any number of listeners hear errors that
  answer no request or subscription. Each call returns its own stop. The editor link and the Mixer each add one.
- **Handle every close in the editor link in one place (`gone`).** The listener, both connectors and the offered room
  all log the recorded link error, then forget the build. Peers from the connectors record link errors too.
- **Move the "where from" reading to `engine/debugLink/remote.ts`** (`remoteHost`, `sameMachineRemote`). The session's
  and the editor's copies are deleted. `isLocalRemote(remote)` is now `sameMachineRemote(remote)`.

## Alternatives considered

- **Call each watch's `onError` when the peer closes.** That ends every follow with the peer's reason before the
  Studio's build session can give its own ("the link to X closed (…)"), which its screens show. The promise settles
  after the close handlers, so it changes nothing where a caller already calls `linkClosed`.
- **Give `fetchBuildAudio` the session's client.** That fixes one caller. The next one-off client would hang the same
  way.
- **Chain the previous `onError` in the Mixer.** That still leaves one writable slot that any screen can clear.

## Consequences

**Positive**
- An upload or follow on a link that closed always ends, as `closed`, with or without a `linkClosed` call.
- The Studio says why a build closed the link after live mix edits. Builds connected by code or through a room say why
  as well.
- One reading of a connection's origin for both listening sides and the tools' views.

**Negative / costs**
- `DebugLinkPeer.onError` is gone. Plugins that reach peers through the SDK's `editorDebugLink()` use
  `listenErrors`. No plugin in the repository used `onError`.
- A client that ran an operation keeps one small callback on the peer's promise until the peer closes.

## Deprecates

`DebugLinkPeer.onError` is removed. `debugLinkLogic.ts`'s `remoteHost` and `isLocalRemote`, and `session.ts`'s
`sameMachineRemote`, are removed and replaced by `engine/debugLink/remote.ts`.

## Open questions

- Large reliable samples have no backpressure. The session sends up to `RELIABLE_SAMPLES_PER_FRAME` messages per
  subscription each due frame, whatever the socket has buffered. A take upload over a link slower than about 15 MB/s
  buffers most of the take in the build's socket. The `Transport` interface has no buffered-amount query to throttle
  on. That is an `engine/net` decision.

## References

- `src/engine/debugLink/client.ts`, `remote.ts`, `session.ts`, `host.ts`
- `src/editor/debugLink/editorLink.ts`, `debugLinkLogic.ts`, `playBuild.ts`
- `src/plugins/audio/editor/debugLink/audioLinkClient.ts`
- `src/studio/screens/mixer/remoteMix.ts`, `src/studio/runtime/buildAudioSets.ts`

## As built

- `audioLinkClient.test.ts`: "is cut by the peer closing when nobody calls linkClosed (a one-off download), with the
  peer's reason"; "an upload the link closes under ends as closed, though nobody calls linkClosed". Both wait for good
  before the fix.
- `editorLink.test.ts`: "still says why a build closed the link after a screen listened for its errors and stopped (the
  Studio's Mixer)". With the single `onError` slot, the screen's stop cleared the link's recorder, and nothing was
  logged.
- `session.test.ts`: several error listeners and a stop; `whenClosed` settles after the listener's `onClose`, with
  the reason.
- `remote.test.ts`: the moved readings, with the machine's own addresses (IPv4-mapped too).
