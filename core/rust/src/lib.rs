//! The simulation of the game in Rust: `gen` is made from src/sim by core/compiler, `rt` is what it stands on. This is its border to the host.
pub mod gen;
pub mod rt;
use gen::entry;
use rt::*;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "m")]
extern "C" {
    fn fail(p: *const u8, n: usize);
}

static mut MATCH: Option<P<gen::shapes::Match>> = None;
static mut OUT: String = String::new();

#[no_mangle]
pub extern "C" fn alloc(n: usize) -> *mut u8 {
    Box::leak(vec![0u8; n].into_boxed_slice()).as_mut_ptr()
}
/// Takes a text written into `alloc`ed memory.
unsafe fn take(p: *mut u8, n: usize) -> J {
    let b = Box::from_raw(std::ptr::slice_from_raw_parts_mut(p, n));
    J::parse(std::str::from_utf8(&b).unwrap())
}
#[no_mangle]
pub extern "C" fn init() {
    #[cfg(target_arch = "wasm32")]
    std::panic::set_hook(Box::new(|i| {
        let t = i.to_string();
        unsafe { fail(t.as_ptr(), t.len()) }
    }));
    gen::init();
}
#[no_mangle]
#[allow(static_mut_refs)]
pub extern "C" fn create(data: *mut u8, dn: usize, config: *mut u8, cn: usize) {
    unsafe {
        let (d, c) = (take(data, dn), take(config, cn));
        MATCH = Some(entry::createMatch(Val::from_json(&d), Val::from_json(&c)));
    }
}
#[no_mangle]
#[allow(static_mut_refs)]
pub extern "C" fn step() {
    unsafe {
        entry::step(MATCH.unwrap());
        MATCH.unwrap().world.fx.set_len(0.0);
        if gc::stats().0 > 64 << 20 {
            gc::collect(
                || {
                    gen::mark_globals();
                    MATCH.mark();
                },
                &gen::weak(),
            );
        }
    }
}
/// The state of the war as JSON; its text is at `out_at`.
#[no_mangle]
#[allow(static_mut_refs)]
pub extern "C" fn dump() -> usize {
    unsafe {
        OUT.clear();
        let w = MATCH.unwrap().world;
        let mut c = '{';
        macro_rules! put { ($($n:ident)*) => { $(OUT.push(c); c = ','; OUT.push_str(concat!("\"", stringify!($n), "\":")); w.$n.to_json(&mut OUT);)* } }
        put!(tick aliveUnits ships factions objectives projectiles planes bombs forts places econ rngCombat rngScatter rngAi hostile pacts result nextId visibleTo lastSeen);
        let _ = c;
        OUT.push('}');
        OUT.len()
    }
}
/// A number for the state, to find the tick at which two cores part: checkwar.ts makes the same.
#[no_mangle]
pub extern "C" fn digest() -> f64 {
    let w = unsafe { MATCH.unwrap() }.world;
    let mut h = 2166136261u32;
    let mut mix = |v: f64| {
        let b = v.to_bits();
        h = (h ^ b as u32).wrapping_mul(16777619);
        h = (h ^ (b >> 32) as u32).wrapping_mul(16777619);
    };
    for u in each(w.aliveUnits) {
        for v in [u.id, u.pos.x, u.pos.z, u.hp, u.morale, u.suppression, u.ammo, u.heading, u.turret, u.path.len()] {
            mix(v)
        }
    }
    for f in each(w.factions) {
        mix(f.p);
        mix(f.m);
    }
    mix(num::i(w.rngAi.state) as u32 as f64);
    mix(num::i(w.rngCombat.state) as u32 as f64);
    mix(num::i(w.rngScatter.state) as u32 as f64);
    h as f64
}
#[no_mangle]
#[allow(static_mut_refs)]
pub extern "C" fn out_at() -> *const u8 {
    unsafe { OUT.as_ptr() }
}
static mut MAP: Option<P<gen::shapes::MapDef>> = None;
/// Makes a map; `map_json` tells it.
#[no_mangle]
pub extern "C" fn map_make(opt: *mut u8, n: usize) {
    unsafe {
        let o = take(opt, n);
        MAP = Some(entry::generateMap(Val::from_json(&o)));
    }
}
#[no_mangle]
#[allow(static_mut_refs)]
pub extern "C" fn map_json() -> usize {
    unsafe {
        OUT.clear();
        MAP.unwrap().to_json(&mut OUT);
        MAP = None;
        gc::collect(
            || {
                gen::mark_globals();
                MATCH.mark();
            },
            &gen::weak(),
        );
        OUT.len()
    }
}
