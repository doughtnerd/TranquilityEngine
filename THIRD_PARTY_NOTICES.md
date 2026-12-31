# Third-party notices

Code from these projects is compiled into Myco Engine's own modules. Libraries used as npm packages (three.js, Rapier, three.quarks, Preact, Monaco…) carry their licences in their packages.

## Navigation module (`native/nav`, compiled to `src/engine/nav/wasm/`; ADR 0065)

- **xxhash-rust** (xxHash3 hashing) — Boost Software License 1.0. https://github.com/DoumanAsh/xxhash-rust
- **wasm-bindgen** (the WebAssembly ↔ JavaScript glue) — MIT or Apache-2.0. https://github.com/rustwasm/wasm-bindgen
- **Foxfire.Navigation** — by Chris Carlson (Foxfire Studios), ported from the Skybreaker project.
- **Recast**, **recast4j** and **DotRecast** — `native/nav/crates/nav-recast` is a port of Foxfire's navmesh generation, itself a function-by-function port of DotRecast (C#), a port of recast4j (Java), a port of Recast (C++). All are under the zlib licence:

  > Copyright (c) 2009-2010 Mikko Mononen memon@inside.org
  > recast4j copyright (c) 2015-2019 Piotr Piastucki piotr@jtilia.org
  > DotRecast Copyright (c) 2023-2024 Choi Ikpil ikpil@naver.com
  >
  > This software is provided 'as-is', without any express or implied warranty. In no event will the authors be held liable for any damages arising from the use of this software.
  >
  > Permission is granted to anyone to use this software for any purpose, including commercial applications, and to alter it and redistribute it freely, subject to the following restrictions:
  >
  > 1. The origin of this software must not be misrepresented; you must not claim that you wrote the original software. If you use this software in a product, an acknowledgment in the product documentation would be appreciated but is not required.
  > 2. Altered source versions must be plainly marked as such, and must not be misrepresented as being the original software.
  > 3. This notice may not be removed or altered from any source distribution.

  This port is an altered version: plainly marked as such here and in the crate's documentation.

## Gamepad mapping (`native/input`, compiled to `src/engine/input/wasm/`; ADR 0335)

- **SDL_GameControllerDB** (`native/input/crates/input-map/db/gamecontrollerdb.txt`, the controller database, compiled into the module) — zlib licence, copyright (C) 1997-2025 Sam Lantinga. https://github.com/mdqinc/SDL_GameControllerDB. The licence text is `native/input/crates/input-map/db/LICENSE.txt`.
- **wasm-bindgen** — MIT or Apache-2.0. https://github.com/rustwasm/wasm-bindgen

## Desktop gamepads (`src-tauri/src/gamepad.rs`, and exported desktop games; ADR 0335)

- **SDL3** (built from source and linked statically into the desktop app) — zlib licence, copyright (C) 1997-2025 Sam Lantinga. https://github.com/libsdl-org/SDL
- **sdl3-rs** and **sdl3-sys** (the Rust bindings) — MIT; sdl3-sys is zlib. https://github.com/vhspace/sdl3-rs, https://codeberg.org/maia/sdl3-sys-rs

## WebHID gamepads (`src/engine/input/webHid/`; ADR 0335)

- **SDL3's HIDAPI controller drivers** (`src/joystick/hidapi/SDL_hidapi_ps5.c`, `SDL_hidapi_ps4.c`, `SDL_hidapi_switch.c`: report layouts, calibration, touchpad and battery decoding, output encoding, the Switch handshake, Joy-Con layouts and motion axes, and the Switch HD rumble amplitude table and write rate limits, ported to TypeScript; no C is included) — zlib licence, copyright (C) 1997-2025 Sam Lantinga. https://github.com/libsdl-org/SDL. This port is an altered version: plainly marked as such here and in each module's header.

## Area light tables (`native/render/data/area_lights_ltc.bin`; ADR 0688)

- **Babylon.js area light LTC tables** (`area_lights_ltc.bin`, Babylon's `areaLightsLTC.bin`, 64 KB: the two 64×64 linearly-transformed-cosine fit tables `RectAreaLight` shades with, as half floats) — Apache-2.0, copyright The Babylon.js contributors. Downloaded unmodified from https://assets.babylonjs.com/core/areaLights/areaLightsLTC.bin (SHA-256 `44d531d71dc6aa7b0192a1d9f8270c3b0f1e74ea0c95df1bdd587ec37db70891`), the file Babylon's `Lights/LTC/ltcTextureTool` fetches. The fits follow Heitz, Dupuy, Hill and Neubelt, "Real-Time Polygonal-Light Shading with Linearly Transformed Cosines" (2016).

## Render core (`native/render`, compiled to `src/engine/render/core/wasm/`; ADR 0827)

- **Babylon.js environment BRDF table** (`native/render/data/environment_brdf.bin`, 512 KB, compiled into the module: the 256×256 split-sum lookup table the lit colour pass samples, as rgba16float half floats) — Apache-2.0, copyright 2023 The Babylon.js team (Babylon.js's `NOTICE.md`: "Babylon.js / Copyright 2023 The Babylon.js team"). Taken from `@babylonjs/core` 9.32.0's `Misc/brdfTextureTools.js` (`_environmentBRDFBase64Texture`, an RGBD-encoded PNG, SHA-256 `f10818901fccd58cd708fef7979daa3a37294b0bca53f450dc37e1589419813d`) and decoded from RGBD to half floats by `tools/environment-brdf/make.mjs`, as Babylon's own `RGBDTextureTools.ExpandRGBDTexture` decodes it; the values are otherwise unmodified. `native/render/data/environment_brdf.json` records the source, version and the output's SHA-256. https://github.com/BabylonJS/Babylon.js

## Fonts (`src/engine/ui/fonts/`; ADR 0076)

- **Inter** (variable, weights 100–900, the Latin subset as Google Fonts publishes it through `@fontsource-variable/inter` 5.3.0) — SIL Open Font License 1.1, copyright 2016 The Inter Project Authors. https://github.com/rsms/inter. The licence text is `src/engine/ui/fonts/Inter-OFL.txt`; in builds the font file carries its copyright and licence notice in its own name table, as the OFL allows. 230 characters, 48 KB as WOFF2.

## Audio core (`native/audio`; ADR 0157)

- **Chromium Blink audio** (`native/audio/third_party/blink/`, reference copies of the files the audio core ports, listed in `native/audio/PORTS.md`) — BSD-3-Clause and its two-clause form. The files come from three sources, and each port keeps the notice of the file it draws on: (1) most Blink audio files carry `Copyright (C) 2010 Google Inc.` (`dynamics_compressor.*`: 2011) and the three clauses as WebKit has them, clause 3 naming Apple Computer, Inc.; (2) `audio_utilities.*`, `delay.*`, `equal_power_panner.*` and `hrtf_panner.*` carry `Copyright (C) 2010, Google Inc.` and only clauses 1 and 2, with the disclaimer in Apple Inc.'s name; (3) `panner_handler.cc` (2022), `vector3d_f.*` (2012), `angle_conversions.h` (2024) and `media/base/sinc_resampler.*` (2012) carry `Copyright … The Chromium Authors` and refer to Chromium's own LICENSE below. `rustfft_ffi.rs` (2026, The Chromium Authors) is staged for reference only and not ported. Upstream: `third_party/blink/renderer/platform/audio/` (plus `renderer/modules/webaudio/`, `media/base/`, `ui/gfx/geometry/` and `base/numerics/` for the files named in PORTS.md) in https://chromium.googlesource.com/chromium/src at commit `cbba46fd94646232cfd2318ac962138c2a98c1f9`. The repository licence, from Chromium's LICENSE file at that commit:

  > Copyright 2015 The Chromium Authors
  >
  > Redistribution and use in source and binary forms, with or without
  > modification, are permitted provided that the following conditions are
  > met:
  >
  >    * Redistributions of source code must retain the above copyright
  > notice, this list of conditions and the following disclaimer.
  >    * Redistributions in binary form must reproduce the above
  > copyright notice, this list of conditions and the following disclaimer
  > in the documentation and/or other materials provided with the
  > distribution.
  >    * Neither the name of Google LLC nor the names of its
  > contributors may be used to endorse or promote products derived from
  > this software without specific prior written permission.
  >
  > THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
  > "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
  > LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
  > A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
  > OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
  > SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
  > LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
  > DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
  > THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
  > (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
  > OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

- **microfft** (real and complex FFTs for the convolver and HRTF ports) — MIT, Copyright (c) 2020-2024 Jan Teske. Version 0.6.0. https://crates.io/crates/microfft
- **libm** (transcendental functions, so native and wasm builds give identical results) — MIT (its LICENSE.txt also carries the Apache-2.0 text and the copyrights of Jorge Aparicio and of musl libc, Rich Felker et al.). Version 0.2.16. https://crates.io/crates/libm
- **num-complex** 0.4.6 and **num-traits** 0.2.19 (Copyright (c) 2014 The Rust Project Developers), **cfg-if** 1.0.5 (Copyright (c) 2014 Alex Crichton) and **static_assertions** 1.1.0 (Copyright (c) 2017 Nikolai Vazquez) — each MIT or Apache-2.0. These are microfft's dependencies, so they are in `myco_audio.wasm` as well (num-complex and num-traits are also in the decoder, below). https://crates.io/crates/num-complex, https://crates.io/crates/num-traits, https://crates.io/crates/cfg-if, https://crates.io/crates/static_assertions
- The mixer's own crates (`audio-wire`, `audio-dsp`, `audio-core`, `audio-wasm`) are Myco code: Apache-2.0 OR MIT, except the Chromium ports in `audio-dsp` (BSD-3-Clause, above).

- **libebur128** and the **ebur128** crate (the K-weighting coefficient formulas and the 4× true-peak interpolator `native/audio/crates/audio-dsp/src/loudness.rs` follows; ADR 0171) — MIT. Copyright (c) 2011 Jan Kokemüller (https://github.com/jiixyj/libebur128, commit `67b33abe1558160ed76ada1322329b0e9e058b02`); Copyright (c) 2020 Sebastian Dröge (`ebur128` 0.1.11, https://crates.io/crates/ebur128). An independent rewrite of the formulas; no upstream file is copied or compiled, and the crate isn't a dependency. Notices: `native/audio/third_party/libebur128/`.

## Audio decoder (`native/audio/crates/audio-decode`, compiled to `src/plugins/audio/runtime/wasm/myco_audio_decode.wasm`; ADR 0157)

- **Symphonia** (audio container and codec decoding) — MPL-2.0. Version 0.6.1: crates `symphonia`, `symphonia-core`, `symphonia-common`, `symphonia-metadata`, `symphonia-bundle-flac`, `symphonia-bundle-mp3`, `symphonia-codec-pcm`, `symphonia-codec-adpcm` (IMA and Microsoft ADPCM in WAV, ADR 0359 §5), `symphonia-codec-vorbis`, `symphonia-format-ogg`, `symphonia-format-riff`; with the `aac` build also `symphonia-codec-aac` and `symphonia-format-isomp4` (these two ship only in `myco_audio_decode_aac.wasm`, which a game downloads only when it sets `audio.codecs.aac`; the default `myco_audio_decode.wasm` doesn't contain them). Copyright Philip Deljanov and the Symphonia contributors. Unmodified; the Source Code Form is available at https://github.com/pdeljanov/Symphonia and https://crates.io/crates/symphonia (MPL-2.0 §3.2). https://www.mozilla.org/MPL/2.0/
- **lazy_static** 1.5.1, **log** 0.4.35, **bitflags** 2.13.2, **num-complex** 0.4.6, **num-traits** 0.2.19, **smallvec** 1.16.5, **regex-lite** 0.1.9 — MIT or Apache-2.0.
- **bytemuck** 1.25.2 — Zlib or Apache-2.0 or MIT.
- **extended** 0.1.0 (80-bit float parsing for AIFF and WAV headers) — MIT, Copyright 2022 Dietrich Epp.
- **libopus** 1.5.2 (Opus decoding, fixed-point build, in both decoder builds and so in every game; ADR 0351 A7, 0359 §4) — BSD-3-Clause. https://opus-codec.org/ — the same vendored, unmodified source as the encoder's (`native/audio/third_party/opus/`, `PROVENANCE.md`); its licence and patent-licence paragraph are reproduced in full under "Audio encoder" below and apply to this binary too.

## HRIR data (`src/plugins/audio/runtime/wasm/myco_hrir.bin`; ADR 0157)

- **HRIR data (HRTF panner)** - the head-related impulse responses are the IRC_Composite_C set from the Listen HRTF database, Copyright 2002 IRCAM (Institut de Recherche et Coordination Acoustique/Musique), http://recherche.ircam.fr/equipes/salles/listen/. IRCAM states: "The Listen database is public and available for any use." The data is shipped as format 2 (blob `src/plugins/audio/runtime/wasm/myco_hrir.bin`), converted to 16-bit integers and resampled at load. It was taken from Chromium's copy of the set at commit `cbba46fd94646232cfd2318ac962138c2a98c1f9`; the licence is IRCAM's, not Chromium's. We acknowledge the database as IRCAM requests.

## Audio encoder (`native/audio/crates/audio-encode`, compiled to `src/export/wasm/myco_audio_encode.wasm`; editor, Studio and export CLI only, never in a game build; ADR 0351, 0359)

- **libogg** 1.3.5 — BSD-3-Clause, Copyright (c) 2002, Xiph.org Foundation. **libvorbis** 1.3.7 (with vorbisenc) — BSD-3-Clause, Copyright (c) 2002-2020 Xiph.org Foundation. https://xiph.org/ — sources vendored unmodified in `native/audio/third_party/libogg/` and `native/audio/third_party/libvorbis/` (only the files the encoder compiles; `PROVENANCE.md` in each). Both carry this licence, each under its own copyright line:

  > Redistribution and use in source and binary forms, with or without
  > modification, are permitted provided that the following conditions
  > are met:
  >
  > - Redistributions of source code must retain the above copyright
  > notice, this list of conditions and the following disclaimer.
  >
  > - Redistributions in binary form must reproduce the above copyright
  > notice, this list of conditions and the following disclaimer in the
  > documentation and/or other materials provided with the distribution.
  >
  > - Neither the name of the Xiph.org Foundation nor the names of its
  > contributors may be used to endorse or promote products derived from
  > this software without specific prior written permission.
  >
  > THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
  > \`\`AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
  > LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
  > A PARTICULAR PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL THE FOUNDATION
  > OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
  > SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
  > LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
  > DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
  > THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
  > (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
  > OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

- **libopus** 1.5.2 (Opus encoding, float build without DNN) — BSD-3-Clause. https://opus-codec.org/ — source vendored unmodified in `native/audio/third_party/opus/` (no `dnn/`, tests or platform assembly; `PROVENANCE.md`). Its licence (`COPYING`):

  > Copyright 2001-2023 Xiph.Org, Skype Limited, Octasic,
  > Jean-Marc Valin, Timothy B. Terriberry,
  > CSIRO, Gregory Maxwell, Mark Borgerding,
  > Erik de Castro Lopo, Mozilla, Amazon
  >
  > Redistribution and use in source and binary forms, with or without
  > modification, are permitted provided that the following conditions
  > are met:
  >
  > - Redistributions of source code must retain the above copyright
  > notice, this list of conditions and the following disclaimer.
  >
  > - Redistributions in binary form must reproduce the above copyright
  > notice, this list of conditions and the following disclaimer in the
  > documentation and/or other materials provided with the distribution.
  >
  > - Neither the name of Internet Society, IETF or IETF Trust, nor the
  > names of specific contributors, may be used to endorse or promote
  > products derived from this software without specific prior written
  > permission.
  >
  > THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
  > \`\`AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
  > LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
  > A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER
  > OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
  > EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
  > PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
  > PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
  > LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
  > NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
  > SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
  >
  > Opus is subject to the royalty-free patent licenses which are
  > specified at:
  >
  > Xiph.Org Foundation:
  > https://datatracker.ietf.org/ipr/1524/
  >
  > Microsoft Corporation:
  > https://datatracker.ietf.org/ipr/1914/
  >
  > Broadcom Corporation:
  > https://datatracker.ietf.org/ipr/1526/

- **wasi-libc** (the C library Rust's `wasm32-wasip1` target links: libvorbis needs libm, qsort and stdio) — Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT; it includes **musl**, MIT, Copyright © 2005-2020 Rich Felker, et al., and dlmalloc (CC0). https://github.com/WebAssembly/wasi-libc
- **rubato** 5.1.0 (resampling), **rustfft** 6.4.1, **transpose** 0.2.3, **strength_reduce** 0.2.4, **primal-check** 0.3.4, **num-complex** 0.4.6, **num-integer** 0.1.47, **num-traits** 0.2.19, **audioadapter** 5.0.0, **audioadapter-buffers** 5.2.0, **audioadapter-sample** 5.2.0 — MIT or Apache-2.0. **realfft** 3.5.1, **windowfunctions** 0.1.1 — MIT. **audio-codec-algorithms** 0.8.1 — 0BSD or Apache-2.0. (rubato's build-time proc macro and its parser crates aren't linked.)
- The encoder's own code (`audio-encode`, including its IMA ADPCM encoder of the public IMA/DVI algorithm) is Myco code: Apache-2.0 OR MIT.

## Cluster builder (`src/engine/models/clusters/build.ts`, `src/engine/models/vendor/meshopt_clusterizer.*`; editor and export only, never in a game build; ADR 0781)

- **meshoptimizer** — MIT, Copyright (c) 2016-2026 Arseny Kapoulkine. https://github.com/zeux/meshoptimizer.
  - `js/meshopt_clusterizer.js` and its `.d.ts` are vendored unmodified at commit `67a14bf`, for `partitionClusters`, which the pinned npm release lacks. They keep their MIT header.
  - `build.ts` is a TypeScript port of `demo/clusterlod.h` at the same commit, cited line by line.
