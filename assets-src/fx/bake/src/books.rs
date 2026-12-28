//! The flipbooks: what is set off, how it is driven, and which moments are drawn. Frame f of a book shows the time
//! T (f / last)^2, and the game plays it back with the square root of the age (FLIPBOOK_GLSL): most pictures go to the first moments.
use crate::fluid::{fbm, hash, Drive, Fluid};
use crate::render::{bounds, fire, six_way, Shot};
use crate::CELL;

pub const FRAMES: usize = 32;
pub const FIRE_FRAMES: usize = 16;
type Out<'a> = &'a mut dyn FnMut(usize, &[[f32; 4]], &[[f32; 4]]);
type FireOut<'a> = &'a mut dyn FnMut(usize, &[[f32; 4]]);
/// In the order of the atlas (SMOKE_VARIANT, FIRE_VARIANT in proceduralAtlas.ts).
pub const SMOKE: [(&str, fn(usize, Out)); 4] = [("billow", billow), ("burst", burst), ("wisp", wisp), ("jet", jet)];
pub const FIRE: [(&str, fn(usize, FireOut)); 4] = [("ball", ball), ("ball2", ball2), ("flame", flame), ("flash", flash)];

const CALM: Drive = Drive { dt: 0.02, buoy: 0.0, weight: 0.0, conf: 0.0, turb: 0.0, turb_f: 4.0, expand: 0.0, cool: 0.0, thin: 0.0, drag: 0.0, time: 0.0, floor: -2.0 };

/// Run `s` to the time of each frame and hand it over.
fn play(s: &mut Fluid, frames: usize, total: f32, first: f32, drive: &dyn Fn(f32) -> Drive, act: &mut dyn FnMut(&mut Fluid, f32, f32), shot: &mut dyn FnMut(usize, &Fluid)) {
    let mut t = 0.0;
    for f in 0..frames {
        let k = f as f32 / (frames - 1) as f32;
        let to = first + (total - first) * k * k;
        while t < to - 1e-5 {
            let mut q = drive(t);
            q.dt = q.dt.min(to - t);
            q.time = t;
            act(s, t, q.dt);
            s.step(&q);
            t += q.dt;
        }
        shot(f, s);
    }
}

/// A picture that follows the cloud as it grows (the game's own size curve makes it grow): smooth, and never cut.
struct Follow { shot: Shot, set: bool }
impl Follow {
    fn new(sigma: f32, light: f32) -> Self { Follow { shot: Shot { cx: 0.0, cy: 0.0, half: 0.1, sigma, light }, set: false } }
    fn at(&mut self, s: &Fluid) -> Shot {
        let b = bounds(s, self.shot.sigma);
        let (cx, cy) = ((b[0] + b[1]) / 2.0, (b[2] + b[3]) / 2.0);
        let half = ((b[1] - b[0]).max(b[3] - b[2]) / 2.0 * 1.06).max(0.05);
        let k = if self.set { 0.5 } else { 1.0 };
        self.set = true;
        self.shot.cx += (cx - self.shot.cx) * k;
        self.shot.cy += (cy - self.shot.cy) * k;
        self.shot.half = half.max(self.shot.half);
        self.shot
    }
}

/// A ball of hot, thick smoke with lumps thrown out of it in every direction. `heads`: round heads with creases between
/// them, the more the greater it is (0: long tongues).
fn charge(s: &mut Fluid, r: f32, y0: f32, speed: f32, lumps: f32, heads: f32, seed: i32) {
    s.each(|x, y, z, c| {
        let y = y - y0;
        let l = (x * x + y * y + z * z).sqrt().max(1e-4);
        let (dx, dy, dz) = (x / l, y / l, z / l);
        let b = fbm(x * 18.0, y * 18.0, z * 18.0, seed + 3, 3);
        let (a, edge) = if heads > 0.0 {
            // (turned, so that no axis of the grid shows)
            let (ex, ey, ez) = (0.36 * dx + 0.48 * dy - 0.8 * dz, -0.8 * dx + 0.6 * dy, 0.48 * dx + 0.64 * dy + 0.6 * dz);
            let head = |f: f32, k: i32| ((2.0 * fbm(ex * f + 5.0, ey * f, ez * f, k, 1) - 1.0).abs() * 1.7).min(1.0);
            let a = 0.62 * head(heads, seed) + 0.38 * head(heads * 2.3, seed + 1);
            (a, r * (0.62 + 0.55 * a + 0.2 * (b - 0.5)))
        } else {
            let a = fbm(dx * 2.2 + 5.0, dy * 2.2, dz * 2.2, seed, 3);
            (a, r * (0.5 + 0.8 * a + 0.35 * (b - 0.5)))
        };
        let k = ((edge - l) / (r * 0.18)).clamp(0.0, 1.0);
        c[3] = k * (0.75 + 0.5 * b);
        c[4] = k * (0.7 + 0.6 * fbm(x * 14.0, y * 14.0, z * 14.0, seed + 9, 2));
        let v = speed * (1.0 + lumps * (a - 0.5) * 2.0) * (l / edge).min(1.0) * ((1.6 * edge - l) / (0.6 * edge)).clamp(0.0, 1.0);
        c[0] = dx * v;
        c[1] = dy * v;
        c[2] = dz * v;
    });
}

fn burst(n: usize, out: Out) {
    let mut s = Fluid::new(n);
    charge(&mut s, 0.3, -0.12, 1.9, 1.1, 3.6, 11);
    let mut f = Follow::new(34.0, 26.0);
    // (by the first picture the lumps have rolled up)
    play(&mut s, FRAMES, 1.7, 0.3, &|t| Drive { dt: 0.012 + 0.012 * t.min(1.0), buoy: 1.6, conf: 5.5, turb: 12.0, turb_f: 6.0, expand: 5.0 * (-t * 9.0).exp(), cool: 1.8, thin: 0.06, drag: 1.4, ..CALM }, &mut |_, _, _| (), &mut |i, s| {
        let (a, b) = six_way(s, &f.at(s));
        println!("burst {i}");
        out(i, &a, &b);
    });
}

fn billow(n: usize, out: Out) {
    let mut s = Fluid::new(n);
    charge(&mut s, 0.27, -0.04, 1.4, 1.0, 2.7, 37);
    let mut f = Follow::new(17.0, 14.0);
    play(&mut s, FRAMES, 2.6, 0.5, &|t| Drive { dt: 0.02, buoy: 0.9, conf: 4.0, turb: 9.0, turb_f: 4.0, expand: 4.0 * (-t * 7.0).exp(), cool: 2.0, thin: 0.28, drag: 1.0, ..CALM }, &mut |_, _, _| (), &mut |i, s| {
        let (a, b) = six_way(s, &f.at(s));
        println!("billow {i}");
        out(i, &a, &b);
    });
}

/// Thin smoke that is pulled apart into threads.
fn wisp(n: usize, out: Out) {
    let mut s = Fluid::new(n);
    charge(&mut s, 0.36, 0.0, 0.5, 1.5, 0.0, 71);
    s.each(|x, y, z, c| {
        let k = ((fbm(x * 5.0, y * 5.0, z * 5.0, 5, 4) - 0.44) * 6.0).clamp(0.0, 1.0);
        c[3] *= k;
    });
    let mut f = Follow::new(11.0, 6.0);
    play(&mut s, FRAMES, 2.2, 0.35, &|_| Drive { dt: 0.02, conf: 3.5, turb: 16.0, turb_f: 2.6, thin: 0.3, drag: 1.2, cool: 3.0, buoy: 0.2, ..CALM }, &mut |_, _, _| (), &mut |i, s| {
        let (a, b) = six_way(s, &f.at(s));
        println!("wisp {i}");
        out(i, &a, &b);
    });
}

/// Earth (or water) thrown up out of the ground: clods on their ways, each with its trail of dust, over a dense root.
/// Drawn upright, its foot at the middle of the lower edge.
fn jet(n: usize, out: Out) {
    let mut s = Fluid::new(n);
    let floor = -0.94;
    let r = |i: i32, k: i32| hash(i, k, 3, 91);
    let clods: Vec<[f32; 5]> = (0..340).map(|i| {
        let a = r(i, 0) * std::f32::consts::TAU;
        let lean = 0.04 + 0.62 * r(i, 1).powf(1.5);
        let v = (1.5 + 3.6 * r(i, 2).powf(0.8)) * (1.0 - 0.55 * lean);
        [a, lean, v, 0.006 + 0.020 * r(i, 3).powi(3), r(i, 4)]
    }).collect();
    s.each(|x, y, z, c| {
        let l = ((x * x + z * z).sqrt() / 0.16).powi(2) + ((y - floor) / 0.14).powi(2);
        if l < 1.0 {
            c[3] = (1.0 - l) * 1.6; c[4] = 1.0 - l;
            c[1] = 2.2 * (1.0 - l); c[0] = x * 7.0; c[2] = z * 7.0;
        }
    });
    let place = |c: &[f32; 5], t: f32| -> ([f32; 3], [f32; 3]) {
        let drag = 1.5 + 1.2 * c[4];
        let e = (1.0 - (-drag * t).exp()) / drag;
        let g = 1.9;
        let (sx, sy) = (c[1].sin(), c[1].cos());
        let vy = c[2] * sy;
        let q = [c[0].cos() * c[2] * sx * e, floor + 0.02 + (vy + g / drag) * e - g / drag * t, c[0].sin() * c[2] * sx * e];
        let d = (-drag * t).exp();
        (q, [c[0].cos() * c[2] * sx * d, (vy + g / drag) * d - g / drag, c[0].sin() * c[2] * sx * d])
    };
    let shot = Shot { cx: 0.0, cy: 0.0, half: 1.0, sigma: 38.0, light: 30.0 };
    play(&mut s, FRAMES, 2.4, 0.05, &|t| Drive { dt: 0.012 + 0.008 * t.min(1.0), buoy: 0.5, weight: 0.12, conf: 4.5, turb: 6.0, turb_f: 5.0, expand: 5.0 * (-t * 14.0).exp(), cool: 4.0, thin: 0.35 + 0.35 * t, drag: 1.2, floor, ..CALM }, &mut |s, t, dt| {
        let give = (1.0 - t / 1.1).max(0.0);
        if give <= 0.0 { return; }
        let h = 2.0 / n as f32;
        for c in &clods {
            // (several places along this step's way: a line, no beads)
            for k in 0..5 {
                let (q, v) = place(c, t + dt * k as f32 / 5.0);
                if q[1] < floor { continue; }
                let rad = (c[3] * (1.0 + 1.6 * t)).max(1.2 * h);
                let m = (rad / h).ceil() as i32 + 1;
                let at = |x: f32| ((x + 1.0) / h - 0.5).round() as i32;
                let (i, j, l) = (at(q[0]), at(q[1]), at(q[2]));
                for dz in -m..=m { for dy in -m..=m { for dx in -m..=m {
                    let (a, b, e) = (i + dx, j + dy, l + dz);
                    if a < 1 || b < 1 || e < 1 || a >= n as i32 - 1 || b >= n as i32 - 1 || e >= n as i32 - 1 { continue; }
                    let f = 1.0 - ((dx * dx + dy * dy + dz * dz) as f32).sqrt() * h / rad;
                    if f <= 0.0 { continue; }
                    let o = (e as usize * n + b as usize) * n + a as usize;
                    s.d[o] = (s.d[o] + f * give * dt * 26.0).min(2.0);
                    let w = f * 0.25;
                    s.u[o] += (v[0] * 0.8 - s.u[o]) * w;
                    s.v[o] += (v[1] * 0.8 - s.v[o]) * w;
                    s.w[o] += (v[2] * 0.8 - s.w[o]) * w;
                } } }
            }
        }
    }, &mut |i, s| {
        let (a, b) = six_way(s, &shot);
        println!("jet {i}");
        out(i, &a, &b);
    });
}

fn fireball(n: usize, seed: i32, soot: f32, out: FireOut) {
    let mut s = Fluid::new(n);
    charge(&mut s, 0.3, -0.12, 2.4, 1.4, 0.0, seed);
    let mut f = Follow::new(20.0, 0.0);
    play(&mut s, FIRE_FRAMES, 0.75, 0.03, &|t| Drive { dt: 0.012, buoy: 1.8, conf: 6.0, turb: 12.0, turb_f: 5.0, expand: 5.5 * (-t * 8.0).exp(), cool: soot, thin: 0.5, drag: 1.4, ..CALM }, &mut |_, _, _| (), &mut |i, s| {
        println!("fireball {i}");
        out(i, &fire(s, &f.at(s)));
    });
}
fn ball(n: usize, out: FireOut) { fireball(n, 23, 2.2, out); }
fn ball2(n: usize, out: FireOut) { fireball(n, 57, 3.4, out); }

/// A flame that burns on: simulated until it is steady, its last frames blended into its first ones.
fn flame(n: usize, out: FireOut) {
    let mut s = Fluid::new(n);
    let step = 0.02;
    let feed = |s: &mut Fluid, t: f32| s.each(|x, y, z, c| {
        let l = ((x * x + z * z).sqrt() / 0.19).powi(2) + ((y + 0.86) / 0.07).powi(2);
        if l < 1.0 {
            let k = (1.0 - l) * (0.5 + fbm(x * 9.0, y * 9.0 - t * 5.0, z * 9.0, 3, 2));
            c[3] = c[3].max(k); c[4] = c[4].max(k * 1.2);
        }
    });
    let q = |t: f32| Drive { dt: step, time: t, buoy: 7.5, conf: 5.0, turb: 14.0, turb_f: 4.0, expand: 1.0, cool: 0.75, thin: 0.9, drag: 0.8, ..CALM };
    let shot = Shot { cx: 0.0, cy: 0.0, half: 1.0, sigma: 14.0, light: 0.0 };
    let mut t = 0.0;
    while t < 1.6 { feed(&mut s, t); s.step(&q(t)); t += step; }
    let extra = 5;
    let mut pics: Vec<Vec<[f32; 4]>> = vec![];
    for i in 0..FIRE_FRAMES + extra {
        for _ in 0..2 { feed(&mut s, t); s.step(&q(t)); t += step; }
        println!("flame {i}");
        pics.push(fire(&s, &shot));
    }
    for i in 0..FIRE_FRAMES {
        let mut p = pics[i].clone();
        if i < extra {
            let k = (i as f32 + 0.5) / extra as f32;
            for (a, b) in p.iter_mut().zip(&pics[FIRE_FRAMES + i]) { for c in 0..4 { a[c] = a[c] * k + b[c] * (1.0 - k); } }
        }
        out(i, &p);
    }
}

/// A star of light: a hot middle, a soft glow and rays of uneven length.
fn flash(_: usize, out: FireOut) {
    for k in 0..FIRE_FRAMES {
        let rays: Vec<[f32; 3]> = (0..22).map(|i| [hash(i, k as i32, 1, 7) * std::f32::consts::TAU, 0.3 + 0.62 * hash(i, k as i32, 2, 7).powi(2), 0.010 + 0.022 * hash(i, k as i32, 3, 7)]).collect();
        let mut c = vec![[0.0f32; 4]; CELL * CELL];
        for y in 0..CELL { for x in 0..CELL {
            let (u, v) = ((x as f32 + 0.5) / CELL as f32 * 2.0 - 1.0, 1.0 - (y as f32 + 0.5) / CELL as f32 * 2.0);
            let r = (u * u + v * v).sqrt();
            let mut l = (-(r / 0.13).powi(2)).exp() * 1.2 + 0.4 * (-(r / 0.3).powi(2)).exp();
            for q in &rays {
                let (a, b) = (u * q[0].cos() + v * q[0].sin(), (-u * q[0].sin() + v * q[0].cos()).abs());
                if a > 0.0 && a < q[1] { let w = q[2] * (1.0 - a / q[1]); l += (1.0 - a / q[1]) * (-(b / w.max(0.002)).powi(2)).exp() * 0.8; }
            }
            let t = l.min(1.0);
            c[y * CELL + x] = [t, t, t, t * ((1.0 - r) / 0.1).clamp(0.0, 1.0)];
        } }
        out(k, &c);
    }
}
