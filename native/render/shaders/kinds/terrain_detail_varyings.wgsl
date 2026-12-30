    // A terrain's details' (task D17a part 2): the instance's tint, linear, which multiplies its base colour; w: 1
    // where the mesh's normals are kept on a back face (`terrain_detail_flags::KEEPS_NORMALS`), else 0.
    @location(13) @interpolate(flat) detail_tint: vec4f,
