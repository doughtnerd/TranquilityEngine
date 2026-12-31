// A terrain's height texture into the field's heights (`heights.rs`): metres above the terrain's lowest point.
struct Params { first: u32, columns: u32, rows: u32, scale: f32 }

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> heights: array<f32>;
@group(0) @binding(2) var samples: texture_2d_array<f32>;

@compute @workgroup_size(8, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
    if (id.x >= params.columns || id.y >= params.rows) {
        return;
    }
    // A sample's high byte is in red and its low byte in green.
    let sample = textureLoad(samples, id.xy, 0, 0);
    let value = round(sample.r * 255.0) * 256.0 + round(sample.g * 255.0);
    heights[params.first + id.y * params.columns + id.x] = value * params.scale;
}
