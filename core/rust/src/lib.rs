//! The simulation of the game in Rust: `gen` is made from src/sim by core/compiler, `rt` is what it stands on. This is its border to the host.
pub mod gen;
pub mod rt;
use gen::entry;
use rt::*;

/// What lives from call to call: the war, or (in the thread of the staff) its copy, and a map that was asked for alone.
static mut WAR: Option<P<gen::shapes::War>> = None;
static mut COPY: Option<P<gen::shapes::StaffCopy>> = None;
static mut WATCHED: Option<P<gen::shapes::Watched>> = None;
static mut MAP: Option<P<gen::shapes::MapDef>> = None;
static mut OUT: Vec<u8> = Vec::new();
/// What the last error said.
static mut FAULT: String = String::new();

fn war() -> P<gen::shapes::War> {
    unsafe { WAR }.expect("no war is open")
}

#[no_mangle]
pub extern "C" fn alloc(n: usize) -> *mut u8 {
    Box::leak(vec![0u8; n].into_boxed_slice()).as_mut_ptr()
}
/// Between calls only: nothing but what is named here is held.
#[allow(static_mut_refs)]
unsafe fn collect() {
    gc::collect(
        || {
            gen::mark_globals();
            WAR.mark();
            COPY.mark();
            WATCHED.mark();
            MAP.mark();
        },
        &gen::weak(),
    );
}
#[no_mangle]
pub extern "C" fn init() {
    #[cfg(target_arch = "wasm32")]
    std::panic::set_hook(Box::new(|i| {
        // (then the program stops with a trap, which the host catches: it asks for `fault` and may go on calling)
        unsafe { FAULT = i.to_string() }
    }));
    gen::init();
}

/// The one way in: a message `[name, argument, ...]` (src/core/wire.ts), written into `alloc`ed memory; its answer is at `out_at`, that long.
#[no_mangle]
#[allow(static_mut_refs)]
pub extern "C" fn call(p: *mut u8, n: usize) -> usize {
    unsafe {
        let b = Box::from_raw(std::ptr::slice_from_raw_parts_mut(p, n));
        let len = u32::from_le_bytes(b[..4].try_into().unwrap()) as usize;
        let j = J::parse(std::str::from_utf8(&b[8..8 + len]).unwrap());
        let kept = json::kept();
        kept.clear();
        kept.extend_from_slice(&b[(8 + len).next_multiple_of(8).min(n)..]);
        drop(b);
        let mut text = String::new();
        run(&j, &mut text);
        if text.is_empty() {
            text.push_str("null")
        }
        OUT.clear();
        OUT.extend_from_slice(&(text.len() as u32).to_le_bytes());
        OUT.extend_from_slice(&[0; 4]);
        OUT.extend_from_slice(text.as_bytes());
        OUT.resize(OUT.len().next_multiple_of(8), 0);
        OUT.extend_from_slice(json::kept());
        if gc::stats().0 > 64 << 20 {
            collect()
        }
        OUT.len()
    }
}
#[no_mangle]
#[allow(static_mut_refs)]
pub extern "C" fn out_at() -> *const u8 {
    unsafe { OUT.as_ptr() }
}

/// The text of the error that has stopped a call, in the place of an answer.
#[no_mangle]
#[allow(static_mut_refs)]
pub extern "C" fn fault() -> usize {
    unsafe {
        OUT = std::mem::take(&mut FAULT).into_bytes();
        OUT.len()
    }
}

fn run(j: &J, out: &mut String) {
    let J::Arr(a) = j else { panic!("a message is a list") };
    let J::Str(name) = &a[0] else { panic!("a message begins with a name") };
    // (the arguments are read before the place beside the text is written to)
    macro_rules! ask { ($f:ident $(, $x:expr)*) => {{ let r = entry::$f($($x),*); json::kept().clear(); r.to_json(out) }} }
    macro_rules! arg { ($i:literal) => { Val::from_json(&a[$i]) } }
    unsafe {
        match name.as_str() {
            "openWar" => {
                WAR = Some(entry::openWar(arg!(1), arg!(2), arg!(3), arg!(4)));
                collect()
            }
            "openStaff" => {
                COPY = Some(entry::openStaff(arg!(1), arg!(2), arg!(3)));
                collect()
            }
            "judge" => ask!(judge, COPY.expect("no copy is open"), arg!(1)),
            "opened" => ask!(warOpened, war()),
            "command" => ask!(warCommand, war(), arg!(1), arg!(2)),
            "flush" => ask!(warFlush, war()),
            "runTo" => ask!(warRunTo, war(), arg!(1), arg!(2)),
            "snapshot" => ask!(warSnapshot, war(), arg!(1)),
            "waits" => ask!(warWaits, war()),
            "over" => ask!(warOver, war()),
            "results" => ask!(takeResults, war()),
            "forecast" => ask!(warForecast, war(), arg!(1), arg!(2), arg!(3)),
            "asks" => ask!(takeAsks, war()),
            "answer" => ask!(answerStaff, war(), arg!(1)),
            "staffHere" => ask!(staffHere, war()),
            // a war without a screen (scripts/quickwar)
            "asked" => ask!(warAsked, war()),
            "watch" => WATCHED = Some(entry::watchWar(war(), arg!(1), arg!(2), arg!(3))),
            "watchSecond" => ask!(watchSecond, WATCHED.expect("nobody watches"), arg!(1)),
            "watchResult" => ask!(watchResult, WATCHED.expect("nobody watches"), arg!(1)),
            // for the checks (core/)
            "state" => state(out),
            "map" => {
                let m = entry::generateMap(arg!(1));
                json::kept().clear();
                m.to_json(out)
            }
            _ => panic!("{name}: no such call"),
        }
    }
}

/// One tick. 0: done; 1: it waits for the staff, and nothing has happened; 2: the war is over.
#[no_mangle]
pub extern "C" fn step() -> u32 {
    let w = war();
    if entry::warOver(w) {
        return 2;
    }
    if entry::warWaits(w) {
        return 1;
    }
    entry::warStep(w);
    if gc::stats().0 > 64 << 20 {
        unsafe { collect() }
    }
    0
}
#[no_mangle]
pub extern "C" fn tick() -> f64 {
    entry::warTick(war())
}
/// The tick that began at `at` was stopped by an error: the war goes on with the next.
#[no_mangle]
pub extern "C" fn skip(at: f64) {
    entry::warSkip(war(), at)
}
/// Nobody looks: what is there to see is forgotten.
#[no_mangle]
pub extern "C" fn blind() {
    war().match_.world.fx.set_len(0.0)
}

/// The state of the war (checkwar.ts).
fn state(out: &mut String) {
    let w = war().match_.world;
    let mut c = '{';
    macro_rules! put { ($($n:ident)*) => { $(out.push(c); c = ','; out.push_str(concat!("\"", stringify!($n), "\":")); w.$n.to_json(out);)* } }
    json::kept().clear();
    put!(tick aliveUnits ships factions objectives projectiles planes bombs forts places econ rngCombat rngScatter rngAi hostile pacts result nextId visibleTo lastSeen);
    let _ = c;
    out.push('}');
}
/// A number for the state, to find the tick at which two cores part: checkwar.ts makes the same.
#[no_mangle]
pub extern "C" fn digest() -> f64 {
    let w = war().match_.world;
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
    for u in each(w.ships) {
        for v in [u.id, u.pos.x, u.pos.z, u.hp, u.ammo] {
            mix(v)
        }
    }
    for p in each(w.planes) {
        for v in [p.id, p.x, p.z, p.state.len(), p.killed] {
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
