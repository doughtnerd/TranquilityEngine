/**
 * The crowds plugin's shared types (ADR 0786 §4.1, §4.3): the crowd set (`*.crowdset.json`), lanes as authored and as
 * the simulation reads them, and the agents' struct-of-arrays. Agents are rows in typed arrays, one allocation per
 * crowd at its capacity, never entities. Positions are world space in doubles (§3.1); the upload converts them to render
 * space. Pure. Internal to the plugin until its components and API (wave 3, T23) declare its public surface.
 *
 * Contract written by the M8 lead before wave 1.
 */

/** A clip an archetype plays, with its in-place root speed (§4.1, §4.2: root motion is baked out and kept as a speed). */
export interface CrowdClipRef {
  /** What locomotion asks for: "idle", "walk", "brisk", "run", or any name. */
  readonly name: string;
  /** The model's clip, as an asset reference (`model.glb#Walk`). */
  readonly clip: string;
  /** Metres a second the clip's root travels at playback rate 1 (0 for idle). */
  readonly speed: number;
  /** The clip's length in seconds, written by Bake crowd (absent before a bake: the simulation assumes 1 s). */
  readonly duration?: number;
}

/** One archetype of a crowd set (§4.1). */
export interface CrowdArchetype {
  /** The skinned model. */
  readonly model: string;
  /** Tint palettes per slot, picked by a mask in the vertex colours: one entry per variant, each a list of sRGB hex colours. */
  readonly variants: readonly (readonly string[])[];
  readonly clips: readonly CrowdClipRef[];
  /** Where tiers 1–4 start, metres (§4.4's table at High; scaled by the tier field `crowdTierDistances`). */
  readonly tierDistances: readonly [number, number, number, number];
  /** How often it appears, relative to the set's other archetypes. */
  readonly weight: number;
  /** The agent's capsule radius, metres (avoidance and gameplay queries). */
  readonly radius: number;
}

/** `*.crowdset.json`. */
export interface CrowdSet {
  readonly format: typeof CROWD_SET_FORMAT;
  readonly archetypes: readonly CrowdArchetype[];
}
export const CROWD_SET_FORMAT = "myco.crowdset@1";

/** §4.4's tier distances at High: tier 1 from 6 m, 2 from 40 m, 3 from 120 m, 4 from 250 m; nothing past 400 m. */
export const DEFAULT_TIER_DISTANCES: readonly [number, number, number, number] = [6, 40, 120, 250];
export const CROWD_DRAW_RANGE = 400;

/** A lane edge's flags (§4.3). */
export const LANE_FLAGS = {
  /** A crossing: agents stop at its start while it is closed. */
  CROSSING: 1,
  /** Closed (a red light, `crowd.react`'s stop). */
  CLOSED: 2,
  /** Agents may walk it one way only (from `a` to `b`). */
  ONE_WAY: 4,
} as const;

/** Lanes as authored (`CrowdLanes` asset, or a sample's generator): nodes and the edges between them. */
export interface CrowdLanesAsset {
  readonly format: typeof CROWD_LANES_FORMAT;
  /** World positions. */
  readonly nodes: readonly (readonly [number, number, number])[];
  /** `[a, b, width, flags?]`: an edge from node `a` to node `b`, `width` metres wide. */
  readonly edges: readonly (readonly [number, number, number, number?])[];
  /** Agents a metre of lane at density 1. */
  readonly agentsPerMetre: number;
}
export const CROWD_LANES_FORMAT = "myco.crowdlanes@1";

/**
 * Lanes as the simulation reads them (`lanes.ts` builds it): flat arrays, edges with their lengths, and each node's
 * edges in compressed rows (`nodeFirst[n] … nodeFirst[n + 1]` index `nodeEdges`).
 */
export interface LaneGraph {
  readonly nodeCount: number;
  readonly edgeCount: number;
  /** x, y, z per node, world space. */
  readonly nodes: Float64Array;
  readonly edgeA: Uint32Array;
  readonly edgeB: Uint32Array;
  readonly edgeWidth: Float32Array;
  readonly edgeLength: Float64Array;
  readonly edgeFlags: Uint8Array;
  readonly nodeFirst: Uint32Array;
  readonly nodeEdges: Uint32Array;
  /** The sum of edge lengths. */
  readonly totalLength: number;
  readonly agentsPerMetre: number;
}

/** An agent's state (§4.3). */
export const AGENT_STATE = {
  /** The slot is free. */
  FREE: 0,
  WALKING: 1,
  /** Waiting at a closed crossing. */
  WAITING: 2,
  /** Promoted to a pooled entity (§4.4); the simulation leaves it alone. */
  PROMOTED: 3,
} as const;

/**
 * Every agent of a crowd as struct-of-arrays, allocated once at the crowd's capacity. Slot `i`'s fields are index `i` of
 * each array; `count` is the high-water mark of used slots (free slots below it have `state` FREE).
 */
export interface CrowdAgents {
  readonly capacity: number;
  count: number;
  /** World position, doubles. */
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly z: Float64Array;
  /** Yaw, radians. */
  readonly heading: Float32Array;
  /** Current and preferred speed, m/s. */
  readonly speed: Float32Array;
  readonly preferredSpeed: Float32Array;
  /** The lane edge it walks, how far along it (metres from `edgeA`), and which way (+1 toward `b`, −1 toward `a`). */
  readonly edge: Uint32Array;
  readonly along: Float64Array;
  readonly direction: Int8Array;
  /** Lateral offset from the lane's centre, metres (positive to the walking direction's right). */
  readonly offset: Float32Array;
  readonly state: Uint8Array;
  /** Animation (§4.3): clips A and B (indices into the archetype's clips), their phases in [0, 1), the blend toward B. */
  readonly clipA: Uint16Array;
  readonly clipB: Uint16Array;
  readonly phaseA: Float32Array;
  readonly phaseB: Float32Array;
  readonly blend: Float32Array;
  readonly archetype: Uint16Array;
  readonly variant: Uint8Array;
  readonly tier: Uint8Array;
  /** A slot's generation, bumped when it is reused (an agent id is `generation << 16 | slot`). */
  readonly generation: Uint16Array;
}

/** Empty agent arrays of `capacity` slots (at most 65,536: an id keeps the slot in 16 bits). */
export function createCrowdAgents(capacity: number): CrowdAgents {
  if (!Number.isInteger(capacity) || capacity < 0 || capacity > 65536) throw new RangeError(`crowd agents: capacity ${capacity} is not 0–65536`);
  return {
    capacity,
    count: 0,
    x: new Float64Array(capacity),
    y: new Float64Array(capacity),
    z: new Float64Array(capacity),
    heading: new Float32Array(capacity),
    speed: new Float32Array(capacity),
    preferredSpeed: new Float32Array(capacity),
    edge: new Uint32Array(capacity),
    along: new Float64Array(capacity),
    direction: new Int8Array(capacity),
    offset: new Float32Array(capacity),
    state: new Uint8Array(capacity),
    clipA: new Uint16Array(capacity),
    clipB: new Uint16Array(capacity),
    phaseA: new Float32Array(capacity),
    phaseB: new Float32Array(capacity),
    blend: new Float32Array(capacity),
    archetype: new Uint16Array(capacity),
    variant: new Uint8Array(capacity),
    tier: new Uint8Array(capacity),
    generation: new Uint16Array(capacity),
  };
}
