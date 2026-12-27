/// spatial.ts: counting-sort grid over the units' positions at the start of the tick.
pub struct Hash {
    size: f64, nx: usize, nz: usize,
    start: Vec<u32>, fill: Vec<u32>, mask: Vec<u32>,
    /// Per slot: position, owner bit, unit index.
    slots: Vec<Slot>,
    cell_of: Vec<u32>,
}
#[derive(Clone, Copy, Default)]
struct Slot { x: f32, z: f32, bit: u32, unit: u32 }

impl Hash {
    pub fn new(size: f64, width: f64, depth: f64) -> Hash {
        let nx = ((width / size).ceil() as usize + 1).max(1);
        let nz = ((depth / size).ceil() as usize + 1).max(1);
        Hash { size, nx, nz, start: vec![0; nx * nz + 1], fill: vec![0; nx * nz], mask: vec![0; nx * nz], slots: Vec::new(), cell_of: Vec::new() }
    }
    pub fn rebuild(&mut self, units: &[crate::movement::Unit]) {
        let n = units.len();
        self.start.fill(0);
        self.mask.fill(0);
        self.cell_of.resize(n, 0);
        self.slots.resize(n, Slot::default());
        for (k, u) in units.iter().enumerate() {
            let i = ((u.x / self.size).floor().max(0.0) as usize).min(self.nx - 1);
            let j = ((u.z / self.size).floor().max(0.0) as usize).min(self.nz - 1);
            let c = j * self.nx + i;
            self.cell_of[k] = c as u32;
            self.start[c + 1] += 1;
            self.mask[c] |= 1 << u.owner;
        }
        for c in 1..self.start.len() { self.start[c] += self.start[c - 1]; }
        let cells = self.fill.len();
        self.fill.copy_from_slice(&self.start[..cells]);
        for (k, u) in units.iter().enumerate() {
            let c = self.cell_of[k] as usize;
            let s = self.fill[c] as usize;
            self.fill[c] += 1;
            self.slots[s] = Slot { x: u.x as f32, z: u.z as f32, bit: 1 << u.owner, unit: k as u32 };
        }
    }
    /// Calls `f` for every unit within r whose owner is in `owners`, in the order of spatial.ts; stops when it returns false.
    #[inline(always)]
    pub fn each(&self, x: f64, z: f64, r: f64, owners: u32, mut f: impl FnMut(usize) -> bool) {
        let s = self.size;
        let i0 = ((x - r) / s).floor().max(0.0) as usize;
        let i1 = ((x + r) / s).floor().min((self.nx - 1) as f64);
        let j0 = ((z - r) / s).floor().max(0.0) as usize;
        let j1 = ((z + r) / s).floor().min((self.nz - 1) as f64);
        if i1 < 0.0 || j1 < 0.0 { return; }
        let r2 = r * r;
        for j in j0..=j1 as usize {
            let row = j * self.nx;
            for c in row + i0..=row + i1 as usize {
                if self.mask[c] & owners == 0 { continue; }
                for q in &self.slots[self.start[c] as usize..self.start[c + 1] as usize] {
                    if q.bit & owners == 0 { continue; }
                    let dx = q.x as f64 - x;
                    let dz = q.z as f64 - z;
                    if dx * dx + dz * dz <= r2 && !f(q.unit as usize) { return; }
                }
            }
        }
    }
}

/// Runs `n` recorded queries (x, z, r, owner mask); fills `out` with the units found and returns how many.
#[no_mangle]
pub unsafe extern "C" fn query_batch(n: usize, q: *const f64, out: *mut u32, cap: usize) -> usize {
    let c = crate::core();
    let q = std::slice::from_raw_parts(q, n * 4);
    let out = std::slice::from_raw_parts_mut(out, cap);
    let mut k = 0;
    for a in q.chunks_exact(4) {
        c.hash.each(a[0], a[1], a[2], a[3] as i64 as u32, |u| { out[k] = u as u32; k += 1; true });
    }
    k
}
