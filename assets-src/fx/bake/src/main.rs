//! Bakes the flipbooks of the game's smoke and fire (public/assets/fx) from small fluid simulations.
//!   cargo run --release --manifest-path assets-src/fx/bake/Cargo.toml -- <out dir> [grid=192] [only=burst,wisp,...]
//! Each flipbook is one cloud, simulated once and drawn with its light from six sides (render.rs); layout: LAYOUT below
//! and ATLAS in src/render/fx/proceduralAtlas.ts. After it: assets-src/textures/make_ktx2.py --only fx/.
mod books;
mod fluid;
mod render;
use std::{env, fs::File, io::{BufReader, BufWriter}};

pub const CELL: usize = 256;

pub struct Sheet { pub cols: usize, pub rows: usize, pub px: Vec<u8> }
impl Sheet {
    pub fn new(cols: usize, rows: usize) -> Self { Sheet { cols, rows, px: vec![0; cols * rows * CELL * CELL * 4] } }
    /// The sheet that is there already, for a bake of some of its books only.
    pub fn open(path: &str, cols: usize, rows: usize) -> Self {
        let mut s = Sheet::new(cols, rows);
        if let Ok(f) = File::open(path) {
            let mut r = png::Decoder::new(BufReader::new(f)).read_info().unwrap();
            let i = r.info();
            assert!(i.width as usize == cols * CELL && i.height as usize == rows * CELL && i.color_type == png::ColorType::Rgba && i.bit_depth == png::BitDepth::Eight, "{path}: not this layout, bake it whole");
            r.next_frame(&mut s.px).unwrap();
        }
        s
    }
    pub fn put(&mut self, frame: usize, cell: &[[f32; 4]]) {
        let (cx, cy) = (frame % self.cols * CELL, frame / self.cols * CELL);
        for y in 0..CELL { for x in 0..CELL {
            let o = ((cy + y) * self.cols * CELL + cx + x) * 4;
            for c in 0..4 { self.px[o + c] = (cell[y * CELL + x][c].clamp(0.0, 1.0) * 255.0 + 0.5) as u8; }
        } }
    }
    pub fn save(&self, path: &str) {
        let mut e = png::Encoder::new(BufWriter::new(File::create(path).unwrap()), (self.cols * CELL) as u32, (self.rows * CELL) as u32);
        e.set_color(png::ColorType::Rgba);
        e.set_depth(png::BitDepth::Eight);
        e.write_header().unwrap().write_image_data(&self.px).unwrap();
        println!("{path}");
    }
}

fn main() {
    let a: Vec<String> = env::args().collect();
    let out = a.get(1).cloned().unwrap_or_else(|| "public/assets/fx".into());
    let n: usize = a.get(2).and_then(|s| s.parse().ok()).unwrap_or(192);
    let only = a.get(3).cloned().unwrap_or_default();
    let want = |s: &str| only.is_empty() || only.split(',').any(|o| o == s);
    let sheet = |file: &str, cols: usize, rows: usize| if only.is_empty() { Sheet::new(cols, rows) } else { Sheet::open(&format!("{out}/{file}"), cols, rows) };
    let (mut p, mut m) = (sheet("smoke_p.png", 16, 8), sheet("smoke_n.png", 16, 8));
    for (v, (name, book)) in books::SMOKE.iter().enumerate() {
        if want(name) { book(n, &mut |f, a, b| { p.put(v * books::FRAMES + f, a); m.put(v * books::FRAMES + f, b); }); }
    }
    if books::SMOKE.iter().any(|(name, _)| want(name)) {
        p.save(&format!("{out}/smoke_p.png"));
        m.save(&format!("{out}/smoke_n.png"));
    }
    let mut s = sheet("fire.png", 8, 8);
    for (v, (name, book)) in books::FIRE.iter().enumerate() {
        if want(name) { book(n, &mut |f, a| s.put(v * books::FIRE_FRAMES + f, a)); }
    }
    if books::FIRE.iter().any(|(name, _)| want(name)) { s.save(&format!("{out}/fire.png")); }
}
