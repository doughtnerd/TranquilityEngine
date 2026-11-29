// The Babylon fallback's engine and what hangs off it (ADR 0157 BB1, 0098; split out of `babylonBackend.ts` by ADR 0508):
// the AudioEngineV2 made on the page's context, one `AudioBus` per mixer bus, and the decoded sounds (clips by URL,
// ambisonic W channels, generator renders). Everything here talks to Babylon or Web Audio; the backend decides when.
//
// Babylon is imported module by module and only when a sound first plays (`createLive`'s dynamic import), so servers and
// tests that never play don't load it. Nothing of Babylon leaves the `babylon*.ts` files (ADR 0010).
import type { AudioBus, PrimaryAudioBus } from "@babylonjs/core/AudioV2/abstractAudio/audioBus";
import type { AudioEngineV2 } from "@babylonjs/core/AudioV2/abstractAudio/audioEngineV2";
import type { StaticSound } from "@babylonjs/core/AudioV2/abstractAudio/staticSound";
import type { StaticSoundBuffer } from "@babylonjs/core/AudioV2/abstractAudio/staticSoundBuffer";
import type { StreamingSound } from "@babylonjs/core/AudioV2/abstractAudio/streamingSound";
import { generatorParamIndex } from "../../../engine/audio/generators/catalogue";
import type { BusNode } from "./babylonMapping";
import { AMBISONIC_DECODE_LIMIT_BYTES, busCreationSteps, decodedBytes, planBuses, type BusPlan } from "./babylonMapping";
import type { GeneratorSource } from "./backend";

export type Sound = StaticSound | StreamingSound;

/** The engine and what hangs off it, once created. */
export interface Live {
  readonly engine: AudioEngineV2;
  readonly main: PrimaryAudioBus;
  /** One `AudioBus` per mixer bus (rebuilt by `buildBuses`). */
  buses: Map<string, AudioBus>;
  plan: BusPlan[];
  /** Unknown bus names play on this one: the first root, else the main bus. */
  rootName: string | null;
  /** Decoded clips by URL, so repeated one-shots don't refetch. */
  readonly buffers: Map<string, Promise<StaticSoundBuffer>>;
  /** Decoded clip lengths in seconds by asset path, for `clipDuration`. */
  readonly durations: Map<string, number>;
  /** ADR 0162 §8: ambisonic clips' channel 0 as a mono buffer, by URL (null: refused, already warned). */
  readonly wBuffers: Map<string, Promise<AudioBuffer | null>>;
  /** ADR 0360 §8: generator renders by patch and seed (`generatorKey`), oldest first, at most `GENERATOR_CACHE_RENDERS`. */
  readonly generatorBuffers: Map<string, Promise<AudioBuffer>>;
}

/** Babylon ramps each parameter change over this many seconds (`parameterRampDuration`); no per-call duration is needed. */
export const BUS_RAMP_SECONDS = 0.015;

/** ADR 0360 §8: the generator renders the fallback keeps (a render is ≈ 0.2 MB a second at 48 kHz). */
const GENERATOR_CACHE_RENDERS = 64;

/** Makes the engine on `audioContext` with Babylon's own resume-on-interaction, resume-on-pause and unmute UI off. */
export async function createLive(audioContext: AudioContext, volume: number): Promise<Live> {
  const { CreateAudioEngineAsync } = await import("@babylonjs/core/AudioV2/webAudio/webAudioEngine");
  const engine = await CreateAudioEngineAsync({
    audioContext,
    resumeOnInteraction: false,
    resumeOnPause: false,
    disableDefaultUI: true,
    // Every volume change (a bus's from `applyMix`, a fade step) ramps over this long instead of stepping, so a
    // mute, a solo or a ducking jump doesn't click (the removed BusGraph used a 15 ms time constant too).
    parameterRampDuration: BUS_RAMP_SECONDS,
    volume,
  });
  const main = engine.defaultMainBus ?? (await engine.createMainBusAsync("main"));
  return { engine, main, buses: new Map(), plan: [], rootName: null, buffers: new Map(), durations: new Map(), wBuffers: new Map(), generatorBuffers: new Map() };
}

/**
 * Builds one `AudioBus` per mixer bus (parents first, each at its last resolved gain), then swaps them into `live` and
 * disposes the old ones. The caller moves its voices onto the new buses (`busNode`) before they go.
 */
export async function buildBuses(live: Live, settings: readonly BusNode[], gains: ReadonlyMap<string, number>, rebind: () => void): Promise<void> {
  const plan = planBuses(settings);
  const buses = new Map<string, AudioBus>();
  for (const step of busCreationSteps(plan, gains)) {
    const outBus = step.parent !== null ? buses.get(step.parent) ?? live.main : live.main;
    buses.set(step.name, await live.engine.createBusAsync(step.name, { ...step.options, outBus }));
  }
  const old = live.buses;
  live.buses = buses;
  live.plan = plan;
  live.rootName = plan.find((b) => b.parent === null)?.name ?? null;
  rebind();
  for (const b of old.values()) {
    try {
      b.dispose();
    } catch {
      /* already gone */
    }
  }
}

/** The bus node a voice on `name` plays into: its bus, else the first root, else the main bus. */
export function busNode(live: Live, name: string): PrimaryAudioBus {
  return live.buses.get(name) ?? (live.rootName !== null ? live.buses.get(live.rootName) : undefined) ?? live.main;
}

/** The decoded clip for `url`, fetched once. */
export function staticBuffer(live: Live, url: string): Promise<StaticSoundBuffer> {
  let buffer = live.buffers.get(url);
  if (!buffer) {
    buffer = live.engine.createSoundBufferAsync(url);
    live.buffers.set(url, buffer);
    buffer.catch(() => live.buffers.delete(url));
  }
  return buffer;
}

/**
 * ADR 0162 §8: an ambisonic clip's channel 0 (W) as a mono `AudioBuffer`, decoded once per URL with `decodeAudioData`
 * (a streamed clip decodes too: HTML5 audio downmixes 4 or 16 channels unpredictably). Null for a clip that decodes to
 * more than `AMBISONIC_DECODE_LIMIT_BYTES`: refused with a warning, once.
 */
export function ambisonicW(live: Live, ctx: AudioContext | null, url: string, path: string): Promise<AudioBuffer | null> {
  let buffer = live.wBuffers.get(url);
  if (!buffer) {
    buffer = decodeW(ctx, url, path);
    live.wBuffers.set(url, buffer);
    buffer.catch(() => live.wBuffers.delete(url));
  }
  return buffer;
}

async function decodeW(ctx: AudioContext | null, url: string, path: string): Promise<AudioBuffer | null> {
  if (!ctx) throw new Error("no audio context");
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const decoded = await ctx.decodeAudioData(await response.arrayBuffer());
  const bytes = decodedBytes(decoded.length, decoded.numberOfChannels);
  if (bytes > AMBISONIC_DECODE_LIMIT_BYTES) {
    console.warn(`[myco] audio: "${path}" is an ambisonic clip that decodes to ${(bytes / 1e6).toFixed(0)} MB, over the Babylon audio fallback's ${AMBISONIC_DECODE_LIMIT_BYTES / 1e6} MB limit; not played (ADR 0162).`);
    return null;
  }
  const mono = ctx.createBuffer(1, decoded.length, decoded.sampleRate);
  mono.copyToChannel(decoded.getChannelData(0), 0);
  return mono;
}

/** A generator render's cache key: the kind, the resolved values (the patch) and the seed. */
const generatorKey = (g: GeneratorSource): string => `${g.kind}|${g.seed >>> 0}|${g.values.join(",")}`;

/** True when the generator sounds until released (an oscillator or synth with no length): its render loops. */
export function generatorLoops(g: GeneratorSource): boolean {
  const i = generatorParamIndex(g.kind, "length");
  return (g.kind === "oscillator" || g.kind === "synth") && i >= 0 && !((g.values[i] ?? 0) > 0);
}

/**
 * ADR 0360 §8: generator `g` rendered by the offline module (fetched on the first generator: the fallback's only use of
 * it) at the context's rate (a finite generator to its end, an endless one 2 s looped with a 50 ms crossfade) as a mono
 * `AudioBuffer`, cached by patch and seed.
 */
export function generatorBuffer(live: Live, ctx: AudioContext | null, g: GeneratorSource): Promise<AudioBuffer> {
  const key = generatorKey(g);
  let buffer = live.generatorBuffers.get(key);
  if (buffer) {
    // Most recently used last.
    live.generatorBuffers.delete(key);
    live.generatorBuffers.set(key, buffer);
    return buffer;
  }
  buffer = renderGenerator(ctx, g);
  live.generatorBuffers.set(key, buffer);
  buffer.catch(() => live.generatorBuffers.delete(key));
  while (live.generatorBuffers.size > GENERATOR_CACHE_RENDERS) live.generatorBuffers.delete(live.generatorBuffers.keys().next().value!);
  return buffer;
}

async function renderGenerator(ctx: AudioContext | null, g: GeneratorSource): Promise<AudioBuffer> {
  if (!ctx) throw new Error("no audio context");
  const { renderResolvedGenerator } = await import("../../../engine/audio/generators/generatorRender");
  const r = await renderResolvedGenerator({ kind: g.kind, values: [...g.values], seed: g.seed }, { rate: ctx.sampleRate, loop: "buffer" });
  const buffer = ctx.createBuffer(1, Math.max(1, r.frames), r.rate);
  buffer.copyToChannel(r.pcm as Float32Array<ArrayBuffer>, 0);
  return buffer;
}

/**
 * Disposes the buses and the engine and drops the caches. `engine.dispose()` closes its context; a context the backend
 * didn't make (`ownsContext` false: the core host's) outlives it, so it is shielded from the close.
 */
export function teardownLive(live: Live, ctx: AudioContext | null, ownsContext: boolean): void {
  for (const b of live.buses.values()) {
    try {
      b.dispose();
    } catch {
      /* already gone */
    }
  }
  live.buses.clear();
  live.buffers.clear();
  live.durations.clear();
  live.wBuffers.clear();
  live.generatorBuffers.clear();
  const shielded = ctx !== null && !ownsContext;
  const own = shielded ? Object.getOwnPropertyDescriptor(ctx, "close") : undefined;
  if (shielded) (ctx as { close: () => Promise<void> }).close = () => Promise.resolve();
  try {
    live.engine.dispose();
  } catch {
    /* already gone */
  } finally {
    if (shielded) {
      if (own) Object.defineProperty(ctx, "close", own);
      else delete (ctx as { close?: unknown }).close;
    }
  }
}
