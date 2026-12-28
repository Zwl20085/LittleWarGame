//! Draws a cloud of the solver from the front (orthographic), once with all six lights: one from every side, each its own
//! channel. The light that reaches a cell is what the smoke between it and that side lets through, a part of it scattered on.
use crate::{fluid::Fluid, fluid::trilinear, CELL};
use rayon::prelude::*;

#[derive(Clone, Copy)]
pub struct Shot {
    /// Middle of the picture and half its width, in the domain.
    pub cx: f32,
    pub cy: f32,
    pub half: f32,
    /// How thick the smoke is to the eye and to the light (per unit of density and length).
    pub sigma: f32,
    pub light: f32,
}

/// Steps of the eye's ray in a cell (one alone shows the layers of the grid).
const SUB: usize = 3;

/// Where the smoke is (left, right, bottom, top), as seen from the front.
pub fn bounds(s: &Fluid, sigma: f32) -> [f32; 4] {
    let n = s.n;
    let h = 2.0 / n as f32;
    let mut b = [1.0f32, -1.0, 1.0, -1.0];
    for j in 0..n { for i in 0..n {
        let mut t = 0.0;
        for k in 0..n { t += s.d[(k * n + j) * n + i]; }
        if t * h * sigma > 0.12 {
            let (x, y) = ((i as f32 + 0.5) * h - 1.0, (j as f32 + 0.5) * h - 1.0);
            b = [b[0].min(x), b[1].max(x), b[2].min(y), b[3].max(y)];
        }
    } }
    b
}

/// (P, N): light from +x, +y, front and density; from -x, -y, back and heat (light maps square-root encoded).
pub fn six_way(s: &Fluid, q: &Shot) -> (Vec<[f32; 4]>, Vec<[f32; 4]>) {
    let n = s.n;
    let (h, hl) = (2.0 / (n * SUB) as f32, 2.0 / n as f32);
    let reach = |t: f32| 0.74 * (-t).exp() + 0.26 * (-t * 0.2).exp();
    // Optical depth toward each side, by running sums along the axes.
    let run = |axis: usize, up: bool| -> Vec<f32> {
        let stride = [1, n, n * n][axis];
        let mut out = vec![0.0f32; n * n * n];
        let step = hl * q.light;
        let base: Vec<usize> = (0..n * n).map(|a| match axis { 0 => a * n, 1 => (a / n) * n * n + a % n, _ => a }).collect();
        for b in base {
            let mut t = 0.0;
            for i in 0..n {
                let o = b + stride * if up { n - 1 - i } else { i };
                let d = s.d[o] * step;
                out[o] = t + d * 0.5;
                t += d;
            }
        }
        out
    };
    let t: Vec<Vec<f32>> = [(0, true), (1, true), (2, true), (0, false), (1, false), (2, false)].par_iter().map(|&(a, u)| run(a, u)).collect();
    let mut p = vec![[0.0f32; 4]; CELL * CELL];
    let mut m = vec![[0.0f32; 4]; CELL * CELL];
    p.par_chunks_mut(CELL).zip(m.par_chunks_mut(CELL)).enumerate().for_each(|(y, (p, m))| {
        for x in 0..CELL {
            let wx = q.cx + ((x as f32 + 0.5) / CELL as f32 * 2.0 - 1.0) * q.half;
            let wy = q.cy + (1.0 - (y as f32 + 0.5) / CELL as f32 * 2.0) * q.half;
            let (mut thru, mut l, mut heat) = (1.0f32, [0.0f32; 6], 0.0f32);
            for k in (0..n * SUB).rev() {
                let z = (k as f32 + 0.5) * h - 1.0;
                let d = trilinear(&s.d, n, wx, wy, z);
                if d < 0.002 { continue; }
                let a = 1.0 - (-d * h * q.sigma).exp();
                let g = thru * a;
                for (e, t) in t.iter().enumerate() { l[e] += g * reach(trilinear(t, n, wx, wy, z)); }
                heat += g * trilinear(&s.t, n, wx, wy, z).min(1.0);
                thru *= 1.0 - a;
                if thru < 0.004 { break; }
            }
            let a = 1.0 - thru;
            if a < 0.003 { continue; }
            let e = |v: f32| (v / a * 1.05).clamp(0.0, 1.0).sqrt();
            // (the picture's edge is always clear)
            let r = ((x as f32 + 0.5) / CELL as f32 * 2.0 - 1.0).abs().max(((y as f32 + 0.5) / CELL as f32 * 2.0 - 1.0).abs());
            let edge = ((0.995 - r) / 0.05).clamp(0.0, 1.0);
            p[x] = [e(l[0]), e(l[1]), e(l[2]), a * edge];
            m[x] = [e(l[3]), e(l[4]), e(l[5]), (heat / a).clamp(0.0, 1.0)];
        }
    });
    // Outside the cloud the light maps go on with the mean of the cloud: no dark rim when the picture is made smaller.
    for q in [&mut p, &mut m] {
        let n = 3;
        let mut mean = [0.0f32; 3];
        let mut c = 0.0;
        for v in q.iter() { if v[0] > 0.0 { for i in 0..n { mean[i] += v[i]; } c += 1.0; } }
        for v in q.iter_mut() { if v[0] == 0.0 { for i in 0..n { v[i] = mean[i] / f32::max(c, 1.0); } } }
    }
    (p, m)
}

/// Heat (r, g, b) and density of a cloud that burns.
pub fn fire(s: &Fluid, q: &Shot) -> Vec<[f32; 4]> {
    let n = s.n;
    let h = 2.0 / (n * SUB) as f32;
    let mut out = vec![[0.0f32; 4]; CELL * CELL];
    out.par_chunks_mut(CELL).enumerate().for_each(|(y, r)| {
        for x in 0..CELL {
            let (u, v) = ((x as f32 + 0.5) / CELL as f32 * 2.0 - 1.0, 1.0 - (y as f32 + 0.5) / CELL as f32 * 2.0);
            let (wx, wy) = (q.cx + u * q.half, q.cy + v * q.half);
            let (mut thru, mut heat) = (1.0f32, 0.0f32);
            for k in (0..n * SUB).rev() {
                let z = (k as f32 + 0.5) * h - 1.0;
                let d = trilinear(&s.d, n, wx, wy, z);
                if d < 0.002 { continue; }
                let a = 1.0 - (-d * h * q.sigma).exp();
                heat += thru * a * trilinear(&s.t, n, wx, wy, z).min(1.2);
                thru *= 1.0 - a;
            }
            let a = 1.0 - thru;
            let edge = ((0.995 - u.abs().max(v.abs())) / 0.05).clamp(0.0, 1.0);
            let t = if a > 0.003 { heat / a } else { 0.0 };
            r[x] = [t, t, t, a * edge];
        }
    });
    out
}
