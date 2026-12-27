//! Pilot of a Rust simulation core: movement, neighbour queries and path finding of `src/sim`.
//! Results are bit-identical to the TypeScript code: sin, cos and hypot come from the host, since V8's
//! differ from Rust's libm in the last bit for about 1 % of the arguments.
mod grid;
mod movement;
mod path;
mod spatial;

#[link(wasm_import_module = "m")]
extern "C" {
    fn sin(x: f64) -> f64;
    fn cos(x: f64) -> f64;
    fn atan2(y: f64, x: f64) -> f64;
    fn atan(x: f64) -> f64;
    fn hypot(x: f64, y: f64) -> f64;
}
#[inline(always)] pub fn m_sin(x: f64) -> f64 { unsafe { sin(x) } }
#[inline(always)] pub fn m_cos(x: f64) -> f64 { unsafe { cos(x) } }
#[inline(always)] pub fn m_atan2(y: f64, x: f64) -> f64 { unsafe { atan2(y, x) } }
#[inline(always)] pub fn m_atan(x: f64) -> f64 { unsafe { atan(x) } }
#[inline(always)] pub fn m_hypot(x: f64, y: f64) -> f64 { unsafe { hypot(x, y) } }

/// Math.round for the non-negative and small negative values of grid indices.
#[inline(always)]
pub fn round(x: f64) -> f64 {
    let r = x.floor();
    if x - r >= 0.5 { r + 1.0 } else { r }
}
#[inline(always)]
pub fn clamp(v: f64, lo: f64, hi: f64) -> f64 { if v < lo { lo } else if v > hi { hi } else { v } }

/// Everything the core holds (one match per module instance).
pub struct Core {
    pub ter: grid::Terrain,
    pub navs: Vec<path::Nav>,
    pub hash: spatial::Hash,
    pub mv: movement::Mover,
    pub scratch: path::Scratch,
}
static mut CORE: Option<Core> = None;
#[allow(static_mut_refs)]
pub fn core() -> &'static mut Core { unsafe { CORE.as_mut().unwrap() } }

/// Zeroed, 8-byte aligned memory for the host to fill; it lives as long as the module.
#[no_mangle]
pub extern "C" fn alloc(bytes: usize) -> *mut u8 {
    let v = vec![0u64; bytes.div_ceil(8)];
    Box::leak(v.into_boxed_slice()).as_mut_ptr() as *mut u8
}

#[no_mangle]
pub unsafe extern "C" fn init(nx: usize, nz: usize, h: *const f32, g: *const u8, bnx: usize, bnz: usize, b: *const u8, width: f64, depth: f64) {
    let n = nx * nz;
    CORE = Some(Core {
        ter: grid::Terrain {
            nx, nz, bnx, bnz, width, depth,
            h: std::slice::from_raw_parts(h, n), g: std::slice::from_raw_parts(g, n), b: std::slice::from_raw_parts(b, bnx * bnz),
        },
        navs: Vec::new(),
        hash: spatial::Hash::new(32.0, width, depth),
        mv: movement::Mover::default(),
        scratch: path::Scratch::default(),
    });
}
#[no_mangle]
pub extern "C" fn hash_size(size: f64) { let c = core(); c.hash = spatial::Hash::new(size, c.ter.width, c.ter.depth); }
