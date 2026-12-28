//! The slots' typed contexts and the shading models (`api-and-models.md` section 6.3; task D2).
//!
//! A slot's contribution is a function that sees only its slot's contexts (and its own uniforms): each context is a
//! WGSL struct whose fields this table declares ([`Context::wgsl`] writes the struct), passed by pointer under the
//! parameter name [`Context::var`]. A template that has a slot holds a `var` of that name and type where the slot's
//! marker is, so the call the composer writes there is `owner__slot(&surface)`.
//!
//! **Lighting reads only what a G-buffer could hold.** A lighting slot's contexts are [`GBUFFER`], [`PIXEL`] and its
//! own ([`LIGHT`], [`TOTALS`], [`ENV`], [`COAT`], [`AREA`], [`TRANSLUCENCY`]: `slots.ts`'s sets), never [`SURFACE`];
//! the composer checks each lighting contribution's `reads` against them and refuses a
//! name outside (`crate::fill`). So a hair, skin or eye plugin written once runs in the forward colour pass and in a
//! deferred resolve pass alike.
//!
//! **Shading models** ([`ShadingModel`]): the id the material table's `shadingModel` holds and the lighting half reads
//! from `GBufferCtx.shading_model`; the nine built-in shaders map onto them ([`BUILTIN_SHADERS`]).

use alloc::string::String;
use core::fmt::Write;

/// One field of a context.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Field {
    pub name: &'static str,
    /// Its WGSL type.
    pub ty: &'static str,
}

/// One context: its struct's name, the parameter (and template variable) name it is passed under, and its fields.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Context {
    pub name: &'static str,
    pub var: &'static str,
    pub fields: &'static [Field],
}

const fn f(name: &'static str, ty: &'static str) -> Field {
    Field { name, ty }
}

/// `V`: the vertex stage's (section 6.3: `pos_local`, `pos_world`, `normal`, `uv`, `instance`), with the previous
/// frame's world position that `previousPosition` writes, and the contract of milestone CM3's step 2 (task D3′,
/// rulings R119 and R121; `layouts.md`, "The contexts' second half"):
///
/// - `uv2`: the mesh's second UV set (the `UV2` stream, variant `UV2`); without it, the UV set (`uv`) as it was given.
/// - `tangent`: xyz the mesh's tangent **in object space** at every vertex slot, w its handedness (the `TANGENT`
///   stream, variant `TANGENT`); `vec4f(0)` without it. The template turns it to world space after `vertex.end`.
/// - `own0`, `own1`: a registered shader's or a plugin's own varyings, written by code at `vertex.end` or before and
///   read as `SurfaceCtx.own0`, `own1` from `fragment.begin` on; 0 until written. The varyings are declared only for
///   a variant whose code names them ([`uses_own_varyings`], the define [`OWN_VARYINGS`]). Each has one writer in a
///   module: two owners that write it are refused by name (`crate::fill::check_contributions`).
/// - `inst_st`: the instance's lightmap rectangle, xy the scale and zw the offset (the instance record's words 34
///   and 35 as 16-bit fixed point, `render_shader::geometry::write_instance`); 0 for an instance with none, and in
///   the casters, whose records hold a matrix alone.
pub const VERTEX: Context = Context {
    name: "VertexCtx",
    var: "vertex",
    fields: &[
        f("pos_local", "vec3f"),
        f("pos_world", "vec3f"),
        f("prev_world", "vec3f"),
        f("normal", "vec3f"),
        f("uv", "vec2f"),
        f("instance", "u32"),
        f("uv2", "vec2f"),
        f("tangent", "vec4f"),
        f("own0", "vec4f"),
        f("own1", "vec4f"),
        f("inst_st", "vec4f"),
    ],
};

/// `S`: the surface the base pass computes, with step 2's contract (as [`VERTEX`]'s): `uv2` (the second UV set's
/// varying; without it, `uv`), `tangent` (xyz the tangent **in world space**, unit length, w its handedness;
/// `vec4f(0)` without the stream), `own0` and `own1` (the vertex stage's own varyings, as interpolated; 0 where no
/// code wrote them). They are read: what a slot writes to them is not kept.
pub const SURFACE: Context = Context {
    name: "SurfaceCtx",
    var: "surface",
    fields: &[
        f("albedo", "vec3f"),
        f("alpha", "f32"),
        f("normal_w", "vec3f"),
        f("pos_w", "vec3f"),
        f("uv", "vec2f"),
        f("roughness", "f32"),
        f("metallic", "f32"),
        f("reflectivity", "vec3f"),
        f("occlusion", "f32"),
        f("emissive", "vec3f"),
        f("view_dir", "vec3f"),
        f("ndv", "f32"),
        f("uv2", "vec2f"),
        f("tangent", "vec4f"),
        f("own0", "vec4f"),
        f("own1", "vec4f"),
    ],
};

/// The define of a variant whose code names a context's own varyings (`own0` or `own1`, [`uses_own_varyings`]):
/// the templates declare the two `vec4f` varyings at locations 11 and 12 under it (R119). It starts with `SLOTS`, as
/// the composer's other defines do, so the casters' hybrid resolver (`passes/shader.rs`) never takes it.
pub const OWN_VARYINGS: &str = "SLOTS_OWN";

/// Whether `text` (a contribution's WGSL) names a context's own varyings: a field access `.own0` or `.own1` (as
/// `vertex.own0`, `(*surface).own1`), outside a `//` comment. How the composer decides to declare them: the code of a
/// variant either names them or reads nothing from them.
pub fn uses_own_varyings(text: &str) -> bool {
    text.lines().any(|line| {
        let code = match line.find("//") {
            Some(at) => &line[..at],
            None => line,
        };
        ["own0", "own1"].iter().any(|name| {
            code.match_indices(name).any(|(at, _)| {
                let before = code[..at].trim_end_matches([' ', '\t']);
                let after = code[at + name.len()..].chars().next();
                before.ends_with('.')
                    && !after.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
            })
        })
    })
}

/// The two own varyings, by the lane [`writes_own_varying`] takes.
pub const OWN_LANES: [&str; 2] = ["own0", "own1"];

/// Whether `text` (vertex code's WGSL) writes the own varying `OWN_LANES[lane]`: a member access of it, or of a
/// component of it, before an assignment (`vertex.own0 = …`, `(*vertex).own1.xy *= …`), or behind an address-of
/// (`&vertex.own0`, handed to a function that may write it), outside comments. Reading it is not writing it.
pub fn writes_own_varying(text: &str, lane: usize) -> bool {
    let code = without_comments(text);
    let name = OWN_LANES[lane];
    code.match_indices(name).any(|(at, _)| {
        let after = &code[at + name.len()..];
        let named = |c: char| c.is_ascii_alphanumeric() || c == '_';
        let Some(object) = code[..at].trim_end().strip_suffix('.') else {
            return false;
        };
        !after.starts_with(named) && (is_assigned(after) || has_address_taken(object))
    })
}

/// `text` with each comment made a space.
fn without_comments(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('/') {
        let (before, from) = rest.split_at(at);
        out.push_str(before);
        let end = if from.starts_with("//") {
            from.find('\n').unwrap_or(from.len())
        } else if from.starts_with("/*") {
            from[2..].find("*/").map_or(from.len(), |end| end + 4)
        } else {
            out.push('/');
            rest = &from[1..];
            continue;
        };
        out.push(' ');
        rest = &from[end..];
    }
    out.push_str(rest);
    out
}

/// Whether what follows a member access is an assignment to it, past the components it takes (`.xy`, `[1]`).
fn is_assigned(after: &str) -> bool {
    let mut rest = after.trim_start();
    loop {
        if let Some(component) = rest.strip_prefix('.') {
            rest = component
                .trim_start()
                .trim_start_matches(|c: char| c.is_ascii_alphanumeric() || c == '_')
                .trim_start();
        } else if let Some((_, past)) = rest.strip_prefix('[').and_then(|index| index.split_once(']')) {
            rest = past.trim_start();
        } else {
            break;
        }
    }
    let operator = ["<<", ">>", "+", "-", "*", "/", "%", "&", "|", "^"];
    let value = operator.iter().find_map(|op| rest.strip_prefix(op)).unwrap_or(rest);
    value.starts_with('=') && !value.starts_with("==")
}

/// Whether the object a member is taken of (the text before its `.`) stands behind an address-of: `&vertex`,
/// `&(*vertex)`; not behind the `&&` of a condition.
fn has_address_taken(object: &str) -> bool {
    let before = object
        .trim_end_matches(|c: char| c.is_whitespace() || c == ')')
        .trim_end_matches(|c: char| c.is_ascii_alphanumeric() || c == '_')
        .trim_end_matches(|c: char| c.is_whitespace() || c == '(' || c == '*');
    before.ends_with('&') && !before.ends_with("&&")
}

/// What a G-buffer could hold: all a lighting slot reads of the surface. `params` is the material's `shadingParams`.
pub const GBUFFER: Context = Context {
    name: "GBufferCtx",
    var: "gbuffer",
    fields: &[
        f("albedo", "vec3f"),
        f("normal_w", "vec3f"),
        f("roughness", "f32"),
        f("metallic", "f32"),
        f("reflectivity", "vec3f"),
        f("occlusion", "f32"),
        f("emissive", "vec3f"),
        f("pos_w", "vec3f"),
        f("view_dir", "vec3f"),
        f("shading_model", "u32"),
        f("params", "array<vec4f, 2>"),
    ],
};

/// The pixel a lighting slot shades, which the colour pass and a resolve pass both know (`slots.ts`'s `PIXEL`).
pub const PIXEL: Context = Context {
    name: "PixelCtx",
    var: "pixel",
    fields: &[f("frag_coord", "vec4f")],
};

/// `L`: one light of the loop.
pub const LIGHT: Context = Context {
    name: "LightCtx",
    var: "light",
    fields: &[
        f("index", "u32"),
        f("dir", "vec3f"),
        f("color", "vec3f"),
        f("atten", "f32"),
        f("shadow", "f32"),
        f("ndl", "f32"),
    ],
};

/// `T`: the lighting's accumulators, the summed direct diffuse and specular.
pub const TOTALS: Context = Context {
    name: "TotalsCtx",
    var: "totals",
    fields: &[f("diffuse", "vec3f"), f("specular", "vec3f")],
};

/// The environment's terms (`slots.ts`'s `ENV`).
pub const ENV: Context = Context {
    name: "EnvCtx",
    var: "env",
    fields: &[f("env_irradiance", "vec3f"), f("env_radiance", "vec3f")],
};

/// The clear coat's (`COAT`).
pub const COAT: Context = Context {
    name: "CoatCtx",
    var: "coat",
    fields: &[
        f("coat_normal", "vec3f"),
        f("coat_roughness", "f32"),
        f("coat_radiance", "vec3f"),
    ],
};

/// An area light's linearly transformed cosines (`AREA`): diffuse and specular form factors, LTC2's Fresnel terms.
pub const AREA: Context = Context {
    name: "AreaCtx",
    var: "area",
    fields: &[
        f("area_diffuse", "vec3f"),
        f("area_specular", "vec3f"),
        f("area_fresnel", "vec2f"),
    ],
};

/// Babylon's translucency (`TRANSLUCENCY`): the share of the environment's diffuse kept on the front, and what comes
/// through.
pub const TRANSLUCENCY: Context = Context {
    name: "TranslucencyCtx",
    var: "translucency",
    fields: &[f("translucency", "f32"), f("transmitted", "vec3f")],
};

/// Every context, in the order [`contexts_wgsl`] writes them.
pub const CONTEXTS: [Context; 10] = [
    VERTEX,
    SURFACE,
    GBUFFER,
    PIXEL,
    LIGHT,
    TOTALS,
    ENV,
    COAT,
    AREA,
    TRANSLUCENCY,
];

impl Context {
    /// The struct's WGSL text.
    pub fn wgsl(&self) -> String {
        let mut out = String::new();
        let _ = writeln!(out, "struct {} {{", self.name);
        for field in self.fields {
            let _ = writeln!(out, "    {}: {},", field.name, field.ty);
        }
        out.push_str("}\n");
        out
    }

    /// The field named `name`.
    pub fn field(&self, name: &str) -> Option<&'static Field> {
        self.fields.iter().find(|f| f.name == name)
    }
}

/// Every context's struct, one module's text (the composer's generated `composer/contexts`).
pub fn contexts_wgsl() -> String {
    let mut out = String::new();
    out.push_str("// The slots' contexts, written by the composer from its table (render_shader::context).\n");
    for (i, context) in CONTEXTS.iter().enumerate() {
        if i > 0 {
            out.push('\n');
        }
        out.push_str(&context.wgsl());
    }
    out
}

/// A shading model: the id the material table's `shadingModel` holds (section 6.3, R8).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[repr(u32)]
pub enum ShadingModel {
    Default = 0,
    Unlit = 1,
    Hair = 2,
    Skin = 3,
    Eye = 4,
    Subsurface = 5,
    Sprite = 6,
}

/// Every shading model, by id.
pub const SHADING_MODELS: [ShadingModel; 7] = [
    ShadingModel::Default,
    ShadingModel::Unlit,
    ShadingModel::Hair,
    ShadingModel::Skin,
    ShadingModel::Eye,
    ShadingModel::Subsurface,
    ShadingModel::Sprite,
];

impl ShadingModel {
    /// The id.
    pub const fn id(self) -> u32 {
        self as u32
    }

    /// The model of `id`.
    pub const fn from_id(id: u32) -> Option<ShadingModel> {
        if (id as usize) < SHADING_MODELS.len() {
            Some(SHADING_MODELS[id as usize])
        } else {
            None
        }
    }

    /// Its name, as the material table and the editor write it.
    pub const fn name(self) -> &'static str {
        match self {
            ShadingModel::Default => "default",
            ShadingModel::Unlit => "unlit",
            ShadingModel::Hair => "hair",
            ShadingModel::Skin => "skin",
            ShadingModel::Eye => "eye",
            ShadingModel::Subsurface => "subsurface",
            ShadingModel::Sprite => "sprite",
        }
    }

    /// The WGSL constant's name the composer declares for it (`SHADING_MODEL_HAIR`).
    pub const fn constant(self) -> &'static str {
        match self {
            ShadingModel::Default => "SHADING_MODEL_DEFAULT",
            ShadingModel::Unlit => "SHADING_MODEL_UNLIT",
            ShadingModel::Hair => "SHADING_MODEL_HAIR",
            ShadingModel::Skin => "SHADING_MODEL_SKIN",
            ShadingModel::Eye => "SHADING_MODEL_EYE",
            ShadingModel::Subsurface => "SHADING_MODEL_SUBSURFACE",
            ShadingModel::Sprite => "SHADING_MODEL_SPRITE",
        }
    }
}

/// The nine built-in shaders (section 3.4's ids, in order) and the shading model each draws with.
pub const BUILTIN_SHADERS: [(&str, ShadingModel); 9] = [
    ("lit", ShadingModel::Default),
    ("unlit", ShadingModel::Unlit),
    ("physical", ShadingModel::Default),
    ("hair", ShadingModel::Hair),
    ("skin", ShadingModel::Skin),
    ("eye", ShadingModel::Eye),
    ("subsurface", ShadingModel::Subsurface),
    ("sprite-lit", ShadingModel::Sprite),
    ("sprite-unlit", ShadingModel::Unlit),
];

/// The shading models' constants, one module's text: `const SHADING_MODEL_HAIR: u32 = 2u;` and so on, in id order.
pub fn shading_models_wgsl() -> String {
    let mut out = String::new();
    out.push_str("// The shading models' ids, written by the composer from its table (render_shader::context).\n");
    for model in SHADING_MODELS {
        let _ = writeln!(out, "const {}: u32 = {}u;", model.constant(), model.id());
    }
    out
}
