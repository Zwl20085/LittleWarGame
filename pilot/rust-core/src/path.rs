//! nav.ts pathByField / findPath with flowfield.ts and the shared field cache.
use crate::grid::WATER;
use crate::{clamp, core, m_hypot, round};
use std::collections::HashMap;

pub const CELL: f64 = 8.0;
const INF: i32 = i32::MAX;
const NONE: u32 = u32::MAX;
/// navPool.ts FIELD_BUDGET_BYTES.
const BUDGET: usize = 192 * 1024 * 1024;
type P = (f64, f64);

pub struct Nav {
    nx: usize, nz: usize,
    walk: &'static [u8], cost: &'static [f32], built: &'static [u8],
    h_mul: f64, biased: bool,
    cost_was: Vec<f32>, region: Vec<u32>, region_size: Vec<u32>,
    edges: Option<Edges>,
    fields: HashMap<usize, Field>,
}
struct Edges { w: Vec<[i16; 8]>, off: [isize; 8], ring: usize }
/// Resumable Dijkstra from the goal (flowfield.ts). Only the 32-cell strips the search touched are stored, also while it
/// expands: no switching between a dense and a compact form. Strip 0 of the arena is all INF and stands for every untouched one.
struct Field { strips: Vec<u32>, used_strips: usize, heads: Vec<u32>, entries: Vec<(u32, u32)>, free: u32, frontier: i32, pending: usize, used: u64 }

/// The strips of all fields.
struct Arena { cells: Vec<[i32; STRIP]>, free: Vec<u32> }
impl Default for Arena {
    fn default() -> Self {
        // (reserved whole: untouched pages cost nothing, and it never moves)
        let mut cells = Vec::with_capacity(BUDGET / (STRIP * 4) + (8 << 20) / STRIP);
        cells.push([INF; STRIP]);
        Arena { cells, free: Vec::new() }
    }
}
impl Arena {
    #[inline(always)]
    fn take(&mut self) -> u32 {
        if let Some(s) = self.free.pop() { self.cells[s as usize] = [INF; STRIP]; return s; }
        self.cells.push([INF; STRIP]);
        self.cells.len() as u32 - 1
    }
    fn give(&mut self, f: &Field) { self.free.extend(f.strips.iter().filter(|&&s| s != 0)); }
}

#[derive(Default)]
pub struct Scratch {
    arena: Arena,
    g: Vec<f32>, from: Vec<u32>, stamp: Vec<u32>, closed: Vec<u32>, gen: u32, heap: Vec<(f64, u32)>,
    clock: u64, bytes: usize, spare: Vec<Field>, pub popped: usize, pub built: usize, pub evicted: usize,
}

const DIRS: [(isize, isize); 8] = [(-1, -1), (0, -1), (1, -1), (-1, 0), (1, 0), (-1, 1), (0, 1), (1, 1)];

fn build_edges(cost: &[f32], nx: usize, nz: usize) -> Edges {
    let straight = CELL * 10.0 * 0.5;
    let diag = straight * 1.4142;
    let mut w = vec![[0i16; 8]; nx * nz];
    let mut max = 0;
    for j in 0..nz {
        for i in 0..nx {
            let k = j * nx + i;
            let cc = cost[k] as f64;
            for (d, &(di, dj)) in DIRS.iter().enumerate() {
                let (ni, nj) = (i as isize + di, j as isize + dj);
                if ni < 0 || nj < 0 || ni >= nx as isize || nj >= nz as isize { continue; }
                let (ni, nj) = (ni as usize, nj as usize);
                let c = cost[nj * nx + ni] as f64;
                let dg = di != 0 && dj != 0;
                if c > 0.0 && !(dg && (cost[j * nx + ni] <= 0.0 || cost[nj * nx + i] <= 0.0)) {
                    let v = round((if dg { diag } else { straight }) * (c + cc)) as i32;
                    w[k][d] = v as i16;
                    max = max.max(v);
                }
            }
        }
    }
    let ring = ((1.4142f64 * CELL * 10.0 * 6.0).ceil() as i32 + 3).max(max + 1) as usize;
    Edges { w, off: DIRS.map(|(i, j)| j * nx as isize + i), ring }
}

/// Cells of a strip (a power of two).
const STRIP: usize = 32;
impl Field {
    #[inline(always)]
    fn at(&self, a: &Arena, k: usize) -> i32 { a.cells[self.strips[k / STRIP] as usize][k % STRIP] }
    fn bytes(&self) -> usize { self.strips.len() * 4 + self.used_strips * STRIP * 4 }
    fn reset(&mut self, a: &mut Arena, n: usize, ring: usize, goal: usize) {
        self.strips.clear();
        self.strips.resize(n.div_ceil(STRIP), 0);
        let first = a.take();
        self.strips[goal / STRIP] = first;
        a.cells[first as usize][goal % STRIP] = 0;
        self.used_strips = 1;
        self.heads.clear();
        self.heads.resize(ring, NONE);
        self.entries.clear();
        self.entries.push((goal as u32, NONE));
        self.free = NONE;
        self.heads[0] = 0;
        self.frontier = 0;
        self.pending = 1;
    }
    fn settle(&mut self, a: &mut Arena, e: &Edges, k: usize) -> usize {
        if self.at(a, k) < self.frontier || self.pending == 0 { return 0; }
        let Field { strips, used_strips, heads, entries, .. } = self;
        let target = k / STRIP;
        let ring = e.ring;
        // Safety, for the unchecked reads below: an edge only leads to a cell of the grid (build_edges), every strip number comes
        // from the arena, `at` and `slot` stay below the ring (no edge is as long), and entry numbers below `entries.len()`.
        let (mut free, mut pending, mut d, mut popped) = (self.free, self.pending, self.frontier, 0);
        let mut at = d as usize % ring;
        while pending > 0 && d <= a.cells[strips[target] as usize][k % STRIP] {
            let mut x = std::mem::replace(&mut heads[at], NONE);
            while x != NONE {
                let entry = unsafe { entries.get_unchecked_mut(x as usize) };
                let (cur, next) = *entry;
                entry.1 = free;
                free = x;
                x = next;
                pending -= 1;
                let cur = cur as usize;
                if unsafe { a.cells.get_unchecked(*strips.get_unchecked(cur / STRIP) as usize)[cur % STRIP] } != d { continue; }
                popped += 1;
                for (i, &wt) in unsafe { e.w.get_unchecked(cur) }.iter().enumerate() {
                    if wt == 0 { continue; }
                    let nb = cur.wrapping_add_signed(e.off[i]);
                    let nd = d + wt as i32;
                    let mut strip = unsafe { *strips.get_unchecked(nb / STRIP) } as usize;
                    if nd < unsafe { a.cells.get_unchecked(strip)[nb % STRIP] } {
                        if strip == 0 {
                            strip = a.take() as usize;
                            strips[nb / STRIP] = strip as u32;
                            *used_strips += 1;
                        }
                        a.cells[strip][nb % STRIP] = nd;
                        let mut slot = at + wt as usize;
                        if slot >= ring { slot -= ring; }
                        let entry = (nb as u32, heads[slot]);
                        if free != NONE {
                            heads[slot] = free;
                            let f = &mut entries[free as usize];
                            free = f.1;
                            *f = entry;
                        } else {
                            heads[slot] = entries.len() as u32;
                            entries.push(entry);
                        }
                        pending += 1;
                    }
                }
            }
            d += 1;
            at += 1;
            if at == ring { at = 0; }
        }
        self.free = free;
        self.pending = pending;
        self.frontier = if pending == 0 { INF } else { d };
        popped
    }
}

/// What a route search answers.
struct Found { pts: Vec<P>, partial: bool, best_effort: bool, tail: bool }

impl Nav {
    #[inline(always)]
    fn idx(&self, x: f64, z: f64) -> usize {
        let i = clamp(round(x / CELL), 0.0, (self.nx - 1) as f64) as usize;
        let j = clamp(round(z / CELL), 0.0, (self.nz - 1) as f64) as usize;
        j * self.nx + i
    }
    #[inline(always)]
    pub fn walkable(&self, x: f64, z: f64) -> bool { self.walk[self.idx(x, z)] == 1 }
    fn point(&self, k: usize) -> P { ((k % self.nx) as f64 * CELL, (k / self.nx) as f64 * CELL) }

    pub fn nearest_passable(&self, x: f64, z: f64, max: f64) -> Option<P> {
        if self.cost[self.idx(x, z)] > 0.0 && core().ter.building(x, z) == 0 { return Some((x, z)); }
        let (ci, cj) = (round(x / CELL) as i32, round(z / CELL) as i32);
        let r = (max / CELL).ceil() as i32;
        let (mut best, mut best_d) = (None, i32::MAX);
        for dj in -r..=r {
            for di in -r..=r {
                let (i, j) = (ci + di, cj + dj);
                if i < 0 || j < 0 || i >= self.nx as i32 || j >= self.nz as i32 || self.cost[j as usize * self.nx + i as usize] <= 0.0 { continue; }
                let d = di * di + dj * dj;
                if d < best_d { best_d = d; best = Some((i as f64 * CELL, j as f64 * CELL)); }
            }
        }
        best.filter(|_| (best_d as f64).sqrt() * CELL <= max)
    }

    fn label(&mut self) {
        let n = self.nx * self.nz;
        self.region = vec![0; n];
        self.region_size = vec![0];
        let mut q = Vec::new();
        for s in 0..n {
            if self.region[s] != 0 || self.cost[s] <= 0.0 { continue; }
            let l = self.region_size.len() as u32;
            let mut size = 0;
            self.region[s] = l;
            q.push(s);
            while let Some(k) = q.pop() {
                size += 1;
                let i = k % self.nx;
                let mut go = |m: usize| if self.region[m] == 0 && self.cost[m] > 0.0 { self.region[m] = l; q.push(m); };
                if i > 0 { go(k - 1); }
                if i + 1 < self.nx { go(k + 1); }
                if k >= self.nx { go(k - self.nx); }
                if k + self.nx < n { go(k + self.nx); }
            }
            self.region_size.push(size);
        }
    }

    fn clear_of_buildings(&self, a: P, b: P, len: f64) -> bool {
        let n = (len / 1.5).ceil();
        let mut k = 1.0;
        while k < n {
            let t = k / n;
            let (x, z) = (a.0 + (b.0 - a.0) * t, a.1 + (b.1 - a.1) * t);
            if self.built[self.idx(x, z)] != 0 && core().ter.building(x, z) > 0 { return false; }
            k += 1.0;
        }
        true
    }
    fn line_clear(&self, a: P, b: P) -> bool {
        let len = m_hypot(b.0 - a.0, b.1 - a.1);
        let n = (len / (CELL * 0.5)).ceil();
        let (ia, ib) = (self.idx(a.0, a.1), self.idx(b.0, b.1));
        let (ca, cb) = (self.cost[ia] as f64, self.cost[ib] as f64);
        let limit = (if self.biased { ca.min(cb) } else { ca.max(cb) }) * 1.15;
        let built = self.built;
        let mut touches = built[ia] | built[ib];
        let last = self.cost.len() - 1;
        let nx = self.nx;
        let mut k = 1.0;
        while k < n {
            let t = k / n;
            let q = self.idx(a.0 + (b.0 - a.0) * t, a.1 + (b.1 - a.1) * t);
            let c = self.cost[q] as f64;
            if c <= 0.0 || c > limit { return false; }
            touches |= built[q] | built[q.saturating_sub(1)] | built[(q + 1).min(last)] | built[if q >= nx { q - nx } else { 0 }] | built[if q + nx <= last { q + nx } else { last }];
            k += 1.0;
        }
        touches == 0 || self.clear_of_buildings(a, b, len)
    }
    fn pull(&self, mut anchor: P, pts: &[P], look: usize) -> Vec<P> {
        let mut out = Vec::with_capacity(16);
        let mut i = 0;
        while i < pts.len() {
            let hi = (pts.len() - 1).min(i + look);
            let mut far = i;
            if hi > i {
                if self.line_clear(anchor, pts[hi]) { far = hi; }
                else {
                    let (mut lo, mut up) = (i, hi);
                    while up - lo > 1 {
                        let m = (lo + up) >> 1;
                        if self.line_clear(anchor, pts[m]) { lo = m; } else { up = m; }
                    }
                    far = lo;
                }
            }
            out.push(pts[far]);
            anchor = pts[far];
            i = far + 1;
        }
        out
    }

    fn field_goal(&self, goal: P) -> Option<P> {
        let ter = &core().ter;
        let wet = |x: f64, z: f64| ter.ground(x, z) == WATER;
        let own = self.nearest_passable(goal.0, goal.1, 48.0);
        let ground = own.map_or(0, |o| self.region[self.idx(o.0, o.1)]);
        let keep = own.is_some() && ground != 0 && self.region_size[ground as usize] >= 400;
        let cell_of = |n: P| self.nearest_passable(n.0, n.1, 96.0).filter(|c| !keep || self.region[self.idx(c.0, c.1)] == ground);
        let dry = |a: P| {
            let n = (m_hypot(goal.0 - a.0, goal.1 - a.1) / 6.0).ceil().max(1.0);
            let mut k = 0.0;
            while k <= n {
                if wet(a.0 + ((goal.0 - a.0) * k) / n, a.1 + ((goal.1 - a.1) * k) / n) { return false; }
                k += 1.0;
            }
            true
        };
        let c = (round(goal.0 / 128.0) * 128.0, round(goal.1 / 128.0) * 128.0);
        let first = cell_of(c);
        if wet(goal.0, goal.1) || first.is_some_and(dry) { return first.or(own); }
        let d = |n: &P| m_hypot(n.0 - goal.0, n.1 - goal.1);
        let mut nodes: Vec<P> = Vec::with_capacity(8);
        for i in -1..=1 { for j in -1..=1 { if i != 0 || j != 0 { nodes.push((c.0 + i as f64 * 128.0, c.1 + j as f64 * 128.0)); } } }
        nodes.retain(|n| d(n) <= 160.0);
        nodes.sort_by(|a, b| d(a).total_cmp(&d(b)));
        nodes.into_iter().filter_map(cell_of).find(|&a| dry(a)).or(own)
    }

    fn by_field(&mut self, sc: &mut Scratch, start: P, dest: P, horizon: usize) -> Option<Found> {
        let g = self.field_goal(dest)?;
        let gi = self.idx(g.0, g.1);
        let s = self.nearest_passable_xz(start);
        let n = self.nx * self.nz;
        if self.edges.is_none() { self.edges = Some(build_edges(self.cost, self.nx, self.nz)); }
        let edges = self.edges.as_ref().unwrap();
        sc.clock += 1;
        if !self.fields.contains_key(&gi) {
            let mut f = sc.spare.pop().unwrap_or_else(|| Field { strips: Vec::new(), used_strips: 0, heads: Vec::new(), entries: Vec::new(), free: NONE, frontier: 0, pending: 0, used: 0 });
            f.reset(&mut sc.arena, n, edges.ring, gi);
            sc.built += 1;
            sc.bytes += f.bytes();
            self.fields.insert(gi, f);
        }
        let field = self.fields.get_mut(&gi).unwrap();
        field.used = sc.clock;
        let mut cur = s;
        let before = field.bytes();
        sc.popped += field.settle(&mut sc.arena, edges, cur);
        sc.bytes += field.bytes() - before;
        let field = &*field;
        if field.at(&sc.arena, cur) >= field.frontier || field.at(&sc.arena, cur) == INF {
            return self.find(sc, start, dest, 4000, false).or_else(|| self.find(sc, start, dest, 4000, true));
        }
        let (nx, nz) = (self.nx, self.nz);
        let limit = horizon.min(4096);
        let mut cells = Vec::with_capacity(limit.min(256));
        cells.push(cur);
        while cells.len() < limit && field.at(&sc.arena, cur) > 0 {
            let (ci, cj) = (cur % nx, cur / nx);
            let (mut best, mut bv) = (cur, field.at(&sc.arena, cur));
            for j in cj.saturating_sub(1)..=(cj + 1).min(nz - 1) {
                for i in ci.saturating_sub(1)..=(ci + 1).min(nx - 1) {
                    let v = field.at(&sc.arena, j * nx + i);
                    if v < bv { bv = v; best = j * nx + i; }
                }
            }
            if best == cur { break; }
            cur = best;
            cells.push(cur);
        }
        let partial = field.at(&sc.arena, cur) > 0;
        let mut pts: Vec<P> = cells.iter().map(|&k| self.point(k)).collect();
        let tail = pts[pts.len() - 1];
        let mut short = !partial && self.cost[self.idx(dest.0, dest.1)] <= 0.0;
        let (tx, tz) = (tail.0 - dest.0, tail.1 - dest.1);
        if !partial && !short && tx * tx + tz * tz > 1.0 {
            if self.line_clear(tail, dest) { pts.push(dest); }
            else {
                match self.find(sc, tail, dest, 3000, false) {
                    Some(l) => { short = l.partial; pts.extend(l.pts); }
                    None => short = true,
                }
            }
        }
        let out = self.pull(start, if pts.len() > 1 { &pts[1..] } else { &pts }, 24);
        Some(Found { pts: out, partial: partial || short, best_effort: short, tail: short })
    }
    fn nearest_passable_xz(&self, p: P) -> usize { let q = self.nearest_passable(p.0, p.1, 24.0).unwrap_or(p); self.idx(q.0, q.1) }

    /// nav.findPath: A* on the coarse grid.
    fn find(&self, sc: &mut Scratch, start: P, goal: P, max: usize, relax: bool) -> Option<Found> {
        let si = self.nearest_passable_xz(start);
        let g0 = self.nearest_passable(goal.0, goal.1, 40.0)?;
        let gi = self.idx(g0.0, g0.1);
        if si == gi { return Some(Found { pts: vec![g0], partial: false, best_effort: false, tail: false }); }
        let n = self.cost.len();
        if sc.g.len() < n { sc.g = vec![0.0; n]; sc.from = vec![0; n]; sc.stamp = vec![0; n]; sc.closed = vec![0; n]; sc.gen = 0; }
        sc.gen += 1;
        let gen = sc.gen;
        let nx = self.nx;
        let (gx, gz) = ((gi % nx) as i32, (gi / nx) as i32);
        sc.heap.clear();
        sc.g[si] = 0.0;
        sc.stamp[si] = gen;
        sc.from[si] = NONE;
        heap_push(&mut sc.heap, si as u32, 0.0);
        let (mut found, mut expanded, mut closest, mut closest_d) = (false, 0, si, i32::MAX);
        while let Some(cur) = heap_pop(&mut sc.heap) {
            let cur = cur as usize;
            if cur == gi { found = true; break; }
            if sc.closed[cur] == gen { continue; }
            sc.closed[cur] = gen;
            let (ci, cj) = ((cur % nx) as i32, (cur / nx) as i32);
            let dd = (ci - gx) * (ci - gx) + (cj - gz) * (cj - gz);
            if dd < closest_d { closest_d = dd; closest = cur; }
            expanded += 1;
            if expanded > max { break; }
            let cc = self.cost[cur] as f64;
            for dj in -1..=1 {
                for di in -1..=1 {
                    if di == 0 && dj == 0 { continue; }
                    let (ni, nj) = (ci + di, cj + dj);
                    if ni < 0 || nj < 0 || ni >= nx as i32 || nj >= self.nz as i32 { continue; }
                    let k = nj as usize * nx + ni as usize;
                    let c = self.cost[k] as f64;
                    if c <= 0.0 { continue; }
                    let dg = di != 0 && dj != 0;
                    if !relax && dg && (self.cost[cj as usize * nx + ni as usize] <= 0.0 || self.cost[nj as usize * nx + ci as usize] <= 0.0) { continue; }
                    let ng = sc.g[cur] as f64 + (if dg { 1.4142 } else { 1.0 }) * CELL * (c + cc) * 0.5;
                    if sc.stamp[k] == gen && ng >= sc.g[k] as f64 { continue; }
                    sc.stamp[k] = gen;
                    sc.g[k] = ng as f32;
                    sc.from[k] = cur as u32;
                    let (hx, hz) = ((ni - gx).abs() as f64, (nj - gz).abs() as f64);
                    let h = (hx.max(hz) + 0.4142 * hx.min(hz)) * CELL * self.h_mul;
                    heap_push(&mut sc.heap, k as u32, ng + h);
                }
            }
        }
        if !found && closest == si { return None; }
        let mut raw = Vec::new();
        let mut c = if found { gi } else { closest };
        while c != si { raw.push(self.point(c)); c = sc.from[c] as usize; }
        raw.reverse();
        if found { *raw.last_mut().unwrap() = g0; }
        Some(Found { pts: self.pull(start, &raw, 48), partial: !found, best_effort: !found, tail: false })
    }
}

// The binary heap of navPool.ts, entry for entry: equal keys must leave it in the same order.
fn heap_push(h: &mut Vec<(f64, u32)>, id: u32, key: f64) {
    let mut i = h.len();
    h.push((key, id));
    while i > 0 {
        let p = (i - 1) >> 1;
        if h[p].0 <= key { break; }
        h[i] = h[p];
        i = p;
    }
    h[i] = (key, id);
}
fn heap_pop(h: &mut Vec<(f64, u32)>) -> Option<u32> {
    let last = h.pop()?;
    let n = h.len();
    if n == 0 { return Some(last.1); }
    let top = h[0].1;
    let mut i = 0;
    loop {
        let l = 2 * i + 1;
        if l >= n { break; }
        let r = l + 1;
        let c = if r < n && h[r].0 < h[l].0 { r } else { l };
        if h[c].0 >= last.0 { break; }
        h[i] = h[c];
        i = c;
    }
    h[i] = last;
    Some(top)
}

/// Evicts the least recently used fields of all grids until the budget holds.
fn trim(c: &mut crate::Core) {
    while c.scratch.bytes > BUDGET {
        let mut old: Option<(u64, usize, usize)> = None;
        for (g, nav) in c.navs.iter().enumerate() {
            for (&k, f) in &nav.fields { if f.used != c.scratch.clock && old.is_none_or(|o| f.used < o.0) { old = Some((f.used, g, k)); } }
        }
        let Some((_, g, k)) = old else { return };
        let f = c.navs[g].fields.remove(&k).unwrap();
        c.scratch.bytes -= f.bytes();
        c.scratch.arena.give(&f);
        c.scratch.evicted += 1;
        if c.scratch.spare.len() < 4 { c.scratch.spare.push(f); }
    }
}

#[no_mangle]
pub unsafe extern "C" fn nav_add(nx: usize, nz: usize, walk: *const u8, cost: *const f32, built: *const u8, h_mul: f64, biased: u32) -> usize {
    let n = nx * nz;
    let mut v = Nav {
        nx, nz, walk: std::slice::from_raw_parts(walk, n), cost: std::slice::from_raw_parts(cost, n), built: std::slice::from_raw_parts(built, n),
        h_mul, biased: biased != 0, cost_was: Vec::new(), region: Vec::new(), region_size: Vec::new(), edges: None, fields: HashMap::new(),
    };
    v.cost_was = v.cost.to_vec();
    v.label();
    core().navs.push(v);
    core().navs.len() - 1
}
/// The host changed the costs of grid `k`: fields that settled a cell next to a changed one are dropped (nav.ts rewinds them).
#[no_mangle]
pub extern "C" fn nav_changed(k: usize) {
    let c = core();
    let v = &mut c.navs[k];
    let nx = v.nx;
    let (mut i0, mut i1, mut j0, mut j1) = (nx, 0, v.nz, 0);
    for q in 0..v.cost.len() {
        if v.cost[q] == v.cost_was[q] { continue; }
        (i0, i1, j0, j1) = (i0.min(q % nx), i1.max(q % nx), j0.min(q / nx), j1.max(q / nx));
    }
    if i0 > i1 { return; }
    v.cost_was.copy_from_slice(v.cost);
    let (i0, i1, j0, j1) = (i0.saturating_sub(1), (i1 + 1).min(nx - 1), j0.saturating_sub(1), (j1 + 1).min(v.nz - 1));
    let ring = v.edges.as_ref().map(|e| e.ring);
    if ring.is_some() { v.edges = Some(build_edges(v.cost, nx, v.nz)); }
    let same = v.edges.as_ref().map(|e| e.ring) == ring;
    let sc = &mut c.scratch;
    v.fields.retain(|_, f| {
        let keep = same && (j0..=j1).all(|j| (i0..=i1).all(|i| f.at(&sc.arena, j * nx + i) >= f.frontier || f.at(&sc.arena, j * nx + i) == INF));
        if !keep { sc.bytes -= f.bytes(); sc.arena.give(f); }
        keep
    });
    v.label();
}

/// Route on grid `k`: pathByField (`field` = 1, `max` = the horizon) or findPath. Writes the points to `out`;
/// returns -1 (none) or their number * 8 + partial + 2 best effort + 4 tail.
#[no_mangle]
pub unsafe extern "C" fn route(k: usize, field: u32, relax: u32, max: usize, sx: f64, sz: f64, dx: f64, dz: f64, out: *mut P) -> i32 {
    let c = core();
    let r = if field != 0 {
        let r = c.navs[k].by_field(&mut c.scratch, (sx, sz), (dx, dz), max);
        trim(c);
        r
    } else { c.navs[k].find(&mut c.scratch, (sx, sz), (dx, dz), max, relax != 0) };
    match r {
        None => -1,
        Some(f) => {
            std::ptr::copy_nonoverlapping(f.pts.as_ptr(), out, f.pts.len());
            f.pts.len() as i32 * 8 + f.partial as i32 + 2 * f.best_effort as i32 + 4 * f.tail as i32
        }
    }
}
#[no_mangle]
pub extern "C" fn stat(i: u32) -> usize { let s = &core().scratch; [s.popped, s.built, s.evicted, s.bytes][i as usize] }
