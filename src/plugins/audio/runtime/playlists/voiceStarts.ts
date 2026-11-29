/**
 * How a playlist instance starts one voice (ADR 0342, 0343, 0351, 0354, 0360, 0362): a sample entry through the clip
 * resolver and the package registry (localised, trimmed, offset, reversed, looped), or a generator patch resolved for
 * this trigger and played by the backend. Each is dressed in the tree's levels and recorded by `VoiceLevels`.
 */
import { mixer } from "../../../../engine/audio/mixer";
import type { SampleEntry } from "../../../../engine/audio/playlist/types";
import type { Curve } from "../../../../engine/core/curve";
import { mediaPlay } from "../media/packages";
import { generatorsNeedTheCore, isPendingCoreBackend, audioBackend, type AudioReason, type AudioVoice, type PlayRequest } from "../backend";
import { clipDuration, clipRequest, localiseClip, SAMPLE_END_FADE, samplePass, samplePlan } from "../clipResolver";
import type { AutomationSink } from "../automation";
import { warnOnce } from "../core/handle";
import { audioLanguage, noteLocalisedVoice, noteMissingLanguage } from "../localisation/languageState";
import { generatorBindings, resolveGeneratorPlay } from "./generatorVoice";
import type { Ctx, GeneratorPlay, LoopRun, PVoice } from "./liveNode";
import { loadGenerator } from "./loader";
import { heldLoop, loopFor, offsetInto, startLoop, type LoopParameters } from "./sampleLoops";
import type { VoiceLevels } from "./voiceLevels";

/** What starting a voice needs of its instance. */
export interface StartHost extends LoopParameters {
  readonly levels: VoiceLevels;
  readonly group: number;
  readonly untilStopped: boolean;
  /** `EventOptions.offset` while the instance's start resolves its tree, else 0. */
  readonly startOffset: number;
  random(): number;
  curveId(curve: Curve): number | null;
  schedule(at: number, run: () => void): void;
  /** Why a sample it picked played nothing (the handle's `reason` once no voice plays). */
  refuse(reason: AudioReason): void;
  sink(): AutomationSink;
  /** The file's length in seconds, null when unknown. */
  clipLength(path: string): number | null;
}

/**
 * Plays one sample entry below `ctx`: the clip resolver's request (with the sample's normalisation gain), its pass
 * (`samplePass`: the trimmed start and end, as every play of a sample), its loops, the tree's levels. `loopOverride`
 * replaces the entry's loop (null: none; omitted: the entry's).
 */
export function playSampleVoice(host: StartHost, entry: SampleEntry, ctx: Ctx, loopOverride?: LoopRun | null): PVoice | null {
  const path = entry.sample;
  // ADR 0354 §2–§3: a localised sample plays its file in the current language's chain (the clip resolver swaps it);
  // none in the chain: nothing plays, with reason `missingLanguage`.
  const local = localiseClip(path);
  if (local === null) {
    host.refuse("missingLanguage");
    noteMissingLanguage(path, audioLanguage());
    return null;
  }
  const plan = samplePlan(path);
  const trim = entry.trim ?? plan.trim;
  const loop = loopOverride !== undefined ? loopOverride : loopFor(entry, plan, trim, host.untilStopped, host);
  const looping = loop !== null && loop.looping;
  let req: PlayRequest;
  try { req = clipRequest(path, looping, ctx.bus); } catch (e) {
    warnOnce(`playlist:sample:${path}`, `[myco] ${ctx.where}: the sample "${path}" can't play (${e instanceof Error ? e.message : String(e)}).`);
    return null;
  }
  const d = host.levels.dress(req, ctx);
  // ADR 0362 item 3: a reversed play reads its trim backwards, from its end down to its start (the sequence offsets it
  // itself, so `EventOptions.offset` never applies), decoded whole when the sample streams.
  const pass = ctx.reverse ? reversePass(req, path, trim) : (() => {
    // `EventOptions.offset` (only while the instance starts): begin that far into the (trimmed) sound, wrapped into the
    // loop when it loops; a one-pass sample it would already have finished doesn't play.
    const from = trim ? trim[0] : 0;
    const skip = host.startOffset > 0 ? offsetInto(host.startOffset, from, trim, loop, host.clipLength(path)) : 0;
    if (skip === null) return null;
    // ADR 0342: the pass every play of a sample makes (`samplePass`): a trimmed start, sample-exact (a start offset, not a seek).
    const forward = samplePass(path, trim, skip);
    if (forward.offset > 0) req.offset = forward.offset;
    else delete req.offset;
    return forward;
  })();
  if (pass === null) return null;
  let voice: AudioVoice | null;
  // ADR 0351 §7: through the package registry (the strict rule; an unload stops the voice).
  try { voice = mediaPlay(req); } catch { voice = null; }
  if (!voice) return null;
  if (local.language !== null) noteLocalisedVoice(voice, local.language);
  const bindings = host.levels.bindStarted(voice, ctx, d, d.timed.bindings);
  startLoop(host.sink(), voice, host.group, loop);
  const length = pass.length !== null ? pass.length / d.base.pitch : null;
  const v = host.levels.adopt(voice, req, ctx, d, path, bindings, loop, length);
  // A trim that ends before the file does: stop there (after a release, a held loop plays out to it too).
  if (pass.early && length !== null && !looping) {
    const end = d.start + length;
    host.schedule(end, () => { if (!v.leaving && !v.loop?.looping) { v.leaving = true; voice!.stop(SAMPLE_END_FADE); } });
  }
  return v;
}

/**
 * ADR 0360 §5 (G3): plays one generator voice below `ctx`. The patch (a linked `*.generator.json` read now, or the
 * embedded one) is resolved for this trigger from the World's seeded generator, in pick order (the noise seed when it
 * has none, `vary`, a silence's length), so a take replays it. The voice takes the tree's levels as a sample does
 * (pitch transposes every frequency; voice curves, time parameters, spatial, buses and submixes apply), its `gen:`
 * curves become AUTOMATE target-5 bindings, and it ends by its envelope, its `length` (a sequence clip's end folded in)
 * or, when it is endless or the playlist plays `untilStopped` (the PLAY loop flag), at the instance's release.
 */
export function playGeneratorVoice(host: StartHost, play: GeneratorPlay, ctx: Ctx): PVoice | null {
  const linked = typeof play.generator === "string" ? play.generator : null;
  const body = typeof play.generator === "string" ? loadGenerator(play.generator) : play.generator;
  if (!body) return null;
  // A backend that can't play generators plays nothing, one warning per kind (the core plays them as voices, the
  // Babylon fallback as offline renders). The pending backend forwards the play to the core at the hand-over.
  const backend = audioBackend();
  if (!backend.generators && !isPendingCoreBackend(backend)) {
    warnOnce(`generators:${body.kind}`, generatorsNeedTheCore(body.kind));
    return null;
  }
  const plan = resolveGeneratorPlay(body, () => host.random(), play.keyOffAfter);
  // PLAY's loop flag: endless until key-off (a blip re-triggers), as an `untilStopped` playlist's samples loop until
  // released. A sequence clip ends at its own time instead.
  const looping = host.untilStopped && play.keyOffAfter === undefined;
  const loop: LoopRun | null = looping || plan.endless ? heldLoop() : null;
  const path = linked ?? `${ctx.where}#${body.kind}`;
  const req: PlayRequest = { path, url: "", loop: looping, stream: false, bus: mixer.resolveOutput(ctx.bus), volume: 1, generator: plan.source };
  const d = host.levels.dress(req, ctx);
  let voice: AudioVoice | null;
  try { voice = backend.play(req); } catch { voice = null; }
  if (!voice) return null;
  const own = generatorBindings(body.kind, ctx.genCurves ?? [], d.timed.bindings, (n) => host.paramRef(n), (c) => host.curveId(c), ctx.where);
  const bindings = host.levels.bindStarted(voice, ctx, d, own);
  return host.levels.adopt(voice, req, ctx, d, path, bindings, loop, looping ? null : plan.seconds);
}

/** ADR 0360 §5: a playing generator voice's parameters change (hot reload), through the backend's `generators`. */
export function setGeneratorVoiceParams(v: PVoice, params: ReadonlyMap<number, number>, seconds: number): void {
  audioBackend().generators?.setParams(v.voice, params, seconds);
}

/**
 * ADR 0362 item 3: the pass of a reversed play of `path` over `trim` (null: the whole file): the request reads
 * backwards from the trim's end (its `offset`; 0 is the file's end) and, decoded whole, never streams. Its length is
 * the trim's; `early` when it must stop before the file's start (the trim starts after 0).
 */
function reversePass(req: PlayRequest, path: string, trim: [number, number] | null): { offset: number; length: number | null; early: boolean } {
  const fileLength = clipDuration(path);
  const from = trim ? Math.max(0, trim[0]) : 0;
  const to = trim ? Math.min(trim[1], fileLength ?? Infinity) : (fileLength ?? Infinity);
  req.reverse = true;
  req.stream = false;
  if (Number.isFinite(to) && (fileLength === null || to < fileLength - 1e-6)) req.offset = to;
  else delete req.offset;
  return { offset: Number.isFinite(to) ? to : 0, length: Number.isFinite(to) ? Math.max(0, to - from) : null, early: from > 1e-6 };
}
