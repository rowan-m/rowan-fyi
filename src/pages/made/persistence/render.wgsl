struct Uniforms {
    gravity: vec2f,
    angles: vec4f,
    dt: f32,
    theme: u32,
}
@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct Particle {
    pos: vec2f,
    prev_pos: vec2f,
    dist_from_center: f32,
    radius: f32,
    is_pinned: f32,
    padding: vec3f,
}
@group(0) @binding(1) var<storage, read> particles: array<Particle>;

struct VertexOutput {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
    @location(1) color: vec3f,
}

// Draw a segment using a thick quad
@vertex
fn vs_main(@builtin(vertex_index) vertex_index: u32, @builtin(instance_index) instance_index: u32) -> VertexOutput {
    var out: VertexOutput;

    // 3 hands * 19 segments = 57 instances
    let segments_per_hand = 19u;
    let hand_type = instance_index / segments_per_hand;
    let segment_idx = instance_index % segments_per_hand;
    let p_idx = hand_type * 20u + segment_idx;

    let p1 = particles[p_idx];
    let p2 = particles[p_idx + 1u];

    let dir = p2.pos - p1.pos;
    let len = length(dir);
    let n_dir = dir / (len + 0.0001);
    let normal = vec2f(-n_dir.y, n_dir.x);

    // Expand segment slightly beyond p1 and p2 to overlap smoothly
    let overlap = 1.0;

    var world_pos = vec2f(0.0);
    var uv = vec2f(0.0);

    if (vertex_index == 0u) {
        world_pos = p1.pos - normal * p1.radius - n_dir * overlap;
        uv = vec2f(-1.0, -1.0);
    }
    else if (vertex_index == 1u) {
        world_pos = p2.pos - normal * p2.radius + n_dir * overlap;
        uv = vec2f(1.0, -1.0);
    }
    else if (vertex_index == 2u) {
        world_pos = p1.pos + normal * p1.radius - n_dir * overlap;
        uv = vec2f(-1.0, 1.0);
    }
    else if (vertex_index == 3u) {
        world_pos = p1.pos + normal * p1.radius - n_dir * overlap;
        uv = vec2f(-1.0, 1.0);
    }
    else if (vertex_index == 4u) {
        world_pos = p2.pos - normal * p2.radius + n_dir * overlap;
        uv = vec2f(1.0, -1.0);
    }
    else if (vertex_index == 5u) {
        world_pos = p2.pos + normal * p2.radius + n_dir * overlap;
        uv = vec2f(1.0, 1.0);
    }

    let ndc_x = (world_pos.x / 500.0) - 1.0;
    let ndc_y = 1.0 - (world_pos.y / 500.0);
    out.position = vec4f(ndc_x, ndc_y, 0.0, 1.0);
    out.uv = uv;

    // Colors
    var col = vec3f(0.0);
    if (uniforms.theme == 1u) { // night
        if (hand_type == 2u) {
            col = vec3f(0.15, 0.95, 0.47); // hsl(156, 90%, 55%)
        } else {
            col = vec3f(0.53, 0.98, 0.71); // hsl(156, 90%, 75%)
        }
    } else { // day
        if (hand_type == 2u) {
            col = vec3f(0.93, 0.6, 0.6); // #e99
        } else {
            col = vec3f(0.6, 0.6, 0.6); // #999
        }
    }
    out.color = col;

    return out;
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4f {
    // Antialias across the width of the hand segment (uv.y) with premultiplied alpha
    let side_dist = abs(in.uv.y);
    let alpha = smoothstep(1.0, 0.85, side_dist);
    return vec4f(in.color * alpha, alpha);
}
