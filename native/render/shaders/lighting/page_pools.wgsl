// The pages' pools and their table (`lighting/pages.wgsl` asks), which stand in the places of the cascades, of the spot lights'
// maps and of the local maps' records where the row's `LIGHTING_PAGES` is set.
fn pool_depth(composed: bool, texel: vec2i) -> f32 {
    if (composed) {
        return textureLoad(spot_shadows, texel, 0, 0);
    }
    return textureLoad(shadow_cascades, texel, 0, 0);
}

fn page_entry(entry: u32) -> vec2u {
    let two = light_shadows[entry / 2u];
    return select(two.zw, two.xy, (entry & 1u) == 0u);
}
