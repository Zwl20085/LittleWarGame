//! Arrays and typed arrays.
use super::*;
use std::cmp::Ordering;

pub struct List<T>(pub Vec<T>);
pub type Arr<T> = P<List<T>>;
impl<T: Val> Obj for List<T> {
    fn bytes(&self) -> usize {
        24 + self.0.capacity() * std::mem::size_of::<T>()
    }
    fn trace(&self) {
        for v in &self.0 {
            v.mark()
        }
    }
    fn json(&self, out: &mut String) {
        out.push('[');
        for (i, v) in self.0.iter().enumerate() {
            if i > 0 {
                out.push(',')
            }
            v.to_json(out)
        }
        out.push(']')
    }
    fn read(j: &J) -> Self {
        match j {
            J::Arr(v) => List(v.iter().map(T::from_json).collect()),
            _ => panic!("an array was expected, not {j:?}"),
        }
    }
    fn copy(&self) -> Self {
        List(self.0.iter().map(|v| v.deep()).collect())
    }
}
/// The ends of slice / splice.
pub fn range(n: usize, a: f64, b: Option<f64>) -> (usize, usize) {
    let f = |x: f64| -> usize { if x < 0.0 { (n as f64 + x.trunc()).max(0.0) as usize } else { (x as usize).min(n) } };
    (f(a), b.map_or(n, f))
}
/// What an element is asked for by: any number, or one that the compiler knows to be whole.
pub trait At: Copy {
    fn at(self, n: usize) -> Option<usize>;
    /// Where a list is written, past its end too.
    fn to(self) -> usize;
}
impl At for f64 {
    #[inline(always)]
    fn at(self, n: usize) -> Option<usize> {
        index(self, n)
    }
    #[inline(always)]
    fn to(self) -> usize {
        assert!(self as usize as f64 == self, "a write to {self}");
        self as usize
    }
}
impl At for i64 {
    #[inline(always)]
    fn at(self, n: usize) -> Option<usize> {
        if (self as u64) < n as u64 { Some(self as usize) } else { None }
    }
    #[inline(always)]
    fn to(self) -> usize {
        assert!(self >= 0, "a write to {self}");
        self as usize
    }
}
#[inline(always)]
pub fn index(i: f64, n: usize) -> Option<usize> {
    let k = i as usize;
    if k < n && k as f64 == i { Some(k) } else { None }
}
/// What reading past the end gives where the types promise a value: `undefined` counts as NaN or false; an object is a mistake.
pub trait Past: Copy + 'static {
    #[track_caller]
    fn past() -> Self {
        panic!("read past the end")
    }
    /// What stands between the end and an element written beyond it.
    fn gap() -> Self {
        Self::past()
    }
    /// An element nobody has written: `list[k] ?? 0` takes the 0.
    #[inline(always)]
    fn hole(&self) -> bool {
        false
    }
}
/// `undefined` in a list of numbers: NaN for whoever counts with it.
const HOLE: u64 = 0x7ff8_dead_0000_0001;
impl Past for f64 {
    #[inline(always)]
    fn past() -> f64 {
        f64::from_bits(HOLE)
    }
    #[inline(always)]
    fn hole(&self) -> bool {
        self.to_bits() == HOLE
    }
}
impl Past for bool {
    fn past() -> bool {
        false
    }
}
impl<T: Copy + 'static> Past for Option<T> {
    fn past() -> Option<T> {
        None
    }
}
impl<T: Obj> Past for P<T> {
    fn gap() -> P<T> {
        P::unset()
    }
    #[inline(always)]
    fn hole(&self) -> bool {
        self.is_unset()
    }
}
impl Past for Str {}
impl Past for Any {}
impl Past for () {}

impl<T: Val> P<List<T>> {
    #[inline]
    pub fn of(v: Vec<T>) -> Arr<T> {
        gc::new(List(v))
    }
    #[inline(always)]
    pub fn v(&self) -> &'static mut Vec<T> {
        &mut self.m().0
    }
    #[inline(always)]
    pub fn len(self) -> f64 {
        self.v().len() as f64
    }
    pub fn set_len(self, n: f64) {
        self.v().truncate(n as usize)
    }
    #[inline(always)]
    pub fn count(self) -> i64 {
        self.v().len() as i64
    }
    #[inline(always)]
    pub fn get(self, i: impl At) -> Option<T>
    where
        T: Past,
    {
        i.at(self.v().len()).map(|k| self.v()[k]).filter(|x| !x.hole())
    }
    #[inline(always)]
    #[track_caller]
    pub fn at(self, i: impl At) -> T
    where
        T: Past,
    {
        match i.at(self.v().len()) {
            Some(k) => self.v()[k],
            None => T::past(),
        }
    }
    #[inline]
    pub fn set(self, i: impl At, x: T)
    where
        T: Past,
    {
        let v = self.v();
        if let Some(k) = i.at(v.len()) {
            v[k] = x
        } else {
            let k = i.to();
            while v.len() < k {
                v.push(T::gap())
            }
            v.push(x)
        }
    }
    #[inline]
    pub fn push(self, x: T) -> f64 {
        self.v().push(x);
        self.len()
    }
    pub fn push_all(self, o: Arr<T>) -> f64 {
        let c = o.v().clone();
        self.v().extend(c);
        self.len()
    }
    pub fn pop(self) -> Option<T> {
        self.v().pop()
    }
    pub fn shift(self) -> Option<T> {
        if self.v().is_empty() { None } else { Some(self.v().remove(0)) }
    }
    pub fn unshift(self, x: T) -> f64 {
        self.v().insert(0, x);
        self.len()
    }
    pub fn unshift_all(self, o: Arr<T>) -> f64 {
        let c = o.v().clone();
        self.v().splice(0..0, c);
        self.len()
    }
    pub fn filter(self, mut f: impl FnMut(T, f64) -> bool) -> Arr<T> {
        let mut out = Vec::new();
        let mut i = 0;
        let n = self.v().len();
        while i < n && i < self.v().len() {
            let x = self.v()[i];
            if f(x, i as f64) {
                out.push(x)
            }
            i += 1;
        }
        Arr::of(out)
    }
    #[inline(always)]
    pub fn filter3(self, mut f: impl FnMut(T, f64, Arr<T>) -> bool) -> Arr<T> {
        self.filter(|x, i| f(x, i, self))
    }
    pub fn map<U: Val>(self, mut f: impl FnMut(T, f64) -> U) -> Arr<U> {
        let n = self.v().len();
        let mut out = Vec::with_capacity(n);
        let mut i = 0;
        while i < n && i < self.v().len() {
            out.push(f(self.v()[i], i as f64));
            i += 1;
        }
        Arr::of(out)
    }
    pub fn flat_map<U: Val>(self, mut f: impl FnMut(T, f64) -> Arr<U>) -> Arr<U> {
        let mut out = Vec::new();
        let mut i = 0;
        while i < self.v().len() {
            out.extend_from_slice(f(self.v()[i], i as f64).v());
            i += 1;
        }
        Arr::of(out)
    }
    /// flatMap with a function that gives one item, not a list.
    pub fn for_each<R>(self, mut f: impl FnMut(T, f64) -> R) {
        let n = self.v().len();
        let mut i = 0;
        while i < n && i < self.v().len() {
            f(self.v()[i], i as f64);
            i += 1;
        }
    }
    pub fn some(self, mut f: impl FnMut(T, f64) -> bool) -> bool {
        let mut i = 0;
        while i < self.v().len() {
            if f(self.v()[i], i as f64) {
                return true;
            }
            i += 1;
        }
        false
    }
    pub fn every(self, mut f: impl FnMut(T, f64) -> bool) -> bool {
        !self.some(|x, i| !f(x, i))
    }
    pub fn find(self, mut f: impl FnMut(T, f64) -> bool) -> Option<T> {
        let mut i = 0;
        while i < self.v().len() {
            let x = self.v()[i];
            if f(x, i as f64) {
                return Some(x);
            }
            i += 1;
        }
        None
    }
    pub fn find_index(self, mut f: impl FnMut(T, f64) -> bool) -> f64 {
        let mut i = 0;
        while i < self.v().len() {
            if f(self.v()[i], i as f64) {
                return i as f64;
            }
            i += 1;
        }
        -1.0
    }
    pub fn reduce<A>(self, mut f: impl FnMut(A, T, f64) -> A, a: A) -> A {
        let mut a = a;
        let mut i = 0;
        while i < self.v().len() {
            a = f(a, self.v()[i], i as f64);
            i += 1;
        }
        a
    }
    pub fn reduce1(self, mut f: impl FnMut(T, T, f64) -> T) -> T {
        let mut a = self.v()[0];
        let mut i = 1;
        while i < self.v().len() {
            a = f(a, self.v()[i], i as f64);
            i += 1;
        }
        a
    }
    /// Stable, as V8's; a comparator that contradicts itself does no harm (a merge of runs, not std's sort, which may panic).
    pub fn sort(self, mut f: impl FnMut(T, T) -> f64) -> Arr<T> {
        let mut v = self.v().clone();
        merge_sort(&mut v, &mut |a, b| f(a, b));
        *self.v() = v;
        self
    }
    pub fn slice(self, a: f64, b: Option<f64>) -> Arr<T> {
        let (a, b) = range(self.v().len(), a, b);
        Arr::of(if b > a { self.v()[a..b].to_vec() } else { Vec::new() })
    }
    pub fn splice(self, a: f64, n: Option<f64>, with: Vec<T>) -> Arr<T> {
        let len = self.v().len();
        let (a, _) = range(len, a, None);
        let n = n.map_or(len - a, |n| (n.max(0.0) as usize).min(len - a));
        Arr::of(self.v().splice(a..a + n, with).collect())
    }
    pub fn reverse(self) -> Arr<T> {
        self.v().reverse();
        self
    }
    pub fn concat(self, o: Arr<T>) -> Arr<T> {
        let mut v = self.v().clone();
        v.extend_from_slice(o.v());
        Arr::of(v)
    }
    pub fn fill(self, x: T) -> Arr<T> {
        self.v().fill(x);
        self
    }
    pub fn includes(self, x: T) -> bool
    where
        T: PartialEq,
    {
        self.v().iter().any(|y| *y == x)
    }
    pub fn last_index_of(self, x: T) -> f64
    where
        T: PartialEq,
    {
        self.v().iter().rposition(|y| *y == x).map_or(-1.0, |i| i as f64)
    }
    pub fn index_of(self, x: T) -> f64
    where
        T: PartialEq,
    {
        self.v().iter().position(|y| *y == x).map_or(-1.0, |i| i as f64)
    }
}
impl<T: Val> P<List<Arr<T>>> {
    pub fn flat(self) -> Arr<T> {
        self.flat_map(|x, _| x)
    }
}
impl P<List<f64>> {
    pub fn max(self) -> f64 {
        self.v().iter().fold(f64::NEG_INFINITY, |a, b| num::max(a, *b))
    }
    pub fn min(self) -> f64 {
        self.v().iter().fold(f64::INFINITY, |a, b| num::min(a, *b))
    }
}
impl P<List<Str>> {
    pub fn join(self, by: Str) -> Str {
        s(&self.v().iter().map(|x| x.0.s.as_str()).collect::<Vec<_>>().join(&by.0.s))
    }
    /// sort() without a comparator
    pub fn sort_plain(self) -> Arr<Str> {
        self.v().sort_by(|a, b| a.0.s.encode_utf16().cmp(b.0.s.encode_utf16()));
        self
    }
}
fn merge_sort<T: Copy>(v: &mut [T], f: &mut dyn FnMut(T, T) -> f64) {
    let n = v.len();
    if n < 2 {
        return;
    }
    // runs of 8 by binary insertion, then merges from below
    const RUN: usize = 8;
    for start in (0..n).step_by(RUN) {
        for i in start + 1..(start + RUN).min(n) {
            let x = v[i];
            let (mut lo, mut hi) = (start, i);
            while lo < hi {
                let mid = (lo + hi) / 2;
                if f(x, v[mid]) < 0.0 { hi = mid } else { lo = mid + 1 }
            }
            v.copy_within(lo..i, lo + 1);
            v[lo] = x;
        }
    }
    let mut w = RUN;
    let mut buf: Vec<T> = Vec::with_capacity(n);
    while w < n {
        let mut a = 0;
        while a + w < n {
            let (m, e) = (a + w, (a + 2 * w).min(n));
            if f(v[m], v[m - 1]) < 0.0 {
                buf.clear();
                buf.extend_from_slice(&v[a..m]);
                let (mut i, mut j, mut k) = (0, m, a);
                while i < buf.len() && j < e {
                    if f(v[j], buf[i]) < 0.0 {
                        v[k] = v[j];
                        j += 1;
                    } else {
                        v[k] = buf[i];
                        i += 1;
                    }
                    k += 1;
                }
                while i < buf.len() {
                    v[k] = buf[i];
                    i += 1;
                    k += 1;
                }
            }
            a += 2 * w;
        }
        w *= 2;
    }
}
pub fn order(o: Ordering) -> f64 {
    o as i8 as f64
}

/// The number types a typed array stores.
pub trait Num: Copy + PartialEq + 'static {
    const ZERO: Self;
    const BYTES: f64;
    const NAME: &'static str;
    fn to(self) -> f64;
    fn from(x: f64) -> Self;
    fn whole(self) -> i64;
    fn of_whole(x: i64) -> Self;
}
/// What is written into a typed array.
pub trait Put: Copy {
    fn put<T: Num>(self) -> T;
}
impl Put for f64 {
    #[inline(always)]
    fn put<T: Num>(self) -> T {
        T::from(self)
    }
}
impl Put for i64 {
    #[inline(always)]
    fn put<T: Num>(self) -> T {
        T::of_whole(self)
    }
}
/// A whole number read past the end: it equals nothing, and is 0 in a bit operation, as `undefined` is.
pub const NOWHERE: i64 = -(1 << 60);
macro_rules! ints { ($($t:ty),*) => { $(impl Num for $t { const ZERO: $t = 0; const NAME: &'static str = stringify!($t); const BYTES: f64 = std::mem::size_of::<$t>() as f64; #[inline(always)] fn to(self) -> f64 { self as f64 } #[inline(always)] fn from(x: f64) -> $t { num::i(x) as $t } #[inline(always)] fn whole(self) -> i64 { self as i64 } #[inline(always)] fn of_whole(x: i64) -> $t { x as $t } })* } }
ints!(i8, u8, i16, u16, i32, u32);
impl Num for f32 {
    const ZERO: f32 = 0.0;
    const NAME: &'static str = "f32";
    const BYTES: f64 = 4.0;
    #[inline(always)]
    fn to(self) -> f64 {
        self as f64
    }
    #[inline(always)]
    fn from(x: f64) -> f32 {
        x as f32
    }
    fn whole(self) -> i64 {
        num::whole(self as f64)
    }
    #[inline(always)]
    fn of_whole(x: i64) -> f32 {
        x as f64 as f32
    }
}
impl Num for f64 {
    const ZERO: f64 = 0.0;
    const NAME: &'static str = "f64";
    const BYTES: f64 = 8.0;
    #[inline(always)]
    fn to(self) -> f64 {
        self
    }
    #[inline(always)]
    fn from(x: f64) -> f64 {
        x
    }
    fn whole(self) -> i64 {
        num::whole(self)
    }
    #[inline(always)]
    fn of_whole(x: i64) -> f64 {
        x as f64
    }
}
/// A typed array, or a view of a part of one (`of` keeps the whole alive).
pub struct Nums<T> {
    p: *mut T,
    n: usize,
    own: Vec<T>,
    of: Option<Tarr<T>>,
}
pub type Tarr<T> = P<Nums<T>>;
impl<T: Num> Obj for Nums<T> {
    fn bytes(&self) -> usize {
        56 + self.own.capacity() * std::mem::size_of::<T>()
    }
    fn trace(&self) {
        self.of.mark()
    }
    fn json(&self, out: &mut String) {
        let at = json::keep(unsafe { std::slice::from_raw_parts(self.p as *const u8, self.n * std::mem::size_of::<T>()) });
        out.push_str(&format!("\"\\u0001{}:{}:{}\"", T::NAME, at, self.n))
    }
    fn read(j: &J) -> Self {
        match j {
            J::Arr(v) => Nums::own(v.iter().map(|x| T::from(f64::from_json(x))).collect()),
            J::Str(s) => {
                let mut q = s[1..].split(':');
                assert!(q.next() == Some(T::NAME), "another kind of numbers");
                let (at, n): (usize, usize) = (q.next().unwrap().parse().unwrap(), q.next().unwrap().parse().unwrap());
                let mut v = vec![T::ZERO; n];
                let b = &json::kept()[at..at + n * std::mem::size_of::<T>()];
                unsafe { std::ptr::copy_nonoverlapping(b.as_ptr(), v.as_mut_ptr() as *mut u8, b.len()) };
                Nums::own(v)
            }
            _ => panic!("a typed array was expected"),
        }
    }
    fn copy(&self) -> Self {
        Nums::own(unsafe { std::slice::from_raw_parts(self.p, self.n) }.to_vec())
    }
}
impl<T: Num> Nums<T> {
    fn own(mut v: Vec<T>) -> Nums<T> {
        Nums { p: v.as_mut_ptr(), n: v.len(), own: v, of: None }
    }
}
impl<T: Num> P<Nums<T>> {
    pub fn zeros(n: f64) -> Tarr<T> {
        gc::new(Nums::own(vec![T::ZERO; n as usize]))
    }
    pub fn from_arr(a: Arr<f64>) -> Tarr<T> {
        gc::new(Nums::own(a.v().iter().map(|x| T::from(*x)).collect()))
    }
    pub fn from_nums<U: Num>(a: Tarr<U>) -> Tarr<T> {
        gc::new(Nums::own(a.v().iter().map(|x| T::from(x.to())).collect()))
    }
    #[inline(always)]
    pub fn v(&self) -> &'static mut [T] {
        unsafe { std::slice::from_raw_parts_mut(self.p, self.n) }
    }
    #[inline(always)]
    pub fn len(self) -> f64 {
        self.n as f64
    }
    pub fn bytes(self) -> f64 {
        self.n as f64 * T::BYTES
    }
    #[inline(always)]
    pub fn at(self, i: impl At) -> f64 {
        match i.at(self.n) {
            Some(k) => unsafe { *self.p.add(k) }.to(),
            None => f64::NAN,
        }
    }
    #[inline(always)]
    pub fn whole_at(self, i: impl At) -> i64 {
        match i.at(self.n) {
            Some(k) => unsafe { *self.p.add(k) }.whole(),
            None => {
                debug_assert!(false, "a whole number is read past the end");
                NOWHERE
            }
        }
    }
    #[inline(always)]
    pub fn count(self) -> i64 {
        self.n as i64
    }
    #[inline(always)]
    pub fn get(self, i: impl At) -> Option<f64> {
        i.at(self.n).map(|k| unsafe { *self.p.add(k) }.to())
    }
    #[inline(always)]
    pub fn set(self, i: impl At, x: impl Put) {
        if let Some(k) = i.at(self.n) {
            unsafe { *self.p.add(k) = x.put() }
        }
    }
    pub fn fill(self, x: f64, a: Option<f64>, b: Option<f64>) -> Tarr<T> {
        let (a, b) = range(self.n, a.unwrap_or(0.0), b);
        if b > a {
            self.v()[a..b].fill(T::from(x))
        }
        self
    }
    pub fn set_all<U: Num>(self, o: Tarr<U>, at: Option<f64>) {
        let at = at.unwrap_or(0.0) as usize;
        if std::any::TypeId::of::<T>() == std::any::TypeId::of::<U>() {
            assert!(at + o.n <= self.n);
            return unsafe { std::ptr::copy(o.p as *const T, self.p.add(at), o.n) };
        }
        for (k, x) in o.v().iter().enumerate() {
            self.v()[at + k] = T::from(x.to())
        }
    }
    pub fn set_arr(self, o: Arr<f64>, at: Option<f64>) {
        let at = at.unwrap_or(0.0) as usize;
        for (k, x) in o.v().iter().enumerate() {
            self.v()[at + k] = T::from(*x)
        }
    }
    pub fn slice(self, a: Option<f64>, b: Option<f64>) -> Tarr<T> {
        let (a, b) = range(self.n, a.unwrap_or(0.0), b);
        gc::new(Nums::own(if b > a { self.v()[a..b].to_vec() } else { Vec::new() }))
    }
    pub fn subarray(self, a: f64, b: Option<f64>) -> Tarr<T> {
        let (a, b) = range(self.n, a, b);
        gc::new(Nums { p: unsafe { self.p.add(a) }, n: b.max(a) - a, own: Vec::new(), of: Some(self) })
    }
    pub fn map(self, mut f: impl FnMut(f64, f64) -> f64) -> Tarr<T> {
        gc::new(Nums::own(self.v().iter().enumerate().map(|(i, x)| T::from(f(x.to(), i as f64))).collect()))
    }
    pub fn for_each<R>(self, mut f: impl FnMut(f64, f64) -> R) {
        for i in 0..self.n {
            f(self.v()[i].to(), i as f64);
        }
    }
    pub fn some(self, mut f: impl FnMut(f64, f64) -> bool) -> bool {
        (0..self.n).any(|i| f(self.v()[i].to(), i as f64))
    }
    pub fn every(self, mut f: impl FnMut(f64, f64) -> bool) -> bool {
        (0..self.n).all(|i| f(self.v()[i].to(), i as f64))
    }
    pub fn find_index(self, mut f: impl FnMut(f64, f64) -> bool) -> f64 {
        (0..self.n).position(|i| f(self.v()[i].to(), i as f64)).map_or(-1.0, |i| i as f64)
    }
    pub fn reduce<A>(self, mut f: impl FnMut(A, f64, f64) -> A, a: A) -> A {
        (0..self.n).fold(a, |a, i| f(a, self.v()[i].to(), i as f64))
    }
    pub fn to_arr(self) -> Arr<f64> {
        Arr::of(self.v().iter().map(|x| x.to()).collect())
    }
    pub fn owned(self) -> bool {
        !self.own.is_empty()
    }
}
