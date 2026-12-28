//! Numbers as JavaScript has them. What V8 computes in its own way comes from the host (`host`), so that a war is the same bit for bit.
#[cfg(target_arch = "wasm32")]
mod host {
    #[link(wasm_import_module = "m")]
    extern "C" {
        pub fn sin(x: f64) -> f64;
        pub fn cos(x: f64) -> f64;
        pub fn tan(x: f64) -> f64;
        pub fn asin(x: f64) -> f64;
        pub fn acos(x: f64) -> f64;
        pub fn atan(x: f64) -> f64;
        pub fn atan2(y: f64, x: f64) -> f64;
        pub fn exp(x: f64) -> f64;
        pub fn log(x: f64) -> f64;
        pub fn pow(x: f64, y: f64) -> f64;
        pub fn now() -> f64;
    }
}
#[cfg(not(target_arch = "wasm32"))]
mod host {
    macro_rules! std_fn { ($($n:ident $m:ident),*) => { $(pub unsafe fn $n(x: f64) -> f64 { x.$m() })* } }
    std_fn!(sin sin, cos cos, tan tan, asin asin, acos acos, atan atan, exp exp, log ln);
    pub unsafe fn atan2(y: f64, x: f64) -> f64 { y.atan2(x) }
    pub unsafe fn pow(x: f64, y: f64) -> f64 { x.powf(y) }
    pub unsafe fn now() -> f64 { 0.0 }
}
macro_rules! f1 { ($($n:ident),*) => { $(#[inline] pub fn $n(x: f64) -> f64 { unsafe { host::$n(x) } })* } }
f1!(sin, cos, tan, asin, acos, atan, exp, log);
#[inline]
pub fn atan2(y: f64, x: f64) -> f64 {
    unsafe { host::atan2(y, x) }
}
#[inline]
pub fn pow(x: f64, y: f64) -> f64 {
    if y == 2.0 { x * x } else { unsafe { host::pow(x, y) } }
}
pub fn now() -> f64 {
    unsafe { host::now() }
}
/// V8's Math.hypot: scaled by the largest, summed with Kahan's compensation.
#[inline]
pub fn hypot(a: f64, b: f64) -> f64 {
    let (a, b) = (a.abs(), b.abs());
    if a.is_infinite() || b.is_infinite() {
        return f64::INFINITY;
    }
    let m = max(a, b);
    if m == 0.0 {
        return 0.0;
    }
    if m.is_nan() {
        return m;
    }
    let (n, q) = (a / m, b / m);
    let s = n * n;
    // the first term: sum 0, compensation 0; after it the compensation is (s - 0) - s = 0
    let t = q * q;
    let sum = s + t;
    sum.sqrt() * m
}
pub fn hypot3(v: &[f64]) -> f64 {
    let mut m = 0.0;
    for x in v {
        if x.is_infinite() {
            return f64::INFINITY;
        }
        m = max(m, x.abs());
    }
    if m == 0.0 || m.is_nan() {
        return m;
    }
    let (mut sum, mut comp) = (0.0f64, 0.0f64);
    for x in v {
        let n = x.abs() / m;
        let s = n * n - comp;
        let p = sum + s;
        comp = (p - sum) - s;
        sum = p;
    }
    sum.sqrt() * m
}
#[inline(always)]
pub fn max(a: f64, b: f64) -> f64 {
    if a > b { a } else if b > a { b } else if a == b { f64::from_bits(a.to_bits() & b.to_bits()) } else { f64::NAN }
}
#[inline(always)]
pub fn min(a: f64, b: f64) -> f64 {
    if a < b { a } else if b < a { b } else if a == b { f64::from_bits(a.to_bits() | b.to_bits()) } else { f64::NAN }
}
#[inline(always)]
pub fn round(x: f64) -> f64 {
    let r = x.ceil();
    if r - 0.5 > x { r - 1.0 } else { r }
}
#[inline]
pub fn sign(x: f64) -> f64 {
    if x > 0.0 { 1.0 } else if x < 0.0 { -1.0 } else { x }
}
/// ToInt32, for the bit operators.
#[inline(always)]
pub fn i(x: f64) -> i32 {
    let k = x as i32;
    if k as f64 == x { k } else { wide(x) }
}
#[inline(never)]
fn wide(x: f64) -> i32 {
    if !x.is_finite() {
        return 0;
    }
    let t = x.trunc();
    if t.abs() < 9.2e18 { t as i64 as i32 } else { t.rem_euclid(4294967296.0) as u64 as u32 as i32 }
}
/// A number that the compiler takes for whole (ints.ts); a build with assertions looks whether it is.
#[inline(always)]
pub fn whole(x: f64) -> i64 {
    debug_assert!(x == x.trunc(), "{x} is not whole");
    x as i64
}
/// `a % b` of numbers that may be whole.
#[inline]
pub fn modulo(a: f64, b: f64) -> f64 {
    let (x, y) = (a as i32, b as i32);
    if x > 0 && y > 0 && x as f64 == a && y as f64 == b { (x % y) as f64 } else { a % b }
}
/// `a % b`; by 0 it is no number.
#[inline(always)]
pub fn rem(a: i64, b: i64) -> i64 {
    // (a division of 32 bits is several times as quick)
    if a as i32 as i64 == a && b > 0 && b as i32 as i64 == b { (a as i32 % b as i32) as i64 } else if b == 0 { super::arr::NOWHERE } else { a % b }
}
#[inline(always)]
pub fn truthy(x: f64) -> bool {
    x != 0.0 && x == x
}
pub fn imul(a: f64, b: f64) -> f64 {
    i(a).wrapping_mul(i(b)) as f64
}
/// x.toString(16), of a whole number that is not below 0.
pub fn to_hex(x: f64) -> String {
    assert!(is_int(x) && x >= 0.0, "toString(16) of {x}");
    format!("{:x}", x as u64)
}
/// recorder.ts mixed: the two halves of the number into an FNV-1a hash.
pub fn mixed(h: f64, v: f64) -> f64 {
    let b = v.to_bits();
    let h = (h as u32 ^ b as u32).wrapping_mul(16777619);
    (h ^ (b >> 32) as u32).wrapping_mul(16777619) as f64
}
pub fn is_int(x: f64) -> bool {
    x.is_finite() && x.trunc() == x
}
/// String(x)
pub fn to_text(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity".into() } else { "-Infinity".into() };
    }
    if x == 0.0 {
        return "0".into();
    }
    if x as i64 as f64 == x && x.abs() < 9e15 {
        return (x as i64).to_string();
    }
    let a = x.abs();
    if a >= 1e21 || a < 1e-6 {
        let s = format!("{x:e}");
        return if a >= 1e21 { s.replace('e', "e+") } else { s };
    }
    format!("{x}")
}
/// x.toFixed(n): the exact value, a tie away from zero.
pub fn to_fixed(x: f64, n: f64) -> String {
    let n = n as usize;
    if x.abs() >= 1e21 || x.is_nan() {
        return to_text(x);
    }
    let long = format!("{:.*}", 1100, x.abs());
    let dot = long.find('.').unwrap();
    let mut d: Vec<u8> = long.as_bytes()[..dot].iter().chain(&long.as_bytes()[dot + 1..dot + 1 + n]).copied().collect();
    if long.as_bytes()[dot + 1 + n] >= b'5' {
        let mut k = d.len();
        loop {
            if k == 0 {
                d.insert(0, b'1');
                break;
            }
            k -= 1;
            if d[k] == b'9' {
                d[k] = b'0';
            } else {
                d[k] += 1;
                break;
            }
        }
    }
    let whole = d.len() - n;
    let mut s = String::new();
    if x < 0.0 && d.iter().any(|c| *c != b'0') || x < 0.0 {
        s.push('-');
    }
    s.push_str(std::str::from_utf8(&d[..whole]).unwrap());
    if n > 0 {
        s.push('.');
        s.push_str(std::str::from_utf8(&d[whole..]).unwrap());
    }
    s
}
pub fn parse(s: &str) -> f64 {
    let t = s.trim();
    if t.is_empty() { 0.0 } else if t == "Infinity" { f64::INFINITY } else { t.parse().unwrap_or(f64::NAN) }
}
