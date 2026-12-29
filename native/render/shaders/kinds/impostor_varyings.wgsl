    // The impostor kind's varyings (`kind/varyings`; task D14 part 2): the columns of the inverse of the instance's
    // linear part (world to the model's space; its transpose turns a model-space normal to the world), and in the
    // three w the centre of the model's bounding sphere in the world. Flat: an instance's, the same at every corner.
    // With these and the pixel's world position the fragment stage has the pixel and the camera in the model's
    // space; the normals' matrix is whole, so a sheared or unevenly scaled model is lit right (nine numbers and
    // three, the twelve a kind's three locations hold).
    @location(13) @interpolate(flat) impostor_x: vec4f,
    @location(14) @interpolate(flat) impostor_y: vec4f,
    @location(15) @interpolate(flat) impostor_z: vec4f,
