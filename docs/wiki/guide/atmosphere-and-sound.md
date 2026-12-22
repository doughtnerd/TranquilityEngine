# Fog, camera rays and spatial audio

Three small features from ADRs 0071, 0073 and 0074. For how to play sounds in the first place, see [Playing sound](playing-sound.md); when nothing is heard, [Why is there no sound?](why-no-sound.md).

## Fog (0071)

Add a `Fog` component to any node (Create > Fog). The first enabled one in a World applies to every material that takes fog: lit, unlit and physical materials, shader graphs, sprites and particles. Editor gizmos and screen-space UI never do.

| Field | Meaning |
| --- | --- |
| `mode` | `linear` or `exponential` |
| `color` | Fog colour |
| `near`, `far` | Linear: where fog starts and where it is total (metres) |
| `density` | Exponential: thickness |
| `affectsSkybox`, `skyboxFog` | Also fade the sky towards the fog colour, by `skyboxFog` (0 to 1). A flat background lerps; a skybox texture dims by that fraction and becomes the fog colour at 1. |

Every field can change each frame (`fog.far = lerp(...)` fades a storm in) without recompiling materials. Turning fog on or off, or switching `mode`, recompiles once.

A material opts out with `"fog": false` in its `.material.json` (glows, sun discs).

### Indoor fog (0814)

Fog that isn't volumetric has no shadows, so a room fogged like the land around it fills with haze lit by the sun and sky. Add an `IndoorFog` (Create > Effects > Indoor Fog) to the room: while the camera is inside its box, the scene's fog is drawn as if everything were `factor` times as far.

| Field | Meaning |
| --- | --- |
| `size` | The box in metres (x, y, z), centred on the node; the node's rotation and scale shape it |
| `factor` | How much of the scene's fog is left inside, 0 (none) to 1 (all of it) |
| `blendDistance` | How far inside the box, in metres, the fog has thinned all the way; 0 thins at once on entering |

It applies where fog is analytic: a `Fog` without `volumetric`, or a quality tier without volumetric fog. Volumetric fog is shadowed by the walls and roof, so it needs none of this and is left alone. The `Fog` component's own fields don't change, and neither does the sky's baked lighting, so walking through a door costs nothing. Fog volumes aren't thinned. Where zones overlap, the one that leaves the least fog wins.

### Fog volumes (0672)

A `FogVolume` (Create > Effects > Fog Volume) is local fog: a mist bank, a cloud around a ghost ship, smoke filling a room. It's an ellipsoid of fog worked out exactly along each pixel's view ray, so it costs the same few operations a pixel however thick it is or wherever the camera is, unlike a pile of overlapping fog particles. It fogs everything distance and height fog do (lit and unlit materials, sprites, water, particles, the skybox), after them, and doesn't need a `Fog` component.

| Field | Meaning |
| --- | --- |
| `density` | Thickness at the centre, per metre (about 1 / the distance it hides things over) |
| `color` | Fog colour |
| `falloff` | 0: uniform fog with a hard edge; 1: thinning quadratically from the centre to nothing at the surface |
| `radius` | Radius of the sphere in metres; the node's scale and rotation shape it, so a flattened node makes a flat cloud |

Any number may exist; the 8 nearest the camera that are in view apply (4 on the low particle quality). Every field and the node's transform can change each frame without recompiling; the first volume appearing (or the last going, or its density reaching 0) recompiles materials once. Volumes are unlit: they don't catch sunlight or cast shadows. Additive particles inside one fade towards black, as with height fog.

```ts
import { FogVolume, GameBehavior, Time, behavior } from "myco";

@behavior("game.Thinning")
export class Thinning extends GameBehavior {
  update() {
    const fog = this.getComponent(FogVolume)!;
    fog.density = Math.max(0, fog.density - 0.05 * Time.deltaTime);
  }
}
```

## Camera rays and screen points (0073)

```ts
const cam = Camera.main!;
const ray = cam.screenPointToRay(Input.mousePosition);   // canvas pixels, origin top-left
const ground = Plane.fromNormalAndPoint(Vector3.up, Vector3.zero);
const t = ground.raycast(ray);                            // distance along the ray, or null
if (t !== null) target = ray.at(t);

const hit = Physics.raycast(ray, 200);                    // a Ray works with Physics.raycast

const label = cam.worldToScreenPoint(ship.worldPosition); // x, y in pixels; z = distance in front (negative: behind)
```

`viewportPointToRay` takes 0 to 1 coordinates with the origin bottom-left. `aspect` is the camera's viewport width over height. Orthographic cameras give parallel rays starting on the camera's plane. Without a render backend (tests), the project's reference resolution is the canvas size.

## Camera cuts (0821)

Temporal anti-aliasing, upscaling, global illumination, motion blur and automatic exposure all read the camera's earlier frames. When the picture changes completely from one frame to the next, tell the camera, so they start again instead of smearing the old shot into the new one:

```ts
const cam = Camera.main!;
cam.node.transform!.position.set(0, 2, -6); // a teleport
cam.markCut();                              // the next frame this camera draws is a cut
```

Two cuts need no call: another camera taking over the view (a shot change between two cameras), and a camera that moves more than 5 metres in one frame. Call `markCut()` for the ones the renderer can't tell from fast motion: a shorter teleport, a whip turn to another subject, a new shot from the same camera. The cut is kept until the camera draws a frame, then cleared, so it is safe to call on a camera that is switched off and about to come back on. On that frame the histories restart, motion blur is skipped and automatic exposure jumps to the new image's exposure.

## Spatial audio (0074)

Add an `AudioListener` to the node that hears (usually the camera or the player). Without one, the main camera is the listener. On an `AudioSource`, turn on `spatial` and set `minDistance` (full volume inside), `maxDistance` and `rolloff` (`linear`, `inverse`, `exponential`). `pitch` is the playback rate for every source. Spatial sources follow their node while playing.

```ts
Audio.playOneShot("sfx/cannon.wav", { position: ship.worldPosition, volume: 0.8, pitch: 0.9, maxDistance: 150 });
```

Only the World that has the view plays sound. On the audio core a clip imported with `stream` is spatial like any other; on the Babylon fallback it can't be, so it plays flat with a warning. On the Babylon fallback the browser's own panner places the sound, so 3D audio differs between browsers; see [the mixer guide](audio-mixer.md#limits).

### Sound files and decoding

Import WAV, FLAC, MP3 or Ogg Vorbis files, or AAC (`.m4a`, `.mp4`, `.aac`) once you turn it on (below). On the audio core a worker thread decodes them with the engine's own decoder, so loading a long clip never stalls a frame, and every clip plays at the sample rate of its file whatever the device runs at. An MP3 without a length header (some variable-bitrate files) loads like any other. A file that can't be read fails to load with one warning naming it; the rest of the project keeps playing. A file in a format the core doesn't read (Opus, AIFF, or not audio at all) gives one warning naming its format and the formats it does read, and its sounds read `reason` `"failed"`.

**Gapless loops.** Lossy encoders add a little silence: a short lead-in before the sound (encoder delay, or AAC's "priming") and padding after it to fill the last block. On the audio core the decoder trims both wherever the file says how much, so a looping sound, clip or stream, wraps from its last sample straight to its first with no gap or click. The file says so in: an MP3's LAME/Info tag (written by LAME, ffmpeg and most encoders), Ogg Vorbis's own positions, and an M4A/MP4's edit list or iTunes gapless tag. WAV and FLAC are exact already. Two kinds of file can't say, and keep a short gap when they loop: an MP3 with no LAME/Info tag (some old or stripped files) and a raw `.aac` (ADTS) stream; re-encode a loop to MP3 with LAME, Ogg Vorbis or M4A. For a seamless loop, author the audio itself to loop (end where it starts) and export it at its exact length.

**AAC is opt-in.** AAC needs a larger decoder (about 1 MB instead of 0.7 MB), so the core only downloads it when the project asks: turn on **AAC** in Project Settings > Audio (`"codecs": { "aac": true }` under `audio` in `project.json`). With it off, an AAC asset doesn't play on the audio core and gives one warning naming the setting. The Babylon fallback isn't affected: the browser decodes AAC there wherever it can.

The **stream** import setting is for long files such as music. On the audio core a clip with `stream` on isn't decoded up front: the worker decodes it in small pieces while it plays, so it starts quickly and takes little memory. Otherwise a streamed clip is a sound like any other there: spatial (HRTF included), pitched, looping, on its bus with the bus's effects. If the file can't keep up, the sound fades out until data arrives and fades back in; if it fails it stops with one warning naming the file. On the Babylon fallback streamed clips play as the browser's own HTML5 audio, flat and unpitched (see [the mixer guide](audio-mixer.md#limits)).

On the Babylon fallback the browser decodes: its own `decodeAudioData` handles whatever formats that browser supports, so a format the core can't read may still play there.

3D sound over headphones uses the IRCAM Listen HRTF database (IRC_Composite_C, Copyright 2002 IRCAM). We thank IRCAM for making it available.
