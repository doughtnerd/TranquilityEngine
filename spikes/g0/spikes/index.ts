// Every spike in run order, and the wave-0 spikes this kit can't answer without the engine.
import type { Spike } from "../lib/harness.ts";
import type { Report } from "../lib/report.ts";
import { caps } from "./caps.ts";
import { clusterDraw } from "./clusterDraw.ts";
import { fieldRays } from "./fieldRays.ts";
import { fieldWrite } from "./fieldWrite.ts";
import { hzb } from "./hzb.ts";
import { indirect } from "./indirect.ts";
import { lightGrid } from "./lightGrid.ts";
import { overshading } from "./overshading.ts";
import { post } from "./post.ts";
import { screenTrace } from "./screenTrace.ts";
import { vsm } from "./vsm.ts";

export const SPIKES: Spike[] = [caps, indirect, clusterDraw, overshading, hzb, vsm, lightGrid, screenTrace, fieldWrite, fieldRays, post];

export const NEEDS_INTEGRATION: Report["needsIntegration"] = [
  { adr: "0781", spike: "S1 build", why: "clusterlod over the vendored meshoptimizer on the tech demo's models: a worker build, not a GPU page" },
  { adr: "0781", spike: "S3 Babylon", why: "a PBR material with pulled vertex inputs through the patched WGSL processor, the fourth bind group, bundles over GPU-written args in Babylon's passes" },
  { adr: "0782", spike: "S1 reference", why: "Sundial's Babylon adapter in the night city against our cascades" },
  { adr: "0782", spike: "S2 (Babylon half)", why: "page-routed draws from Babylon's own vertex/index buffers in Babylon's encoder; pages a frame at stations 1–5" },
  { adr: "0782", spike: "S3 receivers", why: "the mask read at the lightShadow point, a blended PBR material with the pools; SMRT 2×4/4×6/8×8 at 1440p in materials" },
  { adr: "0783", spike: "S2 captures", why: "leak and false-shadow captures in the night city" },
  { adr: "0783", spike: "S3 receivers", why: "opaque PBR reading two lighting textures with lights compiled out per light; today's clustered loop at 520/1,000 lights" },
  { adr: "0783", spike: "S4 guiding", why: "visible lists vs ReSTIR at equal rays against a reference render: needs the night city and a reference mode" },
  { adr: "0784", spike: "S0 mesh fields", why: "the Rust mesh-SDF build on the tech demo's meshes (wasm and native)" },
  { adr: "0784", spike: "S2 captures", why: "leak and over-occlusion captures with the expand rule" },
  { adr: "0784", spike: "S3 gather", why: "screen probes over the field with emissive hit lighting at station 8: noise and the low look" },
  { adr: "0784", spike: "S4 receivers", why: "opaque PBR reading giDiffuse/giSpecular; clipmaps through probeVolumePlugin; the cost of what §10 removes" },
  { adr: "0784", spike: "S5 reflections", why: "reflections on the wet avenue with voxel-lit hits; probe normalisation on glass" },
  { adr: "0785", spike: "S1 DBuffer on Babylon", why: "frame-graph object renderer with per-target alphaModes (WebGPU and WebGL2), the PBR sampled-texture count" },
  { adr: "0785", spike: "S2 planar view", why: "oblique projection via freezeProjectionMatrix and the night city's avenue at 0.25/0.5/0.75 scale" },
  { adr: "0785", spike: "S3 LTC shapes", why: "Babylon's LTC2 table and emissionTexture atlas rectangles; disc/tube against a numeric reference" },
  { adr: "0785", spike: "S4 captures", why: "Panini Catmull-Rom against bilinear captures (this kit times both, the look needs captures)" },
];
