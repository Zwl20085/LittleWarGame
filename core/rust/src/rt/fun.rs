//! Function values: the code and what it holds of its maker's variables.
use super::*;

macro_rules! fun {
    ($name:ident $new:ident $($a:ident)*) => {
        pub struct $name<$($a,)* R> { env: P<()>, mark: fn(P<()>), code: fn(P<()>, $($a),*) -> R }
        impl<$($a,)* R> Clone for $name<$($a,)* R> { #[inline(always)] fn clone(&self) -> Self { *self } }
        impl<$($a,)* R> Copy for $name<$($a,)* R> {}
        impl<$($a,)* R> PartialEq for $name<$($a,)* R> { fn eq(&self, o: &Self) -> bool { self.env == o.env && self.code as usize == o.code as usize } }
        impl<$($a,)* R> $name<$($a,)* R> {
            #[inline]
            pub fn new<E: Obj>(env: E, code: fn(P<E>, $($a),*) -> R) -> Self {
                fn mark<E: Obj>(p: P<()>) { P::<E>(p.0.cast()).mark() }
                $name { env: P(gc::new(env).0.cast()), mark: mark::<E>, code: unsafe { std::mem::transmute(code) } }
            }
            #[allow(non_snake_case)]
            #[inline(always)]
            pub fn call(self, $($a: $a),*) -> R { (self.code)(self.env, $($a),*) }
        }
        impl<$($a: 'static,)* R: 'static> Val for $name<$($a,)* R> {
            fn mark(self) { (self.mark)(self.env) }
            fn to_json(self, out: &mut String) { out.push_str("null") }
            fn from_json(_: &J) -> Self { panic!("a function in JSON") }
            fn deep(self) -> Self { self }
            fn unset() -> Self { fn none() { panic!("a function nobody has set") } $name { env: P::unset(), mark: |_| {}, code: unsafe { std::mem::transmute(none as fn()) } } }
        }
        impl<$($a: 'static,)* R: 'static> Past for $name<$($a,)* R> {}
    };
}
fun!(F0 new0);
fun!(F1 new1 A);
fun!(F2 new2 A B);
fun!(F3 new3 A B C);
fun!(F4 new4 A B C D);
fun!(F5 new5 A B C D E1);
fun!(F6 new6 A B C D E1 G);
fun!(F7 new7 A B C D E1 G H);
fun!(F8 new8 A B C D E1 G H I);
fun!(F9 new9 A B C D E1 G H I K);
fun!(F10 new10 A B C D E1 G H I K L);
fun!(F11 new11 A B C D E1 G H I K L M);
fun!(F12 new12 A B C D E1 G H I K L M N);
impl Obj for () {
    fn trace(&self) {}
    fn json(&self, _: &mut String) {}
    fn read(_: &J) -> Self {}
    fn copy(&self) -> Self {}
}
