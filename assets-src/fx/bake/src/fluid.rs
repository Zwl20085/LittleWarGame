//! A small smoke solver on a cube of n^3 cells (domain -1..1 on every axis, y up): MacCormack advection,
//! buoyancy, vorticity confinement, a controlled expansion for the blast, and a pressure solve that starts
//! on a coarse grid. Good enough to make billows; nothing here runs in the game.
use rayon::prelude::*;

pub fn hash(x: i32, y: i32, z: i32, s: i32) -> f32 {
    let mut h = (x.wrapping_mul(374761393)) ^ (y.wrapping_mul(668265263)) ^ (z.wrapping_mul(2147483647 ^ 0x5bd1e995)) ^ s.wrapping_mul(982451653);
    h = (h ^ ((h as u32) >> 13) as i32).wrapping_mul(1274126177);
    h = (h ^ ((h as u32) >> 15) as i32).wrapping_mul(1911520717);
    ((h ^ ((h as u32) >> 16) as i32) as u32) as f32 / 4294967296.0
}
/// Value noise, 0..1.
pub fn noise(x: f32, y: f32, z: f32, s: i32) -> f32 {
    let (xi, yi, zi) = (x.floor(), y.floor(), z.floor());
    let f = |t: f32| t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
    let (u, v, w) = (f(x - xi), f(y - yi), f(z - zi));
    let (i, j, k) = (xi as i32, yi as i32, zi as i32);
    let l = |a: f32, b: f32, t: f32| a + (b - a) * t;
    let c = |a, b, d| hash(i + a, j + b, k + d, s);
    l(l(l(c(0, 0, 0), c(1, 0, 0), u), l(c(0, 1, 0), c(1, 1, 0), u), v), l(l(c(0, 0, 1), c(1, 0, 1), u), l(c(0, 1, 1), c(1, 1, 1), u), v), w)
}
pub fn fbm(x: f32, y: f32, z: f32, s: i32, oct: i32) -> f32 {
    // (turned away from the grid's axes, whose directions would show)
    let (x, y, z) = (0.36 * x + 0.48 * y - 0.80 * z + 13.7, -0.80 * x + 0.60 * y + 5.3, 0.48 * x + 0.64 * y + 0.60 * z + 9.1);
    let (mut v, mut a, mut f, mut t) = (0.0, 0.5, 1.0, 0.0);
    for o in 0..oct {
        v += a * noise(x * f, y * f, z * f, s + o * 17);
        t += a;
        a *= 0.5;
        f *= 2.03;
    }
    v / t
}

pub struct Fluid {
    pub n: usize,
    pub u: Vec<f32>,
    pub v: Vec<f32>,
    pub w: Vec<f32>,
    /// Smoke density and heat.
    pub d: Vec<f32>,
    pub t: Vec<f32>,
    p: Vec<f32>,
    still: Vec<bool>,
}

/// What drives a step (rates per unit of time; lengths in domain units).
#[derive(Clone, Copy)]
pub struct Drive {
    pub dt: f32,
    pub buoy: f32,
    pub weight: f32,
    pub conf: f32,
    pub turb: f32,
    pub turb_f: f32,
    /// Expansion of what is hot.
    pub expand: f32,
    pub cool: f32,
    pub thin: f32,
    pub drag: f32,
    pub time: f32,
    /// Ground at this height (nothing flows through it); below -1: none.
    pub floor: f32,
}

fn sample(a: &[f32], n: usize, x: f32, y: f32, z: f32) -> f32 {
    let m = n as f32 - 1.001;
    if x < 0.0 || y < 0.0 || z < 0.0 || x > m || y > m || z > m { return 0.0; }
    let (i, j, k) = (x as usize, y as usize, z as usize);
    let (fx, fy, fz) = (x - i as f32, y - j as f32, z - k as f32);
    let o = (k * n + j) * n + i;
    let (dy, dz) = (n, n * n);
    let l = |p: f32, q: f32, t: f32| p + (q - p) * t;
    l(
        l(l(a[o], a[o + 1], fx), l(a[o + dy], a[o + dy + 1], fx), fy),
        l(l(a[o + dz], a[o + dz + 1], fx), l(a[o + dz + dy], a[o + dz + dy + 1], fx), fy),
        fz,
    )
}

impl Fluid {
    pub fn new(n: usize) -> Self {
        let z = || vec![0.0f32; n * n * n];
        Fluid { n, u: z(), v: z(), w: z(), d: z(), t: z(), p: z(), still: vec![false; n * n * n] }
    }
    /// Run `f(x, y, z, cell)` over the cells, with their place in the domain.
    pub fn each<F: Fn(f32, f32, f32, &mut [f32; 5]) + Sync>(&mut self, f: F) {
        let n = self.n;
        let h = 2.0 / n as f32;
        self.u.par_chunks_mut(n * n).zip(self.v.par_chunks_mut(n * n)).zip(self.w.par_chunks_mut(n * n)).zip(self.d.par_chunks_mut(n * n)).zip(self.t.par_chunks_mut(n * n)).enumerate().for_each(
            |(k, ((((u, v), w), d), t))| {
                for j in 0..n {
                    for i in 0..n {
                        let o = j * n + i;
                        let mut c = [u[o], v[o], w[o], d[o], t[o]];
                        f((i as f32 + 0.5) * h - 1.0, (j as f32 + 0.5) * h - 1.0, (k as f32 + 0.5) * h - 1.0, &mut c);
                        u[o] = c[0]; v[o] = c[1]; w[o] = c[2]; d[o] = c[3]; t[o] = c[4];
                    }
                }
            },
        );
    }
    /// The flow at a place given in cells. Each part of it is kept on the faces of the cells: u[i] lies between cells i - 1 and i.
    fn flow(&self, x: f32, y: f32, z: f32) -> [f32; 3] {
        let n = self.n;
        [sample(&self.u, n, x + 0.5, y, z), sample(&self.v, n, x, y + 0.5, z), sample(&self.w, n, x, y, z + 0.5)]
    }
    /// Carry `a` along with the flow; `off`: where in its cell it is kept.
    fn advect(&self, a: &[f32], off: [f32; 3], dt: f32) -> Vec<f32> {
        let n = self.n;
        let s = dt * n as f32 / 2.0;
        let from = |i: usize, j: usize, k: usize, s: f32| -> [f32; 3] {
            let p = [i as f32, j as f32, k as f32];
            let v = self.flow(p[0] - off[0], p[1] - off[1], p[2] - off[2]);
            [p[0] - v[0] * s, p[1] - v[1] * s, p[2] - v[2] * s]
        };
        let still = |i: usize, j: usize, k: usize| { let o = (k * n + j) * n + i; self.still[o] };
        let back = |a: &[f32], s: f32| -> Vec<f32> {
            let mut out = vec![0.0f32; n * n * n];
            out.par_chunks_mut(n * n).enumerate().for_each(|(k, r)| for j in 0..n { for i in 0..n {
                if still(i, j, k) { continue; }
                let q = from(i, j, k, s);
                r[j * n + i] = sample(a, n, q[0], q[1], q[2]);
            } });
            out
        };
        let fwd = back(a, s);
        let rev = back(&fwd, -s);
        let mut out = vec![0.0f32; n * n * n];
        out.par_chunks_mut(n * n).enumerate().for_each(|(k, r)| for j in 0..n { for i in 0..n {
            if still(i, j, k) { continue; }
            let o = (k * n + j) * n + i;
            let v = fwd[o] + 0.5 * (a[o] - rev[o]);
            // (kept within what flowed in: no ringing)
            let q = from(i, j, k, s);
            let m = n as f32 - 2.0;
            if q.iter().any(|&e| e < 0.0 || e > m) { r[j * n + i] = fwd[o]; continue; }
            let c = (q[2] as usize * n + q[1] as usize) * n + q[0] as usize;
            let (mut lo, mut hi) = (f32::MAX, f32::MIN);
            for e in [0, 1, n, n + 1, n * n, n * n + 1, n * n + n, n * n + n + 1] { lo = lo.min(a[c + e]); hi = hi.max(a[c + e]); }
            r[j * n + i] = v.clamp(lo, hi);
        } });
        out
    }
    /// Cells far from anything that moves: skipped.
    fn find_still(&mut self) {
        let (u, v, w, d) = (&self.u, &self.v, &self.w, &self.d);
        self.still.par_iter_mut().enumerate().for_each(|(o, s)| *s = d[o] < 1e-4 && u[o].abs() + v[o].abs() + w[o].abs() < 0.02);
    }
    pub fn step(&mut self, q: &Drive) {
        let n = self.n;
        let h = 2.0 / n as f32;
        self.find_still();
        let (u, v, w) = (self.advect(&self.u, [0.5, 0.0, 0.0], q.dt), self.advect(&self.v, [0.0, 0.5, 0.0], q.dt), self.advect(&self.w, [0.0, 0.0, 0.5], q.dt));
        let (d, t) = (self.advect(&self.d, [0.0; 3], q.dt), self.advect(&self.t, [0.0; 3], q.dt));
        self.u = u; self.v = v; self.w = w; self.d = d; self.t = t;
        // Vorticity confinement: the small whirls the grid smears are fed again.
        let g = |a: &[f32], o: usize, s: usize| (a[o + s] - a[o - s]) / (2.0 * h);
        let (dy, dz) = (n, n * n);
        let mut c = vec![[0.0f32; 4]; n * n * n];
        c.par_chunks_mut(dz).enumerate().skip(1).take(n - 2).for_each(|(k, r)| {
            for j in 1..n - 1 { for i in 1..n - 1 {
                let o = (k * n + j) * n + i;
                let cx = g(&self.w, o, dy) - g(&self.v, o, dz);
                let cy = g(&self.u, o, dz) - g(&self.w, o, 1);
                let cz = g(&self.v, o, 1) - g(&self.u, o, dy);
                r[j * n + i] = [cx, cy, cz, (cx * cx + cy * cy + cz * cz).sqrt()];
            } }
        });
        let c = &c;
        let at = |x: f32| (((x + 1.0) / h - 0.5).round() as i32).clamp(2, n as i32 - 3) as usize;
        let (dt, tm) = (q.dt, q.time);
        let keep = (-q.drag * dt).exp();
        let q = *q;
        self.each(|x, y, z, a| {
            let (i, j, k) = (at(x), at(y), at(z));
            let o = (k * n + j) * n + i;
            let (gx, gy, gz) = (c[o + 1][3] - c[o - 1][3], c[o + dy][3] - c[o - dy][3], c[o + dz][3] - c[o - dz][3]);
            let l = (gx * gx + gy * gy + gz * gz).sqrt() + 1e-3;
            let (nx, ny, nz) = (gx / l, gy / l, gz / l);
            let e = q.conf * h * dt * (a[3].min(1.0) * 0.9 + 0.1);
            let b = c[o];
            a[0] = a[0] * keep + e * (ny * b[2] - nz * b[1]);
            a[1] = a[1] * keep + e * (nz * b[0] - nx * b[2]) + dt * (q.buoy * a[4] - q.weight * a[3]);
            a[2] = a[2] * keep + e * (nx * b[1] - ny * b[0]);
            if q.turb > 0.0 && a[3] > 0.01 {
                let f = q.turb_f;
                let s = tm * 1.3;
                let m = q.turb * dt * a[3].min(1.0);
                a[0] += m * (fbm(x * f, y * f + s, z * f, 5, 3) - 0.5);
                a[1] += m * (fbm(x * f + 9.0, y * f + s, z * f, 6, 3) - 0.5);
                a[2] += m * (fbm(x * f, y * f + s, z * f + 7.0, 7, 3) - 0.5);
            }
            a[3] *= (-q.thin * dt).exp();
            a[4] *= (-q.cool * dt * (1.0 + 1.5 * (1.0 - a[3].min(1.0)))).exp();
            if y < q.floor && a[1] < 0.0 { a[1] = 0.0; }
        });
        self.project(q.expand, q.floor);
    }
    fn project(&mut self, expand: f32, floor: f32) {
        let n = self.n;
        let h = 2.0 / n as f32;
        let (dy, dz) = (n, n * n);
        let mut b = vec![0.0f32; n * n * n];
        b.par_chunks_mut(dz).enumerate().skip(1).take(n - 2).for_each(|(k, r)| {
            for j in 1..n - 1 { for i in 1..n - 1 {
                let o = (k * n + j) * n + i;
                r[j * n + i] = (self.u[o + 1] - self.u[o] + self.v[o + dy] - self.v[o] + self.w[o + dz] - self.w[o]) / h - expand * self.t[o].min(1.0);
            } }
        });
        // From coarse to fine: the wide part of the pressure is found where it is cheap.
        let mut levels = vec![(n, b)];
        while levels.last().unwrap().0 > 24 {
            let (m, a) = levels.last().unwrap();
            let (m, c) = (*m, *m / 2);
            let mut r = vec![0.0f32; c * c * c];
            r.par_chunks_mut(c * c).enumerate().for_each(|(k, r)| for j in 0..c { for i in 0..c {
                let mut s = 0.0;
                for e in 0..8 { s += a[((2 * k + (e >> 2)) * m + 2 * j + ((e >> 1) & 1)) * m + 2 * i + (e & 1)]; }
                r[j * c + i] = s / 8.0;
            } });
            levels.push((c, r));
        }
        let mut p: Vec<f32> = vec![];
        let mut pm = 0;
        for (m, b) in levels.iter().rev() {
            let m = *m;
            let hh = (2.0 / m as f32) * (2.0 / m as f32);
            let mut q = vec![0.0f32; m * m * m];
            if pm > 0 {
                q.par_chunks_mut(m * m).enumerate().for_each(|(k, r)| for j in 0..m { for i in 0..m {
                    let f = |x: usize| ((x as f32 + 0.5) * 0.5 - 0.5).clamp(0.0, pm as f32 - 1.01);
                    r[j * m + i] = sample(&p, pm, f(i), f(j), f(k));
                } });
            }
            let its = if m == n { 24 } else { 60 };
            let mut r = q.clone();
            for _ in 0..its {
                r.par_chunks_mut(m * m).enumerate().skip(1).take(m - 2).for_each(|(k, r)| for j in 1..m - 1 {
                    let o = (k * m + j) * m;
                    let ground = floor > -1.0 && ((j as f32 + 0.5) * 2.0 / m as f32 - 1.0) < floor;
                    for i in 1..m - 1 {
                        let c = o + i;
                        let below = if ground { q[c] } else { q[c - m] };
                        r[j * m + i] = q[c] + 0.94 * ((q[c - 1] + q[c + 1] + below + q[c + m] + q[c - m * m] + q[c + m * m] - hh * b[c]) / 6.0 - q[c]);
                    }
                });
                std::mem::swap(&mut q, &mut r);
            }
            p = q;
            pm = m;
        }
        self.p = p;
        let p = &self.p;
        self.u.par_chunks_mut(dz).zip(self.v.par_chunks_mut(dz)).zip(self.w.par_chunks_mut(dz)).enumerate().skip(1).take(n - 2).for_each(|(k, ((u, v), w))| {
            for j in 1..n - 1 { for i in 1..n - 1 {
                let o = (k * n + j) * n + i;
                let e = j * n + i;
                u[e] -= (p[o] - p[o - 1]) / h;
                v[e] -= (p[o] - p[o - dy]) / h;
                w[e] -= (p[o] - p[o - dz]) / h;
            } }
        });
    }
}
pub fn trilinear(a: &[f32], n: usize, x: f32, y: f32, z: f32) -> f32 {
    let f = |v: f32| (v + 1.0) * n as f32 / 2.0 - 0.5;
    sample(a, n, f(x), f(y), f(z))
}
