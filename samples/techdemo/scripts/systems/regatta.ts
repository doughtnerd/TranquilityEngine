// The harbour master's regatta (station 12, plan §1.18): two sailboats raced in a server World ("RegattaServer") and
// watched through a client World ("RegattaClient…") over an in-page loopback link (ADR 0033, 0102), both declared in
// project.json's `bootstrap` (ADR 0032, 0256). Neither World draws: the Main World poses two display boats on the bay
// from what the client World sees (`regattaMirror` below; `behaviors/RegattaView.ts`), and the office board changes the
// link's conditions (`behaviors/HarbourBoard.ts`).
//
// What runs where:
// - client and server, in the predicted group: each boat sails the course. The blue boat (lane 0) is owned by the
//   client's connection and steered by its `RegattaHelm` input, so the client predicts it ahead of the server; the red
//   boat (lane 1) is the server's, steered by the same autopilot there, and clients see it interpolated;
// - client: the autopilot writes this tick's rudder into `RegattaHelm` (a "player" who always sails well);
// - server: the blue boat goes to the first open connection, and every connection joins the "regatta" interest group
//   (the boats' `Replicated.group`); the far mark is relevant only near the boat a connection owns
//   (`Replicated.relevantDistance`, ADR 0121);
// - both: what they hold is copied into `regattaMirror` after each frame, for the Main World.
//
// Worlds share script modules but never nodes (ADR 0032): the mirror is plain numbers, written by the regatta Worlds'
// systems and read by the Main World's behaviors. The engine can't show another World's view in a render texture (a
// render texture belongs to one World's renderer), so that's how the client's view reaches the bay.
import {
  Connection,
  ConnectionState,
  FixedStepSimulationSystemGroup,
  Interest,
  PredictedSimulationSystemGroup,
  PresentationSystemGroup,
  Replicated,
  Transform,
  defineComponent,
  defineInput,
  f32,
  i32,
  replicate,
  system,
  updateBefore,
  updateInGroup,
  type ISystem,
  type QueryOf,
  type SystemState,
} from "myco";

/**
 * A racing boat. `lane` 0 is the client's (predicted), 1 the server's (interpolated). `heading` (radians about +Y, 0
 * toward +Z) and `mark` (the mark it sails to next) are predicted with the transform; `speed` (m/s) and `turnRate`
 * (rad/s at full rudder) are authored in the regatta scene.
 */
export const RegattaBoat = defineComponent("techdemo.RegattaBoat", { lane: i32, heading: f32, mark: i32, speed: f32, turnRate: f32 });
replicate(RegattaBoat, { fields: ["heading", "mark"], predicted: ["heading", "mark"] });

/** A course mark in the regatta scene: `order` is its index in `REGATTA_MARKS`. */
export const RegattaMark = defineComponent("techdemo.RegattaMark", { order: i32 });

/** The client's helm, per tick: the rudder, -1 (hard to port) … 1 (hard to starboard). */
export const RegattaHelm = defineInput("techdemo.RegattaHelm", { rudder: f32 });

/**
 * The course, x and z on the bay, rounded in order. `tools/office.mjs` writes the same marks into the regatta scene and
 * the bay (the test checks they agree). The last one is the far mark that interest management hides until the blue boat
 * comes near it.
 */
export const REGATTA_MARKS: readonly (readonly [number, number])[] = [
  [-24, -50],
  [-70, -56],
  [-50, -86],
];
/** How close a boat comes to its mark before it heads for the next one, in metres. */
export const MARK_RADIUS = 7;
/** Lane 1 sails this many metres outside lane 0's line (away from the course's middle), so the boats don't collide. */
export const LANE_OFFSET = 6;
/** The wind blows toward +X (from the open sea, the west): boats are slowest heading into it. */
const WIND_YAW = Math.PI / 2;

const CENTER_X = REGATTA_MARKS.reduce((s, m) => s + m[0], 0) / REGATTA_MARKS.length;
const CENTER_Z = REGATTA_MARKS.reduce((s, m) => s + m[1], 0) / REGATTA_MARKS.length;

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp1 = (v: number) => (v < -1 ? -1 : v > 1 ? 1 : v);

/** Where a boat in `lane` aims for mark `mark`: the mark, pushed `LANE_OFFSET` outward per lane. */
function aimX(mark: number, lane: number): number {
  const m = REGATTA_MARKS[mark]!;
  const dx = m[0] - CENTER_X, dz = m[1] - CENTER_Z, d = Math.hypot(dx, dz) || 1;
  return m[0] + (dx / d) * LANE_OFFSET * lane;
}
function aimZ(mark: number, lane: number): number {
  const m = REGATTA_MARKS[mark]!;
  const dx = m[0] - CENTER_X, dz = m[1] - CENTER_Z, d = Math.hypot(dx, dz) || 1;
  return m[1] + (dz / d) * LANE_OFFSET * lane;
}

/** The autopilot: the rudder that turns a boat at (x, z) with `heading` toward its lane's aim for `mark`. */
function steer(x: number, z: number, heading: number, mark: number, lane: number): number {
  const want = Math.atan2(aimX(mark, lane) - x, aimZ(mark, lane) - z);
  return clamp1(2.2 * wrap(want - heading));
}

/** Boat speed for a heading: full on a reach, 60% straight into the wind. */
function speedFor(base: number, heading: number): number {
  return base * (0.6 + 0.4 * Math.abs(Math.sin(heading - WIND_YAW + Math.PI / 2)));
}

// --- the mirror: what the regatta Worlds hold, for the Main World ---------------------------------------------------

/** Per lane: x, z, yaw (radians), next mark. */
const STRIDE = 4;

/**
 * The regatta as its two Worlds last saw it, written after each of their frames (no allocation). `server` is the truth,
 * `client` what the client World shows (ghosts the server drives only; a lane's `clientSeen` flag says whether it has
 * one yet). `predicted[lane]` is 1 while the client predicts that boat; `farMark` 1 while the far mark is relevant to the
 * client (interest management); `rtt` the client's smoothed round trip in ms; `connected` 1 while its connection is open.
 * `serverFrame`/`clientFrame` count the frames that wrote them.
 */
export const regattaMirror = {
  server: new Float64Array(2 * STRIDE),
  client: new Float64Array(2 * STRIDE),
  clientSeen: new Uint8Array(2),
  predicted: new Uint8Array(2),
  farMark: 0,
  rtt: 0,
  connected: 0,
  serverFrame: 0,
  clientFrame: 0,
  /** The template name of the client World now showing the regatta (the board recreates it to change conditions). */
  clientWorld: "RegattaClient",
};
export const MIRROR_STRIDE = STRIDE;

/** The bootstrap's client World: the one showing the regatta when a run starts. */
export const REGATTA_CLIENT_WORLD = "RegattaClient";

/**
 * Forget an earlier run (the editor's next Play, a new Engine in the same page): script modules outlive Worlds, so the
 * mirror would still name the World the board last switched to. The board calls this as it starts.
 */
export function resetRegattaMirror(): void {
  const m = regattaMirror;
  m.server.fill(0);
  m.client.fill(0);
  m.clientSeen.fill(0);
  m.predicted.fill(0);
  m.farMark = m.rtt = m.connected = m.serverFrame = m.clientFrame = 0;
  m.clientWorld = REGATTA_CLIENT_WORLD;
}

/** The yaw (radians about +Y) of a rotation, for the mirror. */
function yawOf(t: Transform): number {
  const q = t.rotation;
  return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
}

// --- systems ----------------------------------------------------------------------------------------------------------

/** Client: this tick's rudder for the boat this client owns, from the autopilot. Before the predicted move reads it. */
@system("techdemo.RegattaHelmInput", { worlds: ["client"] })
@updateInGroup(FixedStepSimulationSystemGroup)
@updateBefore(PredictedSimulationSystemGroup)
export class RegattaHelmInput implements ISystem {
  private boats!: QueryOf<typeof Transform, typeof RegattaBoat>;

  onCreate(state: SystemState): void {
    this.boats = state.query(Transform, RegattaBoat);
  }

  onUpdate(): void {
    for (const row of this.boats) {
      if (!row.node.getBehavior(Replicated)?.isPredictedLocally) continue;
      const p = row.transform.position, boat = row.regattaBoat;
      RegattaHelm.local.rudder = steer(p.x, p.z, boat.heading, boat.mark, boat.lane);
    }
  }
}

/**
 * Client and server: each boat sails toward its next mark (Unity's predicted simulation group). On the server it moves
 * both boats, the blue one by its owner's helm (by the autopilot while nobody owns it, or a tick's input hasn't come);
 * on the client only the blue one, ahead of the server, and again for the ticks since a correcting snapshot. It's
 * deterministic and touches only predicted values: the transform, `heading` and `mark`.
 */
@system("techdemo.RegattaSail", { worlds: ["client", "server"] })
@updateInGroup(PredictedSimulationSystemGroup)
export class RegattaSail implements ISystem {
  private boats!: QueryOf<typeof Transform, typeof RegattaBoat>;

  onCreate(state: SystemState): void {
    this.boats = state.query(Transform, RegattaBoat);
  }

  onUpdate(state: SystemState): void {
    const dt = state.dt;
    for (const row of this.boats) {
      const boat = row.regattaBoat, t = row.transform, p = t.position;
      const helm = RegattaHelm.of(row.node);
      const rudder = helm ? clamp1(helm.rudder) : steer(p.x, p.z, boat.heading, boat.mark, boat.lane);
      const heading = wrap(boat.heading + rudder * boat.turnRate * dt);
      const v = speedFor(boat.speed, heading);
      const x = p.x + Math.sin(heading) * v * dt, z = p.z + Math.cos(heading) * v * dt;
      p.set(x, p.y, z);
      t.rotation.set(0, Math.sin(heading / 2), 0, Math.cos(heading / 2));
      boat.heading = heading;
      if (Math.hypot(aimX(boat.mark, boat.lane) - x, aimZ(boat.mark, boat.lane) - z) < MARK_RADIUS) boat.mark = (boat.mark + 1) % REGATTA_MARKS.length;
    }
  }
}

/**
 * Server: every open connection joins the "regatta" interest group (the boats' `Replicated.group`), and the blue boat
 * belongs to the first open connection (back to the server when that connection goes).
 */
@system("techdemo.RegattaOwners", { worlds: ["server"] })
export class RegattaOwners implements ISystem {
  private connections!: QueryOf<typeof Connection>;
  private boats!: QueryOf<typeof Transform, typeof RegattaBoat>;

  onCreate(state: SystemState): void {
    this.connections = state.query(Connection);
    this.boats = state.query(Transform, RegattaBoat);
  }

  onUpdate(): void {
    let first = 0;
    for (const row of this.connections) {
      if (row.connection.state !== ConnectionState.open) continue;
      if (!Interest.inGroup(row.node, "regatta")) Interest.join(row.node, "regatta");
      if (first === 0) first = row.connection.id;
    }
    for (const row of this.boats) {
      if (row.regattaBoat.lane !== 0) continue;
      const rep = row.node.getBehavior(Replicated);
      if (!rep) continue;
      if (rep.ownerId !== 0 && !this.isOpen(rep.ownerId)) rep.ownerId = 0;
      if (rep.ownerId === 0 && first !== 0) rep.ownerId = first;
    }
  }

  private isOpen(id: number): boolean {
    for (const row of this.connections) if (row.connection.id === id && row.connection.state === ConnectionState.open) return true;
    return false;
  }
}

/** Server: the truth, into the mirror. */
@system("techdemo.RegattaMirrorServer", { worlds: ["server"] })
@updateInGroup(PresentationSystemGroup)
export class RegattaMirrorServer implements ISystem {
  private boats!: QueryOf<typeof Transform, typeof RegattaBoat>;

  onCreate(state: SystemState): void {
    this.boats = state.query(Transform, RegattaBoat);
  }

  onUpdate(): void {
    const out = regattaMirror.server;
    for (const row of this.boats) {
      const lane = row.regattaBoat.lane;
      if (lane !== 0 && lane !== 1) continue;
      const p = row.transform.position, o = lane * STRIDE;
      out[o] = p.x;
      out[o + 1] = p.z;
      out[o + 2] = yawOf(row.transform);
      out[o + 3] = row.regattaBoat.mark;
    }
    regattaMirror.serverFrame++;
  }
}

/** Client: what this World shows (the ghosts the server drives), whether it predicts them, the far mark, the link. */
@system("techdemo.RegattaMirrorClient", { worlds: ["client"] })
@updateInGroup(PresentationSystemGroup)
export class RegattaMirrorClient implements ISystem {
  private boats!: QueryOf<typeof Transform, typeof RegattaBoat>;
  private marks!: QueryOf<typeof Transform, typeof RegattaMark>;
  private connections!: QueryOf<typeof Connection>;

  onCreate(state: SystemState): void {
    this.boats = state.query(Transform, RegattaBoat);
    this.marks = state.query(Transform, RegattaMark);
    this.connections = state.query(Connection);
  }

  onUpdate(state: SystemState): void {
    const m = regattaMirror, out = m.client;
    m.clientSeen[0] = m.clientSeen[1] = 0;
    m.predicted[0] = m.predicted[1] = 0;
    for (const row of this.boats) {
      const lane = row.regattaBoat.lane;
      const rep = row.node.getBehavior(Replicated);
      if ((lane !== 0 && lane !== 1) || !rep?.isGhost) continue;
      const p = row.transform.position, o = lane * STRIDE;
      out[o] = p.x;
      out[o + 1] = p.z;
      out[o + 2] = yawOf(row.transform);
      out[o + 3] = row.regattaBoat.mark;
      m.clientSeen[lane] = 1;
      m.predicted[lane] = rep.isPredictedLocally ? 1 : 0;
    }
    // A scene ghost that stops being relevant is deactivated, so it leaves the query (ADR 0121).
    let far = 0;
    for (const row of this.marks) if (row.regattaMark.order === REGATTA_MARKS.length - 1 && row.node.getBehavior(Replicated)?.isGhost) far = 1;
    m.farMark = far;
    let open = 0;
    for (const row of this.connections) if (row.connection.state === ConnectionState.open) open = 1;
    m.connected = open;
    m.rtt = state.time.network?.rtt ?? 0;
    m.clientFrame++;
  }
}
