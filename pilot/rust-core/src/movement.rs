//! movement.ts updateMovement, with column.ts, deckLane.ts keepFooting and the separation, for every unit whose step
//! asks nothing of the parts that are not ported (planning a route, the crossing arbiter's doors, mounting, detours).
//! Such a unit is left untouched and marked `deferred`.
use crate::grid::{FORD, TOWN, WATER};
use crate::path::Nav;
use crate::{clamp, core, m_atan2, m_cos, m_hypot, m_sin};
use std::f64::consts::PI;

const TAU: f64 = 2.0 * PI;
const DEG: f64 = PI / 180.0;

// Flags of `Unit.flags`.
const VEH: i32 = 1;
const INERT: i32 = 2; // fixed, aboard a train or riding a tank: no step
const RIDES: i32 = 4; // inert for keepFooting too
const MOUNTED: i32 = 8;
const MOTOR: i32 = 16;
const TOWED: i32 = 32;
const ROUTING: i32 = 64;
const FIRE_HALT: i32 = 128;
const ARMED: i32 = 256;
const PARTIAL: i32 = 512;
const HAS_DEST: i32 = 1024;
const INFANTRY: i32 = 2048;
const TARGET: i32 = 4096;
const FIXED: i32 = 8192;
const MOVING: i32 = 16384;
const LEG_CLEAR: i32 = 32768;
const HELD: i32 = 65536; // waits at a crossing's door
const PASSED: i32 = 131072; // let through at the deck its route crosses
const ASK_ONLY: i32 = 262144; // needs a part that is not ported: always deferred
const PINNED: i32 = 1 << 19;
const SUPPRESSED: i32 = 1 << 20;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Unit {
    pub x: f64, pub z: f64, prev_x: f64, prev_z: f64,
    heading: f64, turret: f64, speed: f64, max_slope: f64,
    hull_turn: f64, turret_turn: f64, pivot: f64, hp: f64, max_hp: f64, ammo: f64,
    terrain_mul: f64, column_mul: f64, speed_now: f64, face: f64, // face: NaN = none
    dest_x: f64, dest_z: f64, repath_at: f64, detour_at: f64, mount_until: f64, last_damaged: f64,
    progress_d: f64, progress_at: f64, moved_x: f64, moved_z: f64, moved_at: f64, boxed_until: f64,
    unused: f64, setup_timer: f64, setup_s: f64, pack_s: f64, slide_side: f64,
    zoc_until: f64, mine_mul: f64, supply_mul: f64, queued_since: f64, ride_share: f64, // queued_since: NaN = not held
    id: i32, pub owner: i32, flags: i32, terrain_mul_at: i32,
    path_at: i32, path_len: i32, path_idx: i32, leg_check: i32,
    progress_idx: i32, group: i32, nav: i32, mover: i32,
    formation: i32, setup: i32, route_deck: i32, route_side: i32,
    detours: i32, deferred: i32,
}
// setup: 0 packed, 1 setting, 2 set, 3 packing

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Deck { x: f64, z: f64, angle: f64, length: f64, cos: f64, sin: f64, span: f64, kind: f64 } // kind: 0 bridge, 1 pontoon, 2 ford, 3 gone

/// Numbers of the tick and the rules, written by the host (f64 in this order).
#[repr(C)]
#[derive(Clone, Copy)]
pub struct Params {
    time: f64, dt: f64, tick: f64, alive: f64, tempo: f64, scale: f64, motor_speed: f64, motor_share: f64,
    army_scale: f64, low_hp_mul: f64, empty_mul: f64, zoc_mul: f64,
    ground_mul: [f64; 7 * 4], // [mover class][ground]
    gap: [f64; 5],            // columnGapM by formation kind
}

pub struct Mover {
    units: &'static mut [Unit], path: &'static mut [[f64; 2]], decks: &'static [Deck], bridges: usize, p: &'static Params,
    bridge_cells: Vec<Vec<u16>>, bn: usize, ford_cells: Vec<Vec<u16>>, fn_: usize,
    max_gap: f64, tan_cone: f64,
}
static NO_PARAMS: Params = Params { time: 0., dt: 0., tick: 0., alive: 0., tempo: 0., scale: 1., motor_speed: 0., motor_share: 0., army_scale: 0., low_hp_mul: 0., empty_mul: 0., zoc_mul: 0., ground_mul: [0.; 28], gap: [0.; 5] };
impl Default for Mover {
    fn default() -> Self {
        Mover { units: &mut [], path: &mut [], decks: &[], bridges: 0, p: &NO_PARAMS, bridge_cells: Vec::new(), bn: 0, ford_cells: Vec::new(), fn_: 0, max_gap: 0.0, tan_cone: (0.5f64).tan() }
    }
}

const BRIDGE_CELL: f64 = 256.0;
const FORD_CELL: f64 = 128.0;
const APPROACH_M: f64 = 120.0;

#[no_mangle]
pub unsafe extern "C" fn mover_setup(units: *mut Unit, cap: usize, path: *mut [f64; 2], path_cap: usize, p: *const Params) {
    let m = &mut core().mv;
    m.units = std::slice::from_raw_parts_mut(units, cap);
    m.path = std::slice::from_raw_parts_mut(path, path_cap);
    m.p = &*p;
}
#[no_mangle]
pub extern "C" fn unit_bytes() -> usize { std::mem::size_of::<Unit>() }

/// The crossings: `bridges` bridges, then the fords.
#[no_mangle]
pub unsafe extern "C" fn mover_decks(decks: *const Deck, n: usize, bridges: usize) {
    let c = core();
    let m = &mut c.mv;
    m.decks = std::slice::from_raw_parts(decks, n);
    m.bridges = bridges;
    let cells = |size: f64, from: usize, to: usize, reach: f64| {
        let n = (c.ter.width.max(c.ter.depth) / size) as usize + 1;
        let mut out = vec![Vec::new(); n * n];
        for k in from..to {
            let b = &m.decks[k];
            if b.kind == 3.0 { continue; }
            let r = reach + b.length / 2.0;
            let lo = |v: f64| ((v - r) / size).floor().max(0.0) as usize;
            let hi = |v: f64| (((v + r) / size).floor() as isize).min(n as isize - 1);
            for i in lo(b.x) as isize..=hi(b.x) { for j in lo(b.z) as isize..=hi(b.z) { out[i as usize * n + j as usize].push(k as u16); } }
        }
        (out, n)
    };
    (m.bridge_cells, m.bn) = cells(BRIDGE_CELL, 0, bridges, 120.0);
    (m.ford_cells, m.fn_) = cells(FORD_CELL, bridges, n, APPROACH_M + 1.0);
}

#[no_mangle]
pub extern "C" fn rebuild(n: usize) {
    let c = core();
    c.hash.rebuild(&c.mv.units[..n]);
}

/// The movement phase of one tick: every unit with hp in order. Returns how many were deferred.
#[no_mangle]
pub extern "C" fn move_all(n: usize) -> usize {
    let mut deferred = 0;
    for i in 0..n {
        let m = &mut core().mv;
        if m.units[i].hp <= 0.0 { continue; }
        if m.units[i].deferred != 0 { deferred += 1; continue; }
        let was = m.units[i];
        if m.update(i).is_none() {
            m.units[i] = was;
            m.units[i].deferred = 1;
            deferred += 1;
        }
    }
    deferred
}

#[inline(always)]
fn angle_diff(a: f64, b: f64) -> f64 {
    let mut d = b - a;
    while d > PI { d -= TAU; }
    while d < -PI { d += TAU; }
    d
}
#[inline(always)]
fn turn_toward(cur: f64, target: f64, max: f64) -> f64 {
    let d = angle_diff(cur, target);
    if d.abs() <= max { target } else { cur + d.signum() * max }
}
#[inline(always)]
fn dist(ax: f64, az: f64, bx: f64, bz: f64) -> f64 { let (dx, dz) = (ax - bx, az - bz); (dx * dx + dz * dz).sqrt() }

impl Deck {
    #[inline(always)] fn along(&self, x: f64, z: f64) -> f64 { (x - self.x) * self.cos + (z - self.z) * self.sin }
    #[inline(always)] fn across(&self, x: f64, z: f64) -> f64 { -(x - self.x) * self.sin + (z - self.z) * self.cos }
    #[inline(always)] fn over_river(&self, x: f64, z: f64) -> bool { self.along(x, z).abs() <= self.span && self.across(x, z).abs() <= 12.0 }
}

struct Ctx { gap: f64, gap_share: f64, stop_share: f64, full_share: f64, lane_share: f64, lanes: bool, approach: bool, on_deck: bool, merge_off: bool, open: bool, fx: f64, fz: f64 }

fn slope_mul(veh: bool, deg: f64, max: f64) -> f64 {
    if !(deg > 0.0) { return 1.0; }
    let base = (1.0 - 0.02 * deg).max(0.45);
    if !veh || max < 12.0 { return base; }
    let knee = max * 0.55;
    if deg <= knee || max <= knee { return base; }
    let p = ((deg - knee) / (max - knee)).min(1.0);
    base + (base.min(0.2) - base) * p * p
}

impl Mover {
    #[inline(always)]
    fn bridges_near(&self, x: f64, z: f64) -> &'static [u16] {
        let (i, j) = ((x / BRIDGE_CELL).floor(), (z / BRIDGE_CELL).floor());
        if i < 0.0 || j < 0.0 || i >= self.bn as f64 || j >= self.bn as f64 { return &[]; }
        // (the lists only change between ticks)
        unsafe { std::mem::transmute::<&[u16], &'static [u16]>(&self.bridge_cells[i as usize * self.bn + j as usize]) }
    }
    #[inline(always)]
    fn fords_near(&self, x: f64, z: f64) -> &'static [u16] {
        let (i, j) = ((x / FORD_CELL).floor(), (z / FORD_CELL).floor());
        if i < 0.0 || j < 0.0 || i >= self.fn_ as f64 || j >= self.fn_ as f64 { return &[]; }
        unsafe { std::mem::transmute::<&[u16], &'static [u16]>(&self.ford_cells[i as usize * self.fn_ + j as usize]) }
    }
    fn nav(&self, i: usize) -> &'static Nav { &core().navs[self.units[i].nav as usize] }
    #[inline(always)]
    fn on_route(u: &Unit) -> bool { u.path_len > 0 && u.path_idx < u.path_len }
    #[inline(always)]
    fn stands(&self, nav: &Nav, x: f64, z: f64) -> bool { nav.walkable(x, z) && core().ter.building(x, z) == 0 }

    /// movement.updateMovement; None = this step needs a part that is not ported.
    fn update(&mut self, i: usize) -> Option<()> {
        let p = self.p;
        let u = &mut self.units[i];
        if u.flags & ASK_ONLY != 0 { return None; }
        u.prev_x = u.x;
        u.prev_z = u.z;
        let top = (if u.flags & MOUNTED != 0 { p.motor_speed * u.ride_share } else { u.speed }) * p.tempo;
        let n = ((top * p.dt) / 0.6).ceil().max(1.0) as i32;
        for k in 1..=n {
            let (x, z) = (self.units[i].x, self.units[i].z);
            self.step(i, p.dt / n as f64, k == n)?;
            if self.units[i].flags & (FIXED | RIDES) == 0 { self.keep_footing(i, x, z); }
        }
        Some(())
    }

    fn step(&mut self, i: usize, dt: f64, end: bool) -> Option<()> {
        let p = self.p;
        let ter = &core().ter;
        let stagger = p.tick as i32 + self.units[i].id;
        let dense = p.alive > 1000.0;
        {
            let u = &mut self.units[i];
            u.flags &= !MOVING;
            u.speed_now = 0.0;
            if u.flags & (INERT | FIXED | RIDES) != 0 { return Some(()); }
            if u.flags & HELD != 0 { return None; }
            if stagger % 5 == 0 { self.arbiter_idle(i)?; }
        }
        let u = &mut self.units[i];
        if u.path_len == 0 && u.flags & PARTIAL != 0 && u.flags & HAS_DEST != 0 { return None; }
        let wants = Self::on_route(u);
        let veh = u.flags & VEH != 0;
        if veh && u.supply_mul == 0.0 { return None; }
        if Self::setup_busy(u, wants, dt, p.time) || self.mount_busy(i, stagger)? {
            self.units[i].moved_at = p.time;
            return Some(());
        }
        let u = &mut self.units[i];
        if !wants || u.flags & FIRE_HALT != 0 {
            u.moved_at = p.time;
            if wants || u.flags & HAS_DEST == 0 { u.progress_at = p.time; }
            if veh && !u.face.is_nan() {
                u.heading = turn_toward(u.heading, u.face, u.pivot * dt);
                if angle_diff(u.heading, u.face).abs() < 1e-6 { u.face = f64::NAN; }
            }
            if end && stagger % (if dense { 14 } else { 6 }) == 0 { self.separate(i, 1.8); }
            return Some(());
        }
        u.face = f64::NAN;
        if end && stagger % 10 == 0 { self.lane_idle(i)?; }
        let nav = self.nav(i);
        let u = &mut self.units[i];
        let at = (u.path_at + u.path_idx) as usize;
        let [wx, wz] = self.path[at];
        let d = dist(u.x, u.z, wx, wz);
        let last = u.path_idx == u.path_len - 1;
        let mut near = d < if last { 2.5 } else { 5.0 };
        if near && !last && d >= 0.6 {
            if u.leg_check != u.path_idx {
                u.leg_check = u.path_idx;
                let [bx, bz] = self.path[at + 1];
                let n = (m_hypot(bx - u.x, bz - u.z) / 0.2).ceil();
                let mut clear = true;
                let mut k = 1.0;
                while k <= n {
                    let t = k / n;
                    let (x, z) = (u.x + (bx - u.x) * t, u.z + (bz - u.z) * t);
                    if ter.building(x, z) > 0 || !nav.walkable(x, z) { clear = false; break; }
                    k += 1.0;
                }
                u.flags = if clear { u.flags | LEG_CLEAR } else { u.flags & !LEG_CLEAR };
            }
            near = u.flags & LEG_CLEAR != 0;
        }
        if near {
            u.path_idx += 1;
            u.boxed_until = 0.0;
            u.detours = 0;
            if u.path_idx >= u.path_len { u.path_len = 0; u.path_idx = 0; }
            return Some(());
        }
        // The stuck watchdog; what it does about it is not ported.
        if (u.x - u.moved_x).abs() > 4.0 || (u.z - u.moved_z).abs() > 4.0 {
            u.moved_x = u.x;
            u.moved_z = u.z;
            u.moved_at = p.time;
            u.progress_at = p.time;
        } else if p.time - u.moved_at > 65.0 { return None; }
        if u.path_idx != u.progress_idx || d < u.progress_d - 2.0 {
            u.progress_idx = u.path_idx;
            u.progress_d = d;
            u.progress_at = p.time;
        } else if p.time - u.progress_at > 45.0 { return None; }
        else if p.time - u.progress_at > 20.0 && u.flags & HAS_DEST != 0 && p.time >= u.repath_at { return None; }
        let mut esc = if !nav.walkable(u.x, u.z) && ter.building(u.x, u.z) == 0 { nav.nearest_passable(u.x, u.z, 24.0) } else { None };
        if esc.is_none() && p.time < u.boxed_until { esc = Some((wx, wz)); }
        let (tx, tz) = esc.unwrap_or((wx, wz));
        let want = m_atan2(tz - u.z, tx - u.x);
        let turn = (if veh { u.hull_turn } else { 360.0 }) * DEG * dt * p.scale;
        u.heading = turn_toward(u.heading, want, turn);
        let mis = angle_diff(u.heading, want).abs();
        const FREE: f64 = 45.0 * DEG;
        let foot_turn = if mis > FREE { clamp(1.0 - (mis - FREE) / (PI - FREE), 0.15, 1.0) } else { 1.0 };
        let col = self.column_mul(i, stagger)?;
        let u = &mut self.units[i];
        if col < 1.0 {
            u.moved_at = p.time;
            u.progress_at = p.time;
            if u.queued_since.is_nan() { u.queued_since = p.time; }
            else if (p.time - u.queued_since) * p.scale >= 15.0 { return None; }
        } else { u.queued_since = f64::NAN; }
        let mut s = self.speed_of(i) * (if veh { clamp(1.0 - mis / (70.0 * DEG), 0.0, 1.0) } else { foot_turn }) * col;
        let u = &mut self.units[i];
        let side = if mis < PI / 2.0 { m_sin(mis) } else { 1.0 };
        if side > 0.05 { s = s.min((turn / dt) * d / (2.0 * side)); }
        let step = (s * dt).min(d);
        let nx = u.x + m_cos(u.heading) * step;
        let nz = u.z + m_sin(u.heading) * step;
        let mut moved = false;
        let ahead = ter.building(nx, nz);
        if (ahead == 0 && nav.walkable(nx, nz)) || esc.is_some() || Self::escape(u, nav, nx, nz) {
            u.x = clamp(nx, 1.0, ter.width - 1.0);
            u.z = clamp(nz, 1.0, ter.depth - 1.0);
            moved = true;
        } else if ahead > 0 && ter.building(wx, wz) > 0 && d < 12.0 {
            u.path_idx = (u.path_idx + 1).min(u.path_len);
            if u.path_idx >= u.path_len { u.path_len = 0; }
        } else if p.time >= u.detour_at { return None; }
        else {
            for a in [0.0, 0.52, 1.05, 1.57] {
                let h = want + a * u.slide_side;
                let sx = u.x + m_cos(h) * step;
                let sz = u.z + m_sin(h) * step;
                if nav.walkable(sx, sz) && ter.building(sx, sz) == 0 {
                    u.x = clamp(sx, 1.0, ter.width - 1.0);
                    u.z = clamp(sz, 1.0, ter.depth - 1.0);
                    moved = true;
                    break;
                }
            }
            if !moved { u.slide_side = -u.slide_side; u.repath_at = 0.0; }
        }
        if moved && step > 0.001 { u.flags |= MOVING; }
        u.speed_now = step / dt;
        if !veh && u.flags & INFANTRY != 0 { u.turret = u.heading; }
        if veh && u.flags & TARGET == 0 { u.turret = turn_toward(u.turret, u.heading, u.turret_turn * DEG * dt); }
        if end && stagger % (if dense { 6 } else { 3 }) == 0 { self.separate(i, if dense { 3.5 } else { 3.0 }); }
        Some(())
    }

    /// crossingArbiter.arbiterTick for a unit not held: Some = it has nothing to ask.
    fn arbiter_idle(&self, i: usize) -> Option<()> {
        let u = &self.units[i];
        if u.route_deck < 0 || !Self::on_route(u) || u.flags & HAS_DEST == 0 { return Some(()); }
        let b = &self.decks[u.route_deck as usize];
        let side = if b.along(u.x, u.z) >= 0.0 { 1.0 } else { -1.0 };
        if side != u.route_side as f64 { return None; }
        let (ex, ez) = (b.x + b.cos * side * (b.length / 2.0), b.z + b.sin * side * (b.length / 2.0));
        if dist(u.x, u.z, ex, ez) > 320.0 || u.flags & PASSED != 0 { Some(()) } else { None }
    }

    /// deckLane.laneTick: Some = no crossing within reach.
    fn lane_idle(&self, i: usize) -> Option<()> {
        let u = &self.units[i];
        for &k in self.bridges_near(u.x, u.z).iter().chain(self.fords_near(u.x, u.z)) {
            let b = &self.decks[k as usize];
            if dist(u.x, u.z, b.x, b.z) <= b.length / 2.0 + APPROACH_M { return None; }
        }
        Some(())
    }

    fn setup_busy(u: &mut Unit, wants: bool, dt: f64, now: f64) -> bool {
        if u.setup_s <= 0.0 { return false; }
        if u.setup == 1 || u.setup == 3 {
            u.setup_timer -= dt;
            if u.setup_timer <= 0.0 { u.setup = if u.setup == 1 { 2 } else { 0 }; }
            return true;
        }
        if wants && u.setup == 2 { u.setup = 3; u.setup_timer = u.pack_s; return true; }
        if !wants && u.setup == 0 && u.flags & (ROUTING | MOUNTED) == 0 && now >= u.mount_until { u.setup = 1; u.setup_timer = u.setup_s; return true; }
        false
    }

    /// movement.handleMount between two looks; a look itself is not ported.
    fn mount_busy(&self, i: usize, stagger: i32) -> Option<bool> {
        let u = &self.units[i];
        if u.flags & (TOWED | MOTOR) == 0 { return Some(false); }
        if self.p.time < u.mount_until { return Some(true); }
        if stagger % 10 != 0 && !(u.flags & MOUNTED != 0 && self.p.time - u.last_damaged < 1.0) { Some(false) } else { None }
    }

    fn speed_of(&mut self, i: usize) -> f64 {
        let p = self.p;
        let ter = &core().ter;
        let u = &mut self.units[i];
        let zoc = if u.zoc_until > p.time { p.zoc_mul } else { 1.0 };
        let mut status = if u.flags & PINNED != 0 { 0.25 } else if u.flags & SUPPRESSED != 0 { 0.7 } else { 1.0 };
        if u.flags & MOUNTED != 0 {
            if u.flags & ROUTING != 0 { status = 1.0; }
            let g = ter.ground(u.x, u.z) as usize;
            return p.motor_speed * u.ride_share * p.ground_mul[7 + g] * p.tempo * status * u.mine_mul * zoc * u.supply_mul;
        }
        let veh = u.flags & VEH != 0;
        if p.tick as i32 - u.terrain_mul_at >= 5 {
            let g = ter.ground(u.x, u.z) as usize;
            let grade = ter.grade(u.x, u.z, u.heading);
            u.terrain_mul = p.ground_mul[u.mover as usize * 7 + g] * slope_mul(veh, grade, u.max_slope);
            u.terrain_mul_at = p.tick as i32;
        }
        let mut s = u.speed * u.terrain_mul * p.tempo;
        if u.flags & ROUTING != 0 { status = status.max(0.9); }
        s *= status;
        if veh && u.hp < u.max_hp * 0.25 { s *= p.low_hp_mul; }
        if veh && u.flags & ARMED != 0 && u.ammo <= 0.0 { s *= p.empty_mul; }
        s *= u.mine_mul;
        s * zoc * u.supply_mul
    }

    fn escape(u: &Unit, nav: &Nav, nx: f64, nz: f64) -> bool {
        if core().ter.building(u.x, u.z) > 0 { return true; }
        if nav.walkable(u.x, u.z) { return false; }
        match nav.nearest_passable(u.x, u.z, 24.0) {
            None => true,
            Some((ex, ez)) => (nx - u.x) * (ex - u.x) + (nz - u.z) * (ez - u.z) > 0.0,
        }
    }

    /// column.crossingOf: the state and the deck (usize::MAX: a ford or none).
    fn crossing(&self, u: &Unit) -> (i32, usize) {
        if core().ter.ground(u.x, u.z) == FORD { return (2, usize::MAX); }
        let near = self.bridges_near(u.x, u.z);
        if near.is_empty() { return (0, usize::MAX); }
        let (hx, hz) = (m_cos(u.heading), m_sin(u.heading));
        let mut res = (0, usize::MAX);
        for &k in near {
            let b = &self.decks[k as usize];
            let (dx, dz) = (u.x - b.x, u.z - b.z);
            let d2 = dx * dx + dz * dz;
            let half = b.length / 2.0;
            let past = dx * hx + dz * hz > half;
            if !past && d2 <= (40.0 + half) * (40.0 + half) { return (2, k as usize); }
            let r = (if past { 80.0 } else { 120.0 }) + half;
            if d2 <= r * r { res = (1, k as usize); }
        }
        res
    }

    fn context(&self, u: &Unit) -> Ctx {
        let veh = u.flags & (VEH | MOUNTED) != 0;
        let (crossing, deck) = self.crossing(u);
        let queue = !veh && (deck == usize::MAX || m_cos(u.heading - self.decks[deck].angle).abs() >= m_cos(0.8));
        let lanes = !veh && (crossing == 2 || (queue && crossing == 1));
        let close = if veh { crossing > 0 } else { lanes };
        Ctx {
            gap: self.p.gap[u.formation as usize],
            gap_share: if close { if veh { 0.55 } else if queue { 0.6 } else { 0.8 } } else { 1.0 },
            stop_share: if close { 0.9 } else if crossing > 0 { 0.9 } else { 0.55 },
            full_share: if crossing > 0 { 1.0 } else { 1.15 },
            lane_share: if crossing == 2 { 1.0 } else { 0.3 },
            lanes, approach: lanes && crossing == 1, on_deck: lanes && crossing == 2,
            merge_off: !veh && crossing == 0, open: !veh && crossing == 0,
            fx: m_cos(u.heading), fz: m_sin(u.heading),
        }
    }

    fn pair(&self, u: &Unit, c: &Ctx, o: &Unit) -> f64 {
        let (dx, dz) = (o.x - u.x, o.z - u.z);
        let along = dx * c.fx + dz * c.fz;
        if along <= 0.0 { return 1.0; }
        let gap = c.gap.max(self.p.gap[o.formation as usize]) * c.gap_share;
        let full = gap * c.full_share;
        if along >= full { return 1.0; }
        let lateral = (dx * c.fz - dz * c.fx).abs();
        if c.lanes && lateral > 3.5 {
            if lateral > 10.0 || angle_diff(o.heading, u.heading).abs() > 0.8 { return 1.0; }
            let stop = if c.approach { (36.0f64).max(10.5 * 10.5 - lateral * lateral).sqrt() } else { 6.0 };
            let full = stop + if c.approach { 1.25 } else { 2.0 };
            return if along >= full { 1.0 } else { clamp((along - stop) / (full - stop), 0.0, 1.0) };
        }
        if lateral > gap * c.lane_share { return 1.0; }
        if lateral > along * self.tan_cone && (c.merge_off || (o.id > u.id && (u.x - o.x) * m_cos(o.heading) + (u.z - o.z) * m_sin(o.heading) > 0.0)) { return 1.0; }
        let turned = angle_diff(o.heading, u.heading).abs();
        if turned > 0.8 {
            if !c.on_deck || turned > 1.9 || along >= 8.0 || (o.flags & MOVING != 0 && o.column_mul >= 0.5) { return 1.0; }
            return clamp((along - 5.5) / (8.0 - 5.5), 0.0, 1.0);
        }
        let stop = gap * c.stop_share;
        clamp((along - stop) / (full - stop), 0.0, 1.0)
    }

    fn column_mul(&mut self, i: usize, stagger: i32) -> Option<f64> {
        let every = crate::round(4.0 / self.p.scale).max(1.0) as i32;
        let u = self.units[i];
        if stagger % every != 0 { return Some(u.column_mul); }
        let veh = u.flags & (VEH | MOUNTED) != 0;
        let mut ctx: Option<Ctx> = None;
        let mut mul = 1.0;
        let units = &*self.units;
        core().hash.each(u.x, u.z, self.max_gap * 1.15, 1 << u.owner, |k| {
            let o = &units[k];
            if k == i || o.hp <= 0.0 || o.flags & (FIXED | FIRE_HALT) != 0 || (o.flags & (VEH | MOUNTED) != 0) != veh || !Self::on_route(o) { return true; }
            let c = ctx.get_or_insert_with(|| self.context(&u));
            if c.open && o.group != u.group { return true; }
            if o.flags & MOVING == 0 && self.p.time - o.moved_at > 5.0 { return true; }
            let m = self.pair(&u, c, o);
            if m >= mul { return true; }
            if u.id < o.id && self.pair(o, &self.context(o), &u) < 1.0 { return true; }
            mul = m;
            true
        });
        // crossingArbiter.mouthStop: only within 16 m of a deck's water is there anything to ask.
        if mul > 0.0 {
            for &k in self.bridges_near(u.x, u.z).iter().chain(self.fords_near(u.x, u.z)) {
                let b = &self.decks[k as usize];
                if dist(u.x, u.z, b.x, b.z) > b.length / 2.0 + APPROACH_M { continue; }
                let short = b.along(u.x, u.z).abs() - b.span;
                if short > 0.0 && short <= 16.0 { return None; }
            }
        }
        self.units[i].column_mul = mul;
        Some(mul)
    }

    fn separate(&mut self, i: usize, strength: f64) {
        let ter = &core().ter;
        let u = self.units[i];
        let veh = u.flags & VEH != 0;
        let big = self.p.army_scale > 20.0;
        let u_rad = if veh { 4.0 } else if big { 4.2 } else { 6.0 };
        let o_foot = if big { 3.2 } else { 4.0 };
        let moving = u.flags & MOVING != 0;
        let cs = if !veh && ter.ground(u.x, u.z) != TOWN { self.crossing(&u).0 } else { -1 };
        let march = cs >= 0 && cs != 2 && (moving || (cs == 1 && Self::on_route(&u)));
        let foot = if march { (16.0f64).max(u_rad + o_foot) } else { u_rad + o_foot };
        let r = (u_rad + 3.0).max(foot);
        let (fx, fz) = (m_cos(u.heading), m_sin(u.heading));
        let (mut px, mut pz) = (0.0, 0.0);
        let mut checked = 0;
        let units = &*self.units;
        let gap = self.p.gap[u.formation as usize];
        core().hash.each(u.x, u.z, r, u32::MAX, |k| {
            let o = &units[k];
            if k == i || o.hp <= 0.0 { return true; }
            let (dx, dz) = (u.x - o.x, u.z - o.z);
            let o_veh = o.flags & VEH != 0;
            let min = if o_veh { u_rad + 3.0 } else if veh { u_rad + o_foot } else { foot };
            let d2 = dx * dx + dz * dz;
            if d2 >= min * min { return true; }
            if moving && o_veh == veh {
                let along = -dx * fx + -dz * fz;
                let lateral = (-dx * fz - -dz * fx).abs();
                if !(along <= 0.0 || lateral > along * self.tan_cone || lateral > gap * 0.3) && Self::on_route(o) && angle_diff(o.heading, u.heading).abs() <= 0.8 { return true; }
            }
            let mut d = d2.sqrt();
            if d == 0.0 { d = 0.01; }
            let overlap = (min - d) / min;
            if overlap < 0.12 { return true; }
            let push = overlap * 0.25 * strength;
            px += (dx / d) * push;
            pz += (dz / d) * push;
            checked += 1;
            checked < 12
        });
        if px == 0.0 && pz == 0.0 { return; }
        if moving {
            let back = px * fx + pz * fz;
            if back < 0.0 {
                px -= back * fx;
                pz -= back * fz;
                let side = -back * 0.5;
                px += -fz * side;
                pz += fx * side;
            }
        }
        let (x, z) = (u.x + clamp(px, -0.4, 0.4), u.z + clamp(pz, -0.4, 0.4));
        if self.stands(self.nav(i), x, z) {
            self.units[i].x = clamp(x, 1.0, ter.width - 1.0);
            self.units[i].z = clamp(z, 1.0, ter.depth - 1.0);
        }
    }

    /// deckLane.keepFooting.
    fn keep_footing(&mut self, i: usize, x0: f64, z0: f64) {
        let u = self.units[i];
        let nav = self.nav(i);
        for &k in self.bridges_near(u.x, u.z) {
            let b = &self.decks[k as usize];
            if !b.over_river(u.x, u.z) { continue; }
            let across = b.across(u.x, u.z);
            let lim = if u.flags & VEH == 0 { 3.4 } else if b.kind == 1.0 { 1.7 } else { 2.2 };
            if across.abs() <= lim { break; }
            let by = clamp(across - across.signum() * lim, -0.45, 0.45);
            let (x, z) = (u.x + b.sin * by, u.z - b.cos * by);
            if self.stands(nav, x, z) { self.units[i].x = x; self.units[i].z = z; }
            return;
        }
        let ter = &core().ter;
        if (u.x == x0 && u.z == z0) || ter.ground(u.x, u.z) != WATER || ter.ground(x0, z0) == WATER { return; }
        let (dx, dz) = ((u.x - x0).abs(), (u.z - z0).abs());
        let dry = |x: f64, z: f64| ter.ground(x, z) != WATER && self.stands(nav, x, z);
        let mut to = None;
        if dx.min(dz) >= 0.15 * dx.max(dz) {
            let parts = if dx >= dz { [(u.x, z0), (x0, u.z)] } else { [(x0, u.z), (u.x, z0)] };
            to = parts.into_iter().find(|p| dry(p.0, p.1));
        }
        if to.is_none() {
            let centre = |v: f64| ((v / 8.0).floor() + 0.5) * 8.0;
            let step = m_hypot(dx, dz);
            let off = if dx >= dz { centre(z0) - z0 } else { centre(x0) - x0 };
            if off.abs() < 1.0 { return; }
            let by = clamp(off, -step, step);
            let q = if dx >= dz { (x0, z0 + by) } else { (x0 + by, z0) };
            if dry(q.0, q.1) { to = Some(q); }
        }
        if let Some((x, z)) = to { self.units[i].x = x; self.units[i].z = z; }
    }
}

#[no_mangle]
pub extern "C" fn mover_gap(g: f64) { core().mv.max_gap = g; }
