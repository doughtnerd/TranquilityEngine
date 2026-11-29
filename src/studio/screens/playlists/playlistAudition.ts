// The Playlists screen's audition (ADR 0343, 0362, 0517): what Trigger plays for the open playlist and why it can't,
// Trigger, Stop, Pause / Resume and Release over the runtime's handles, the test values sent to the runtime, the Switch
// label change heard while auditioning, and the voice log polled from the runtime's debug snapshot (also while a
// sequence's own transport plays).
import { effect, signal } from "@preact/signals";
import { status } from "../../../editor/state";
import { isLabelled, parameterGameValue, type ParameterDef } from "../../../engine/audio/parameters";
import type { PlaylistAsset } from "../../../engine/audio/playlist/types";
import { matchChangeRule } from "../../../engine/audio/playlist/switchRules";
import type { AudioEventHandle } from "../../../plugins/audio/runtime";
import { audioHost } from "../../shell/studioServices";
import { effectiveOutput } from "./playlistPaths";
import { ancestorsOf, auditionAsset, auditionPathOf, serveAudition } from "./auditionSource";
import { markTrigger, triggerRows, triggerSpan, updateLog, voicesNow, type DebugSnapshot } from "./voiceLog";
import { playback as sequencePlayback, sequenceContext } from "./sequence/sequenceState";
import {
  allParameters, audioNow, frozen, globalParameters, lastChange, loadPlaylist, localParameters, logCursor, openBody, openName, openFile, openPath, playingNow, target, testValues, triggerMark, voiceLog,
} from "./playlistsScreen";

const handles = new Set<AudioEventHandle>();
let poller: ReturnType<typeof setInterval> | null = null;
let idlePolls = 0;
/** The file the log follows. */
let logAsset: string | null = null;

/** Something the audition started still plays. */
export const auditioning = signal(false);

/** What Trigger plays: a playlist by path (with the value to serve there, for a nested one), or a sample. */
export type AuditionTarget = { readonly kind: "file"; readonly path: string; readonly nested?: PlaylistAsset } | { readonly kind: "sample"; readonly path: string };

/**
 * What Trigger plays for the open playlist (UI pass Q7, PB4): the file, or the open nested playlist itself (served
 * under its audition path, `auditionSource.ts`), an embedded Clip its sample directly. Null when there's nothing to
 * play: a playlist with no entries yet, or a generator Clip (it auditions in the Generator editor, ADR 0360).
 */
export function auditionTarget(): AuditionTarget | null {
  const t = target.peek();
  const b = openBody.peek();
  const path = openPath.peek();
  if (!t || !b || !path) return null;
  if (b.type !== "sequence" && b.entries.length === 0) return null;
  if (t.indices.length && b.type === "clip") {
    const s = b.entries[0];
    return s?.kind === "sample" ? { kind: "sample", path: s.sample } : null;
  }
  if (t.indices.length === 0) return { kind: "file", path: t.file };
  const out = effectiveOutput(path, loadPlaylist);
  const root = openFile.peek();
  return { kind: "file", path: auditionPathOf(t.file, t.indices), nested: auditionAsset(b, out.bus, localParameters.peek(), root ? ancestorsOf(root, t.indices) : []) };
}

/** Why Trigger is off for the open playlist, or null when it plays (the player bar's tooltip). */
export function triggerOffReason(): string | null {
  const b = openBody.peek();
  if (!b || auditionTarget()) return null;
  return b.type === "clip" && b.entries.length ? "This Clip plays a generator: audition it in the Generator editor" : b.type === "clip" ? "Choose a sample for this Clip to trigger it" : "Add entries to this playlist to trigger it";
}

/** Labelled test values as labels (the runtime takes labels by name). */
function parameterOptions(defs: readonly ParameterDef[]): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  for (const d of defs) {
    const v = testValues.peek()[d.name];
    if (v === undefined) continue;
    out[d.name] = parameterGameValue(d, v);
  }
  return out;
}

/** Trigger the open playlist (Space). */
export function trigger(): void {
  const what = auditionTarget();
  const host = audioHost();
  if (!what) return;
  // Trigger while paused starts fresh: the held voices go, the views come back to life.
  if (frozen.peek()) {
    stopAudition();
    frozen.value = null;
  }
  lastChange.value = null;
  // Global test values go to the runtime first, so the trigger picks with them.
  for (const [name, value] of Object.entries(parameterOptions(globalParameters.peek()))) host.audio.setParameter(name, value);
  if (what.kind === "file" && what.nested) serveAudition(what.path, what.nested);
  // A Clip's sample plays through the playlist runtime too (`Audio.play` takes a sample), so Pause holds it as well.
  const h = what.kind === "file" ? host.audition(what.path, { parameters: parameterOptions(localParameters.peek()) }) : host.audition(what.path);
  if (!h) {
    status.value = { kind: "info", text: host.state.peek().kind === "failed" ? "The audio core isn't running, so nothing plays." : `Nothing played: ${what.path} was refused (Plays now says why).` };
  } else handles.add(h);
  if (logAsset !== (what.kind === "file" ? what.path : null)) {
    logAsset = what.kind === "file" ? what.path : null;
    voiceLog.value = [];
  }
  startTrigger();
}

/** A new trigger: the strip starts over with this trigger's voices and the playhead follows it live from the start. */
function startTrigger(): void {
  const before = voiceLog.peek();
  logCursor.value = null;
  triggerMark.value = markTrigger(before, Number.POSITIVE_INFINITY);
  startPolling();
  triggerMark.value = markTrigger(before, audioNow.peek());
}

/** Stop every voice the audition started (a 120 ms fade). */
export function stopAudition(): void {
  for (const h of handles) h.stop(0.12);
  handles.clear();
  audioHost().stopAll(0.12);
  if (frozen.peek()) {
    frozen.value = null;
    logCursor.value = null;
  }
}

/** Pause (W14.2): pause the audition's playbacks where they are and freeze Plays now, Voices and the log's cursor there. */
export function pauseAudition(): void {
  if (frozen.peek()) return;
  frozen.value = { log: voiceLog.peek(), now: playingNow.peek(), time: audioNow.peek() };
  logCursor.value = audioNow.peek();
  for (const h of handles) h.pause();
}

/** Resume: the playbacks continue from where they held and the views follow them live. */
export function resumeAudition(): void {
  if (!frozen.peek()) return;
  frozen.value = null;
  logCursor.value = null;
  for (const h of handles) h.resume();
}

/** Key-off: held loops end by their exit settings, a Blend's envelope releases; the playhead follows live again. */
export function releaseAudition(): void {
  logCursor.value = null;
  for (const h of handles) h.release();
}

/** A test value changed: globals go to the runtime, locals to the playing instances. */
export function setTestValue(name: string, value: number | null): void {
  noteSwitchChange(name, value);
  const next = { ...testValues.peek() };
  if (value === null) delete next[name];
  else next[name] = value;
  testValues.value = next;
  const def = allParameters.peek().find((d) => d.name === name);
  if (!def) return;
  const v = parameterGameValue(def, value ?? undefined);
  if (localParameters.peek().some((l) => l.name === name)) {
    for (const h of handles) h.setParameter(name, v);
  } else audioHost().audio.setParameter(name, v);
}

/** While auditioning a Switch, its parameter's label changing: which rule applies (W8.5), for the rules table and Plays now. */
function noteSwitchChange(name: string, value: number | null): void {
  const b = openBody.peek();
  const s = b?.type === "switch" ? b.switch : null;
  if (!s || s.parameter !== name || !auditioning.peek()) return;
  const def = allParameters.peek().find((d) => d.name === name);
  if (!def || !isLabelled(def)) return;
  const from = parameterGameValue(def, testValues.peek()[name]) as string;
  const to = parameterGameValue(def, value ?? undefined) as string;
  if (from === to) return;
  const rule = matchChangeRule(s.rules, from, to);
  lastChange.value = { playlist: openName.peek(), from, to, rule: rule ? s.rules.indexOf(rule) : -1, change: rule ?? s.onChange };
}

function startPolling(): void {
  idlePolls = 0;
  auditioning.value = true;
  poller ??= setInterval(poll, 100);
  poll(); // read at once, also when already polling (a new play's voices show without waiting for the next poll)
}

function poll(): void {
  for (const h of handles) if (!h.playing) handles.delete(h);
  let snap: DebugSnapshot | null = null;
  try {
    snap = audioHost().audio.debug() as unknown as DebugSnapshot;
  } catch {
    snap = null;
  }
  if (snap && logAsset) {
    voiceLog.value = updateLog(voiceLog.peek(), snap, logAsset);
    playingNow.value = voicesNow(snap, logAsset);
    audioNow.value = snap.time;
  }
  const busy = handles.size > 0 || playingNow.peek().length > 0;
  // The trigger ended (by itself, Release or Stop): the playhead goes back to its start, ready to scrub or trigger again.
  if (auditioning.peek() && !busy && !frozen.peek()) {
    const span = triggerSpan(triggerRows(voiceLog.peek(), triggerMark.peek()), triggerMark.peek(), audioNow.peek());
    if (span) logCursor.value = span[0];
  }
  auditioning.value = busy;
  if (busy) idlePolls = 0;
  else if (++idlePolls > 10 && poller) {
    clearInterval(poller);
    poller = null;
  }
}

/**
 * Follow `path`'s voices in Plays now and the Voices log, as Trigger does: a sequence's play is started by its own
 * transport (`playSequence`), and its voices are logged too (J6.3: Voices said "Trigger to start capturing" while the
 * sequence played).
 */
export function followVoices(path: string): void {
  if (logAsset !== path) {
    logAsset = path;
    voiceLog.value = [];
  }
  startTrigger();
}
effect(() => {
  if (!sequencePlayback.value) return;
  const file = sequenceContext.peek()?.file;
  if (file) followVoices(file);
});

/** Clear the voice log. */
export function clearLog(): void {
  voiceLog.value = [];
  logCursor.value = null;
  triggerMark.value = null;
}
