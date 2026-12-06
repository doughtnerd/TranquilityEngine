/**
 * A light probe volume (ADR 0687 §1): a grid of probes filling its node's box that store the indirect diffuse light
 * there, so a room gets dark corners and colour bleeding. Inside the box, lit and physical materials take their
 * diffuse ambient light from the probes instead of the environment (specular stays with reflection probes).
 *
 * The component is the Environment plugin's (`myco.environment`); the Babylon backend bakes and samples it
 * (`render/babylon/probeVolumes.ts`). The box is axis-aligned at the node's world position: the node's rotation and
 * scale don't turn or stretch it.
 */
import { Component } from "../../core/Component";
import { Vector3 } from "../../core/math";
import { AssetRef, component, field } from "../../core/registry";

/** When a light probe volume gets its probes: from a file baked in the editor, or by baking when the scene loads. */
export type LightProbeRefresh = "baked" | "onLoad";

/** How a bake is going: probes captured so far in this bounce, of all, and the bounce (1-based) of all. */
export interface LightProbeBakeProgress {
  readonly done: number;
  readonly total: number;
  readonly bounce: number;
  readonly bounces: number;
}

/** @internal A bake asked for with `bake()`, waiting for the render backend. */
export interface LightProbeBakeRequest {
  resolve(bytes: Uint8Array): void;
  reject(err: Error): void;
  onProgress?: (p: LightProbeBakeProgress) => void;
}

@component("engine.LightProbeVolume")
export class LightProbeVolume extends Component {
  /** The box the probes fill, in metres, centred on the node. */
  @field(Vector3, { description: "The box the probes fill, in metres, centred on the node (not turned or scaled with it)." })
  size = new Vector3(10, 5, 10);
  /** Metres between neighbouring probes (at most 64 per axis and 32,768 in all; a bigger box spaces them wider). */
  @field(Number, { description: "Metres between neighbouring probes. At most 64 per axis and 32,768 in all." })
  spacing = 2;
  /** How many times light bounces in a bake: each repeats the bake with the last result lighting the scene. */
  @field(Number, { description: "How many times light bounces in a bake: each bounce bakes again with the last result lighting the scene." })
  bounces = 2;
  /**
   * `baked`: the probes come from `bakedData`, baked in the editor (Bake light probes), and bake on load without one.
   * `onLoad`: they bake on the GPU when the scene loads, spread over frames.
   */
  @field(String, { choices: ["baked", "onLoad"], description: "baked: use the file baked in the editor. onLoad: bake when the scene loads." })
  refresh: LightProbeRefresh = "onLoad";
  /** How far along the surface normal a lookup moves before sampling, as a share of `spacing` (against light leaking through walls). */
  @field(Number, { description: "How far a lookup moves along the surface normal, as a share of the spacing (against leaks through walls)." })
  normalBias = 0.3;
  /** Metres inside the box's faces over which the probes fade to the environment (0: a hard edge). */
  @field(Number, { description: "Metres inside the box's faces over which the probes fade to the environment's light." })
  blendDistance = 1;
  /** The bake the editor saved (`<scene>.probes/<node-id>.lpv`), used when `refresh` is `baked`. */
  @field(AssetRef, { kind: "lightProbes", description: "The probes baked in the editor (an .lpv file), used when Refresh is baked." })
  bakedData = "";

  /** @internal Bakes asked for and not yet started by the render backend. */
  _bakeRequests: LightProbeBakeRequest[] = [];

  /**
   * Bake the probes again now, from the scene as it is drawn, and use the result. Resolves with the bake as `.lpv`
   * bytes (what the editor saves as `bakedData`); rejects when the volume goes or can't bake. Needs a renderer: a
   * World without one never bakes.
   */
  bake(onProgress?: (p: LightProbeBakeProgress) => void): Promise<Uint8Array> {
    return new Promise((resolve, reject) => this._bakeRequests.push({ resolve, reject, onProgress }));
  }

  override _onDetach(): void {
    for (const r of this._bakeRequests.splice(0)) r.reject(new Error(`light probe volume "${this.node.name}" was removed before it baked.`));
    this._world.render?.release(this);
  }
}
