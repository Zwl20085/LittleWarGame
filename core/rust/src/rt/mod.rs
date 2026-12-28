//! What the translated simulation stands on: JavaScript's values, with the same results bit for bit.
pub mod arr;
pub mod fun;
pub mod gc;
pub mod json;
pub mod map;
pub mod num;
pub mod re;
pub mod str;
pub use arr::*;
pub use fun::*;
pub use gc::{Obj, Ref, Val, Var, P};
pub use json::J;
pub use map::*;
pub use str::*;

/// The struct of a TypeScript shape, and what the collector and JSON must know of it.
#[macro_export]
macro_rules! shape {
    ($name:ident { $($f:ident $k:literal $null:literal : $t:ty),* $(,)? }) => {
        #[derive(Clone, Copy)]
        pub struct $name { $(pub $f: $t),* }
        impl Obj for $name {
            fn trace(&self) { $(self.$f.mark();)* }
            #[allow(unused_assignments, unused_mut, unused_variables)]
            fn json(&self, out: &mut String) {
                // (a tuple is a list)
                if [$($k),*].first() == Some(&"_0") {
                    let mut c = '[';
                    // (its last ones may be missing; one before them that is there is nothing says so)
                    let mut empty = 0;
                    $(if self.$f.gone($null) { empty += 1 } else {
                        for _ in 0..empty { out.push(c); c = ','; out.push_str("null"); }
                        empty = 0;
                        out.push(c); c = ','; self.$f.to_json(out);
                    })*
                    if c == '[' { out.push('[') }
                    return out.push(']');
                }
                let mut c = '{';
                $(if !self.$f.gone($null) { out.push(c); c = ','; out.push('"'); out.push_str($k); out.push_str("\":"); self.$f.to_json(out); })*
                if c == '{' { out.push('{') }
                out.push('}')
            }
            fn read(_j: &J) -> Self { $name { $($f: <$t as Val>::from_json(_j.get($k))),* } }
            fn blank() -> Self { $name { $($f: <$t as Val>::unset()),* } }
            fn copy(&self) -> Self { $name { $($f: self.$f.deep()),* } }
        }
    };
}
/// A field nobody has set: the shape has it for the sake of another member of a union.
#[inline(always)]
pub fn unset<T: Val>() -> T {
    T::unset()
}
/// The value of something the types know to be there.
pub trait There<T> {
    fn v(self) -> T;
}
impl<T> There<T> for Option<T> {
    #[inline(always)]
    #[track_caller]
    fn v(self) -> T {
        match self {
            Some(x) => x,
            None => panic!("null where the types promise a value"),
        }
    }
}
/// A module-level variable.
pub struct Slot<T>(pub std::mem::MaybeUninit<T>);
impl<T> Slot<T> {
    pub const fn uninit() -> Self {
        Slot(std::mem::MaybeUninit::uninit())
    }
}
#[macro_export]
macro_rules! g {
    ($($p:ident)::+) => { unsafe { *(*std::ptr::addr_of!($crate::gen::$($p)::+)).0.as_ptr() } };
}
#[macro_export]
macro_rules! set {
    ($($p:ident)::+, $v:expr) => { { let v = $v; unsafe { (*std::ptr::addr_of_mut!($crate::gen::$($p)::+)).0.as_mut_ptr().write(v) } } };
}
/// `for (const x of list)`: the list may grow meanwhile.
#[inline(always)]
pub fn each<T: Val>(a: Arr<T>) -> Each<T> {
    Each { a, i: 0 }
}
pub struct Each<T> {
    a: Arr<T>,
    i: usize,
}
impl<T: Val> Iterator for Each<T> {
    type Item = T;
    #[inline(always)]
    fn next(&mut self) -> Option<T> {
        let v = self.a.v();
        if self.i < v.len() {
            self.i += 1;
            Some(v[self.i - 1])
        } else {
            None
        }
    }
}
pub fn each_num<T: Num>(a: Tarr<T>) -> impl Iterator<Item = f64> {
    a.v().iter().map(|x| x.to())
}
/// Array.from({ length: n }, f)
pub fn count<T: Val>(n: f64, mut f: impl FnMut(Option<()>, f64) -> T) -> Arr<T> {
    Arr::of((0..n as usize).map(|i| f(None, i as f64)).collect())
}

/// Prints a line in the host, for looking for a difference.
pub fn say(t: &str) {
    #[cfg(target_arch = "wasm32")]
    {
        #[link(wasm_import_module = "m")]
        extern "C" {
            fn say(p: *const u8, n: usize);
        }
        unsafe { say(t.as_ptr(), t.len()) }
    }
    #[cfg(not(target_arch = "wasm32"))]
    println!("{t}");
}
