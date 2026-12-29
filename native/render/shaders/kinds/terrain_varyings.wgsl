    // The terrain's (task D17a): the pixel's place in the terrain's own space, x and z metres from its corner and y
    // metres above its lowest height.
    @location(13) terrain_at: vec3f,
    // The word of the frame's buffer its terrain's record is at.
    @location(14) @interpolate(flat) terrain_record: u32,
