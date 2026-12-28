// The crowds' impostor cards (task D8c'): a card of four corners that turns about +Y to what the view looks from (a
// camera's eye, a shadow map's light, so a card's shadow has the agent's width), its UV the atlas tile of the
// direction it is seen from and the frame of its phase (`render/crowds/impostor.ts`).

const CROWD_TURN: f32 = 6.28318530718;

fn crowd_to_facing(corner: CrowdCorner) -> vec3f {
    return corner.facing.xyz - crowd_vec3(corner.agent) * corner.facing.w;
}

fn crowd_card(corner: CrowdCorner) -> vec2f {
    return vec2f(f32(corner.vertex & 1u), f32((corner.vertex >> 1u) & 1u));
}

fn crowd_local(corner: CrowdCorner, before: bool) -> CrowdLocal {
    let at = crowd_card(corner);
    let x = (at.x * 2.0 - 1.0) * crowd_baked(corner.part + BAKE_PART_HALF_WIDTH);
    let y = mix(crowd_baked(corner.part + BAKE_PART_BOTTOM), crowd_baked(corner.part + BAKE_PART_TOP), at.y);
    return CrowdLocal(vec3f(x, y, 0.0), vec3f(0.0, 0.0, 1.0), vec4f(0.0));
}

// Where the hashed cutout is read: a card has no pose.
fn crowd_rest(corner: CrowdCorner) -> vec3f {
    return crowd_local(corner, false).position;
}

// The yaw to what the view looks from; straight above or below, any will do.
fn crowd_eye_yaw(to: vec3f) -> f32 {
    if (abs(to.x) + abs(to.z) < 1e-6) {
        return 0.0;
    }
    return atan2(to.x, to.z);
}

fn crowd_yaw(corner: CrowdCorner, before: bool) -> f32 {
    return crowd_eye_yaw(crowd_to_facing(corner));
}

fn crowd_uv(corner: CrowdCorner) -> vec2f {
    let part = corner.part;
    let card = crowd_bake[crowd_clip(corner, false) + BAKE_CLIP_CARD];
    if (card == CROWD_NONE) {
        return vec2f(0.0);
    }
    let directions = max(crowd_bake[part + BAKE_PART_DIRECTIONS], 1u);
    let frames = max(crowd_bake[part + BAKE_PART_FRAMES], 1u);
    let columns = max(crowd_bake[part + BAKE_PART_COLUMNS], 1u);
    let rows = max(crowd_bake[part + BAKE_PART_ROWS], 1u);
    let heading = crowd_f32(corner.agent + CROWD_AGENT_HEADING);
    let turns = fract((crowd_eye_yaw(crowd_to_facing(corner)) - heading) / CROWD_TURN + 0.5 / f32(directions));
    let direction = min(u32(floor(turns * f32(directions))), directions - 1u);
    let frame = crowd_frames(crowd_frame[corner.agent + CROWD_AGENT_PHASES] & 0xffffu, frames).a;
    let tile = (card * directions + direction) * frames + frame;
    let at = crowd_card(corner);
    return vec2f((f32(tile % columns) + at.x) / f32(columns), (f32(tile / columns) + 1.0 - at.y) / f32(rows));
}

// The atlas has no tint slots: the first slot's of the agent's variant would colour skin and hair alike.
fn crowd_colour(corner: CrowdCorner) -> vec4f {
    return vec4f(1.0);
}
