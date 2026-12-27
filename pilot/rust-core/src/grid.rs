use crate::{clamp, m_atan, m_cos, m_sin, round};

pub const TOWN: u8 = 3;
pub const WATER: u8 = 5;
pub const FORD: u8 = 6;
const CELL: f64 = 4.0;
const BCELL: f64 = 2.0;

/// terrain.ts: heights and ground on 4 m cells, buildings on 2 m cells.
pub struct Terrain {
    pub nx: usize, pub nz: usize, pub bnx: usize, pub bnz: usize,
    pub width: f64, pub depth: f64,
    pub h: &'static [f32], pub g: &'static [u8], pub b: &'static [u8],
}

impl Terrain {
    #[inline]
    pub fn building(&self, x: f64, z: f64) -> u8 {
        let i = round(x / BCELL);
        let j = round(z / BCELL);
        if !(i >= 0.0 && j >= 0.0 && i < self.bnx as f64 && j < self.bnz as f64) { return 0; }
        self.b[j as usize * self.bnx + i as usize]
    }
    #[inline]
    pub fn ground(&self, x: f64, z: f64) -> u8 {
        let i = clamp(round(x / CELL), 0.0, (self.nx - 1) as f64) as usize;
        let j = clamp(round(z / CELL), 0.0, (self.nz - 1) as f64) as usize;
        self.g[j * self.nx + i]
    }
    #[inline]
    pub fn height(&self, x: f64, z: f64) -> f64 {
        let fx = clamp(x / CELL, 0.0, self.nx as f64 - 1.0001);
        let fz = clamp(z / CELL, 0.0, self.nz as f64 - 1.0001);
        let (i, j) = (fx.floor(), fz.floor());
        let (tx, tz) = (fx - i, fz - j);
        let k = j as usize * self.nx + i as usize;
        let (a, b, c, d) = (self.h[k] as f64, self.h[k + 1] as f64, self.h[k + self.nx] as f64, self.h[k + self.nx + 1] as f64);
        a * (1.0 - tx) * (1.0 - tz) + b * tx * (1.0 - tz) + c * (1.0 - tx) * tz + d * tx * tz
    }
    pub fn grade(&self, x: f64, z: f64, heading: f64) -> f64 {
        let e = 3.0;
        let h0 = self.height(x, z);
        let h1 = self.height(x + m_cos(heading) * e, z + m_sin(heading) * e);
        (m_atan((h1 - h0) / e) * 180.0) / std::f64::consts::PI
    }
}
