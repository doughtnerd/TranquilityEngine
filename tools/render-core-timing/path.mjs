// The camera path the station replays in each World: the night-city bench's (samples/nightcity/scripts/bench/benchCamera.ts
// and BenchPath.ts, which the proof's stations replay), as plain numbers. A scene with a `BenchPath` node is driven along
// the uniform Catmull-Rom spline through its children, looking LOOK_AHEAD of the path ahead; a scene without one (the
// tech demo) goes once around the bench's fallback orbit: a circle of ORBIT_RADIUS around the point that far in front of
// the camera's starting place, at its height, looking at the centre. The bench's code is TypeScript in a sample and the
// station's page runs from source text, so this is a port, kept to the same arithmetic and checked against it in
// path.test.mjs. Each function is self-contained (sent to the page as its source text): no import, no outer name.

/** The bench's constants (benchCamera.ts PATH_NODE, BenchPath.ts LOOK_AHEAD and ORBIT_RADIUS). */
export const PATH = Object.freeze({ node: "BenchPath", lookAhead: 0.01, orbitRadius: 30 });

/** The uniform Catmull-Rom spline through `p` (`[[x, y, z], …]`) at `t` (0..1 over the whole path): `[x, y, z]`. */
export function catmullRom(p, t) {
  const segments = p.length - 1;
  const x = Math.min(Math.max(t, 0), 1) * segments;
  const i = Math.min(segments - 1, Math.floor(x));
  const u = x - i;
  const p0 = p[Math.max(0, i - 1)], p1 = p[i], p2 = p[i + 1], p3 = p[Math.min(segments, i + 2)];
  const u2 = u * u, u3 = u2 * u;
  const c = (a, b, c2, d) => 0.5 * (2 * b + (-a + c2) * u + (2 * a - 5 * b + 4 * c2 - d) * u2 + (-a + 3 * b - 3 * c2 + d) * u3);
  return [c(p0[0], p1[0], p2[0], p3[0]), c(p0[1], p1[1], p2[1], p3[1]), c(p0[2], p1[2], p2[2], p3[2])];
}

/**
 * The camera's pose at `t` (0..1): `{ at: [x, y, z], yaw, pitch }` (radians; benchCamera.ts `aimCamera`'s: forward +Z,
 * yaw about Y, then pitch about X, positive X pitching the view down). `route` is `{ points }` (the path's control
 * points) or `{ orbit: { centre: [x, y, z], height, start, radius } }`; `lookAhead` a fraction of the path.
 */
export function poseAt(route, t, lookAhead) {
  const spline = (p, s) => {
    const segments = p.length - 1;
    const x = Math.min(Math.max(s, 0), 1) * segments;
    const i = Math.min(segments - 1, Math.floor(x));
    const u = x - i;
    const p0 = p[Math.max(0, i - 1)], p1 = p[i], p2 = p[i + 1], p3 = p[Math.min(segments, i + 2)];
    const u2 = u * u, u3 = u2 * u;
    const c = (a, b, c2, d) => 0.5 * (2 * b + (-a + c2) * u + (2 * a - 5 * b + 4 * c2 - d) * u2 + (-a + 3 * b - 3 * c2 + d) * u3);
    return [c(p0[0], p1[0], p2[0], p3[0]), c(p0[1], p1[1], p2[1], p3[1]), c(p0[2], p1[2], p2[2], p3[2])];
  };
  let at, look;
  if (route.points) {
    at = spline(route.points, t);
    look = spline(route.points, Math.min(1, t + lookAhead));
    if (t + lookAhead > 1) {
      // At the end, keep looking the way the path went (benchCamera.ts `splinePose`).
      const back = spline(route.points, 1 - lookAhead);
      look = [2 * at[0] - back[0], 2 * at[1] - back[1], 2 * at[2] - back[2]];
    }
  } else {
    const o = route.orbit;
    const a = o.start + t * Math.PI * 2;
    at = [o.centre[0] + Math.sin(a) * o.radius, o.height, o.centre[2] + Math.cos(a) * o.radius];
    look = [o.centre[0], o.centre[1], o.centre[2]];
  }
  const dx = look[0] - at[0], dy = look[1] - at[1], dz = look[2] - at[2];
  return { at, yaw: Math.atan2(dx, dz), pitch: -Math.atan2(dy, Math.hypot(dx, dz) || 1e-9) };
}

/**
 * The fallback orbit for a camera at `position` (`[x, y, z]`) whose forward axis is `forward` (BenchPath.ts `start`): the
 * centre `radius` ahead along the forward's horizontal part, at the camera's height.
 */
export function orbitOf(position, forward, radius) {
  const len = Math.hypot(forward[0], forward[2]) || 1;
  const centre = [position[0] + (forward[0] / len) * radius, position[1], position[2] + (forward[2] / len) * radius];
  return { centre, height: position[1], start: Math.atan2(position[0] - centre[0], position[2] - centre[2]), radius };
}

/** A rotation's forward axis (+Z) in world space, from its quaternion `[x, y, z, w]` (benchCamera.ts `forwardOf`). */
export function forwardOfQuaternion(q) {
  const [x, y, z, w] = q;
  return [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
}
