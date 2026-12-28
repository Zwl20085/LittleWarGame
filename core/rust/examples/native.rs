//! The core without a browser: `native <file> [ticks]`; the file is written by `WRITE=<file> core/run.sh checkwar ...` (the sines of a native build
//! are not V8's: the war is another one after a while). With `--features count`: what has been made, and what is alive.
fn main() {
    let a: Vec<String> = std::env::args().collect();
    lw_sim::init();
    let b = std::fs::read(&a[1]).unwrap();
    let ticks: usize = a.get(2).map_or(0, |x| x.parse().unwrap());
    let p = lw_sim::alloc(b.len());
    unsafe { std::ptr::copy_nonoverlapping(b.as_ptr(), p, b.len()) };
    let mut t = std::time::Instant::now();
    lw_sim::call(p, b.len());
    println!("made in {:?}", t.elapsed());
    t = std::time::Instant::now();
    for i in 1..=ticks {
        lw_sim::step();
        lw_sim::blind();
        if i % 1200 == 0 {
            println!("{} s: {:.2} ms/tick, digest {}", i / 20, t.elapsed().as_secs_f64() * 1000.0 / 1200.0, lw_sim::digest());
            t = std::time::Instant::now();
        }
    }
    #[cfg(feature = "count")]
    #[allow(static_mut_refs)]
    unsafe {
        let mut l: Vec<_> = lw_sim::rt::gc::MADE.iter().collect();
        l.sort_by_key(|x| std::cmp::Reverse(x.1 .1));
        let mut v: Vec<_> = lw_sim::rt::gc::LIVE.iter().collect();
        v.sort_by_key(|x| std::cmp::Reverse(x.1 .0));
        for (t, (k, size)) in v.iter().take(25) {
            println!("alive {:>9} x {:>5} {}", k, size, lw_sim::rt::gc::NAMES.get(t).unwrap_or(&"?").replace("lw_sim::", ""));
        }
        for (n, (k, b)) in l.iter().take(25) {
            println!("{:>10} {:>7} MiB {}", k, b >> 20, n.replace("lw_sim::", ""));
        }
    }
}
