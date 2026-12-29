//! Memory of the translated simulation: objects are plain structs behind a `P`, freed by a mark and sweep that runs only between ticks,
//! when nothing but the module state (`gen::trace_globals`) can hold one. During a tick an allocation is a pop from a free list.
use std::alloc::{alloc, dealloc, handle_alloc_error, Layout};
use super::json::J;
#[cfg(feature = "count")]
use std::ops::AddAssign;
use std::ptr::{null_mut, NonNull};

/// What the collector must know of a type that lives on its heap.
pub trait Obj: Sized + 'static {
    /// Marks everything this object refers to.
    fn trace(&self);
    fn json(&self, out: &mut String);
    fn read(j: &J) -> Self;
    fn copy(&self) -> Self;
    /// With what it owns beside itself.
    fn bytes(&self) -> usize {
        std::mem::size_of::<Self>()
    }
    /// With no field set yet.
    fn blank() -> Self {
        panic!("never made blank")
    }
}

/// A value a translated variable or field can hold.
pub trait Val: Copy + 'static {
    fn mark(self);
    fn to_json(self, out: &mut String);
    fn from_json(j: &J) -> Self;
    /// `structuredClone`
    fn deep(self) -> Self;
    /// Is a field with this value left out? (`null`: it says null where nothing is.)
    #[inline(always)]
    fn gone(self, _null: bool) -> bool {
        false
    }
    /// What stands in a place nobody has set.
    fn unset() -> Self;
}

/// What an unset reference points to: a cell that counts as marked for ever.
#[repr(C, align(16))]
struct Dead(Head, [u64; 512]);
static mut DEAD: Dead = Dead(Head { trace: no_trace, drop: None, size: 0, mark: 1 }, [0; 512]);
unsafe fn no_trace(_: *const u8) {}
#[inline(always)]
fn dead() -> *mut u8 {
    unsafe { (std::ptr::addr_of_mut!(DEAD) as *mut u8).add(HEAD) }
}

#[repr(C)]
struct Head {
    trace: unsafe fn(*const u8),
    drop: Option<unsafe fn(*mut u8)>,
    size: u32,
    mark: u32,
}
const HEAD: usize = std::mem::size_of::<Head>();
const STEP: usize = 16;
const CLASSES: usize = 40;
const PAGE: usize = 1 << 16;
const FREE: u32 = 2;

struct Heap {
    free: [*mut Head; CLASSES],
    pages: [Vec<*mut u8>; CLASSES],
    large: Vec<*mut Head>,
    stack: Vec<*mut Head>,
    fresh: usize,
    live: usize,
    marking: bool,
}
static mut HEAP: Heap = Heap { free: [null_mut(); CLASSES], pages: [const { Vec::new() }; CLASSES], large: Vec::new(), stack: Vec::new(), fresh: 0, live: 0, marking: false };

#[allow(static_mut_refs)]
#[inline(always)]
fn heap() -> &'static mut Heap {
    unsafe { &mut HEAP }
}

unsafe fn trace_of<T: Obj>(p: *const u8) {
    (*(p as *const T)).trace()
}
unsafe fn drop_of<T>(p: *mut u8) {
    std::ptr::drop_in_place(p as *mut T)
}

/// What was made, by type (`--features count`).
#[cfg(feature = "count")]
pub static mut MADE: std::collections::BTreeMap<&'static str, (usize, usize)> = std::collections::BTreeMap::new();

/// What the last collections found alive, by the function that traces it; its name is in `NAMES`.
#[cfg(feature = "count")]
pub static mut LIVE: std::collections::BTreeMap<usize, (usize, u32)> = std::collections::BTreeMap::new();
#[cfg(feature = "count")]
pub static mut NAMES: std::collections::BTreeMap<usize, &'static str> = std::collections::BTreeMap::new();

#[inline(always)]
pub fn new<T: Obj>(v: T) -> P<T> {
    #[cfg(feature = "count")]
    #[allow(static_mut_refs)]
    unsafe {
        let e = MADE.entry(std::any::type_name::<T>()).or_default();
        e.0 += 1;
        e.1 += v.bytes();
        NAMES.insert(trace_of::<T> as usize, std::any::type_name::<T>());
    }
    // (room for the link of the free list even where the object is empty, as what a closure holds may be: else the link of a free cell
    // is written over the head of the cell behind it)
    let size = (std::mem::size_of::<T>().max(std::mem::size_of::<*mut Head>()) + HEAD + STEP - 1) / STEP * STEP;
    let class = size / STEP;
    let h = heap();
    h.fresh += size;
    unsafe {
        let head = if class < CLASSES {
            let mut c = h.free[class];
            if c.is_null() {
                c = refill(class);
            }
            h.free[class] = *((c as *mut u8).add(HEAD) as *mut *mut Head);
            c
        } else {
            large(size)
        };
        head.write(Head { trace: trace_of::<T>, drop: if std::mem::needs_drop::<T>() { Some(drop_of::<T>) } else { None }, size: size as u32, mark: 0 });
        let p = (head as *mut u8).add(HEAD) as *mut T;
        p.write(v);
        P(NonNull::new_unchecked(p))
    }
}

/// Stops when there is no more: address 0 is writable in wasm.
unsafe fn memory(size: usize) -> *mut u8 {
    let of = Layout::from_size_align_unchecked(size, 16);
    let p = alloc(of);
    if p.is_null() {
        handle_alloc_error(of)
    }
    p
}

#[cold]
#[inline(never)]
unsafe fn large(size: usize) -> *mut Head {
    let p = memory(size) as *mut Head;
    heap().large.push(p);
    p
}

#[cold]
#[inline(never)]
unsafe fn refill(class: usize) -> *mut Head {
    let size = class * STEP;
    let page = memory(PAGE);
    heap().pages[class].push(page);
    let n = PAGE / size;
    let mut next: *mut Head = null_mut();
    for i in (0..n).rev() {
        let c = page.add(i * size) as *mut Head;
        (*c).mark = FREE;
        *((c as *mut u8).add(HEAD) as *mut *mut Head) = next;
        next = c;
    }
    next
}

/// Bytes made since the last collection, and bytes that survived it.
pub fn stats() -> (usize, usize) {
    (heap().fresh, heap().live)
}

/// A module-level WeakMap or WeakSet: it holds a value only as long as somebody else holds the key.
pub trait Weak {
    /// Marks the table itself and the values of the keys that live.
    fn hold(&self);
    /// Forgets the dead keys.
    fn forget(&self);
}
/// Follows what is marked; how many objects that were.
unsafe fn follow() -> usize {
    let mut n = 0;
    while let Some(h) = heap().stack.pop() {
        #[cfg(feature = "count")]
        #[allow(static_mut_refs)]
        LIVE.entry((*h).trace as usize).or_insert((0, (*h).size)).0.add_assign(1);
        ((*h).trace)((h as *const u8).add(HEAD));
        n += 1;
    }
    n
}
unsafe fn unmark() {
    let h = heap();
    h.stack.clear();
    for class in 1..CLASSES {
        let size = class * STEP;
        for &page in &h.pages[class] {
            for i in 0..PAGE / size {
                let c = page.add(i * size) as *mut Head;
                if (*c).mark == 1 {
                    (*c).mark = 0
                }
            }
        }
    }
    h.large.iter().for_each(|&c| (*c).mark = 0);
}
/// Only between ticks: `roots` marks the module state, `weak` are the weak tables in it.
pub fn collect(roots: impl FnOnce(), weak: &[&dyn Weak]) {
    // (no memory for the stack stopped the last one: what it had marked would not be followed, and lose what it holds)
    if heap().marking {
        unsafe { unmark() }
    }
    heap().marking = true;
    roots();
    unsafe {
        follow();
        loop {
            weak.iter().for_each(|w| w.hold());
            if follow() == 0 {
                break;
            }
        }
        weak.iter().for_each(|w| w.forget());
        let h = heap();
        h.marking = false;
        h.live = 0;
        for class in 1..CLASSES {
            let size = class * STEP;
            let mut next: *mut Head = null_mut();
            // (a page with nothing left on it goes back: making a map fills hundreds of megabytes that no war needs again)
            h.pages[class].retain(|&page| {
                let before = next;
                let mut kept = 0;
                for i in (0..PAGE / size).rev() {
                    let c = page.add(i * size) as *mut Head;
                    if (*c).mark == 1 {
                        (*c).mark = 0;
                        kept += size;
                        continue;
                    }
                    if (*c).mark == 0 {
                        if let Some(d) = (*c).drop {
                            d((c as *mut u8).add(HEAD));
                        }
                        (*c).mark = FREE;
                    }
                    *((c as *mut u8).add(HEAD) as *mut *mut Head) = next;
                    next = c;
                }
                h.live += kept;
                if kept == 0 {
                    next = before;
                    dealloc(page, Layout::from_size_align_unchecked(PAGE, 16));
                }
                kept > 0
            });
            h.free[class] = next;
        }
        h.large.retain(|&c| {
            let size = (*c).size as usize;
            if (*c).mark == 1 {
                (*c).mark = 0;
                h.live += size;
                return true;
            }
            if let Some(d) = (*c).drop {
                d((c as *mut u8).add(HEAD));
            }
            dealloc(c as *mut u8, Layout::from_size_align_unchecked(size, 16));
            false
        });
        h.fresh = 0;
    }
}

/// A reference to an object on the heap: as in TypeScript, a copy is the same object.
#[repr(transparent)]
pub struct P<T>(pub NonNull<T>);
impl<T> Clone for P<T> {
    #[inline(always)]
    fn clone(&self) -> Self {
        *self
    }
}
impl<T> Copy for P<T> {}
impl<T> PartialEq for P<T> {
    #[inline(always)]
    fn eq(&self, o: &Self) -> bool {
        self.0 == o.0
    }
}
impl<T> std::ops::Deref for P<T> {
    type Target = T;
    #[inline(always)]
    fn deref(&self) -> &T {
        unsafe { &*self.0.as_ptr() }
    }
}
impl<T: 'static> P<T> {
    /// For a write to a field: `p.m().x = v`.
    #[inline(always)]
    pub fn m(&self) -> &'static mut T {
        unsafe { &mut *self.0.as_ptr() }
    }
    #[inline(always)]
    pub fn addr(self) -> usize {
        self.0.as_ptr() as usize
    }
    /// A field that this object does not have (`rt::unset`).
    #[inline(always)]
    pub fn is_unset(self) -> bool {
        self.addr() == dead() as usize
    }
    /// Marked, but not what it refers to.
    pub fn mark_only(self) {
        unsafe { (*((self.0.as_ptr() as *mut u8).sub(HEAD) as *mut Head)).mark = 1 }
    }
    pub fn is_marked(self) -> bool {
        unsafe { (*((self.0.as_ptr() as *mut u8).sub(HEAD) as *mut Head)).mark == 1 }
    }
}
impl<T: Obj> Val for P<T> {
    fn gone(self, _: bool) -> bool {
        self.is_unset()
    }
    #[inline]
    fn mark(self) {
        unsafe {
            let h = (self.0.as_ptr() as *mut u8).sub(HEAD) as *mut Head;
            if (*h).mark == 0 {
                (*h).mark = 1;
                heap().stack.push(h);
            }
        }
    }
    fn to_json(self, out: &mut String) {
        if self.is_unset() { out.push_str("null") } else { self.json(out) }
    }
    fn from_json(j: &J) -> Self {
        // (a field that another member of the union has)
        if let J::Miss = j { Self::unset() } else { new(T::read(j)) }
    }
    fn deep(self) -> Self {
        if self.is_unset() { self } else { new(self.copy()) }
    }
    #[inline(always)]
    fn unset() -> Self {
        P(unsafe { NonNull::new_unchecked(dead().cast()) })
    }
}

/// A variable that a closure shares with its maker and one of them writes.
pub struct Var<T> {
    pub val: T,
}
impl<T: Val> Obj for Var<T> {
    fn trace(&self) {
        self.val.mark()
    }
    fn json(&self, out: &mut String) {
        self.val.to_json(out)
    }
    fn read(j: &J) -> Self {
        Var { val: T::from_json(j) }
    }
    fn copy(&self) -> Self {
        Var { val: self.val }
    }
}
/// A number that was left out where it was read: no number, and left out again.
const MISSING: u64 = 0x7ff8_dead_0000_0002;
impl Val for f64 {
    fn gone(self, _: bool) -> bool { self.to_bits() == MISSING }
    #[inline(always)]
    fn unset() -> f64 { f64::from_bits(MISSING) }
    #[inline(always)]
    fn mark(self) {}
    fn to_json(self, out: &mut String) {
        if self == 0.0 && self.is_sign_negative() { out.push_str("\"\\u0001-0\"") } else if self.is_finite() { out.push_str(&super::num::to_text(self)) } else if self.is_nan() { out.push_str("\"\\u0001NaN\"") } else { out.push_str(if self > 0.0 { "\"\\u0001Inf\"" } else { "\"\\u0001-Inf\"" }) }
    }
    fn from_json(j: &J) -> Self {
        match j { J::Num(n) => *n, J::Str(s) if s == "\u{1}Inf" => f64::INFINITY, J::Str(s) if s == "\u{1}-Inf" => f64::NEG_INFINITY, J::Str(s) if s == "\u{1}-0" => -0.0, J::Str(s) if s == "\u{1}NaN" => f64::NAN, J::Miss => f64::from_bits(MISSING), _ => panic!("a number was expected, not {j:?}") }
    }
    fn deep(self) -> Self { self }
}
impl Val for i64 {
    #[inline(always)]
    fn unset() -> i64 { 0 }
    #[inline(always)]
    fn mark(self) {}
    fn to_json(self, out: &mut String) { (self as f64).to_json(out) }
    fn from_json(j: &J) -> Self { f64::from_json(j) as i64 }
    fn deep(self) -> Self { self }
}
impl Val for bool {
    #[inline(always)]
    fn unset() -> bool { false }
    #[inline(always)]
    fn mark(self) {}
    fn to_json(self, out: &mut String) { out.push_str(if self { "true" } else { "false" }) }
    fn from_json(j: &J) -> Self { matches!(j, J::Bool(true)) }
    fn deep(self) -> Self { self }
}
impl Val for () {
    fn unset() {}
    #[inline(always)]
    fn mark(self) {}
    fn to_json(self, out: &mut String) { out.push_str("null") }
    fn from_json(_: &J) -> Self {}
    fn deep(self) -> Self {}
}
impl<T: Val> Val for Option<T> {
    fn gone(self, null: bool) -> bool {
        !null && self.is_none()
    }
    #[inline(always)]
    fn unset() -> Self { None }
    #[inline]
    fn mark(self) {
        if let Some(v) = self {
            v.mark()
        }
    }
    fn to_json(self, out: &mut String) {
        match self { Some(v) => v.to_json(out), None => out.push_str("null") }
    }
    fn from_json(j: &J) -> Self {
        if matches!(j, J::Null | J::Miss) { None } else { Some(T::from_json(j)) }
    }
    fn deep(self) -> Self { self.map(|v| v.deep()) }
}
/// What a closure holds.
macro_rules! tuple { ($($n:ident $i:tt),*) => { impl<$($n: Val),*> Obj for ($($n,)*) { fn trace(&self) { $(self.$i.mark();)* } fn json(&self, _: &mut String) {} fn read(_: &J) -> Self { unreachable!() } fn copy(&self) -> Self { *self } } } }
tuple!(A 0);
tuple!(A 0, B 1);
tuple!(A 0, B 1, C 2);
tuple!(A 0, B 1, C 2, D 3);
tuple!(A 0, B 1, C 2, D 3, E 4);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5, G 6);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5, G 6, H 7);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5, G 6, H 7, I 8);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5, G 6, H 7, I 8, J1 9);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5, G 6, H 7, I 8, J1 9, K 10);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5, G 6, H 7, I 8, J1 9, K 10, L 11);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5, G 6, H 7, I 8, J1 9, K 10, L 11, M 12);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5, G 6, H 7, I 8, J1 9, K 10, L 11, M 12, N 13);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5, G 6, H 7, I 8, J1 9, K 10, L 11, M 12, N 13, O 14);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5, G 6, H 7, I 8, J1 9, K 10, L 11, M 12, N 13, O 14, P1 15);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5, G 6, H 7, I 8, J1 9, K 10, L 11, M 12, N 13, O 14, P1 15, Q 16);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5, G 6, H 7, I 8, J1 9, K 10, L 11, M 12, N 13, O 14, P1 15, Q 16, R 17);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5, G 6, H 7, I 8, J1 9, K 10, L 11, M 12, N 13, O 14, P1 15, Q 16, R 17, S 18);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5, G 6, H 7, I 8, J1 9, K 10, L 11, M 12, N 13, O 14, P1 15, Q 16, R 17, S 18, T 19);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5, G 6, H 7, I 8, J1 9, K 10, L 11, M 12, N 13, O 14, P1 15, Q 16, R 17, S 18, T 19, U 20);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5, G 6, H 7, I 8, J1 9, K 10, L 11, M 12, N 13, O 14, P1 15, Q 16, R 17, S 18, T 19, U 20, W 21);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5, G 6, H 7, I 8, J1 9, K 10, L 11, M 12, N 13, O 14, P1 15, Q 16, R 17, S 18, T 19, U 20, W 21, X 22);
tuple!(A 0, B 1, C 2, D 3, E 4, F 5, G 6, H 7, I 8, J1 9, K 10, L 11, M 12, N 13, O 14, P1 15, Q 16, R 17, S 18, T 19, U 20, W 21, X 22, Y 23);

/// Any object, known by its address alone (the key of a WeakMap<object, …>).
#[derive(Clone, Copy, PartialEq)]
pub struct Ref(pub P<()>);
impl Ref {
    pub fn of<T>(p: P<T>) -> Ref {
        Ref(P(p.0.cast()))
    }
}
impl Val for Ref {
    fn unset() -> Self {
        Ref(P::unset())
    }
    fn mark(self) {
        self.0.mark()
    }
    fn to_json(self, out: &mut String) {
        out.push_str("null")
    }
    fn from_json(_: &J) -> Self {
        unreachable!()
    }
    fn deep(self) -> Self {
        self
    }
}
