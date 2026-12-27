//! The core without a browser: `native map '{"seed":1,...}'` (for looking into a fault; the sines of a native build are not V8's).
fn main() {
    let a: Vec<String> = std::env::args().collect();
    lw_sim::init();
    println!("init ok");
    if a.get(1).map_or(false, |x| x == "map") {
        for o in &a[2..] {
        let n = o.len();
        let p = lw_sim::alloc(n);
        unsafe { std::ptr::copy_nonoverlapping(o.as_ptr(), p, n) };
        let t = std::time::Instant::now();
        lw_sim::map_make(p, n);
        println!("made in {:?}", t.elapsed());
        println!("{} bytes", lw_sim::map_json());
        }
    }
    if a.get(1).map_or(false, |x| x == "war") {
        let t = std::fs::read_to_string(&a[2]).unwrap();
        let (d, c) = t.split_once('\n').unwrap();
        let give = |s: &str| {
            let p = lw_sim::alloc(s.len());
            unsafe { std::ptr::copy_nonoverlapping(s.as_ptr(), p, s.len()) };
            p
        };
        let t = std::time::Instant::now();
        lw_sim::create(give(d), d.len(), give(c), c.len());
        println!("made in {:?}", t.elapsed());
        let n: usize = a[3].parse().unwrap();
        let mut t = std::time::Instant::now();
        for i in 1..=n {
            lw_sim::step();
            if i % 1200 == 0 {
                println!("{} s: {:.2} ms/tick, digest {}", i / 20, t.elapsed().as_secs_f64() * 1000.0 / 1200.0, lw_sim::digest());
                t = std::time::Instant::now();
            }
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
