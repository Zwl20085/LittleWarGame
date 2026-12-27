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
    #[cfg(feature = "count")]
    #[allow(static_mut_refs)]
    unsafe {
        let mut l: Vec<_> = lw_sim::rt::gc::MADE.iter().collect();
        l.sort_by_key(|x| std::cmp::Reverse(x.1 .1));
        for (n, (k, b)) in l.iter().take(25) {
            println!("{:>10} {:>7} MiB {}", k, b >> 20, n.replace("lw_sim::", ""));
        }
    }
}
