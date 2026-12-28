//! Map, Set, WeakMap (all walked in the order of insertion) and the plain objects used as tables.
use super::*;

pub trait Key: Val {
    fn hash(self) -> u32;
    fn same(self, o: Self) -> bool;
    /// For a WeakMap: is the key still held by somebody?
    fn alive(self) -> bool {
        true
    }
}
#[inline(always)]
fn mix(x: u64) -> u32 {
    // (a whole number has its bits at the top of an f64: they must come down before the product, whose low bits they never reach)
    let x = x ^ x >> 32;
    (x.wrapping_mul(0x9e3779b97f4a7c15) >> 32) as u32
}
impl Key for f64 {
    #[inline(always)]
    fn hash(self) -> u32 {
        mix((self + 0.0).to_bits())
    }
    #[inline(always)]
    fn same(self, o: f64) -> bool {
        self == o || self != self && o != o
    }
}
impl Key for Str {
    #[inline(always)]
    fn hash(self) -> u32 {
        self.0.hash
    }
    #[inline(always)]
    fn same(self, o: Str) -> bool {
        self == o
    }
}
impl<T: Obj> Key for P<T> {
    #[inline(always)]
    fn hash(self) -> u32 {
        mix(self.addr() as u64 >> 4)
    }
    #[inline(always)]
    fn same(self, o: P<T>) -> bool {
        self == o
    }
    fn alive(self) -> bool {
        self.is_marked()
    }
}
impl Key for Ref {
    fn hash(self) -> u32 {
        self.0.hash()
    }
    fn same(self, o: Ref) -> bool {
        self == o
    }
    fn alive(self) -> bool {
        self.0.alive()
    }
}
impl<K: Key> Key for Option<K> {
    fn hash(self) -> u32 {
        self.map_or(7, |k| k.hash())
    }
    fn same(self, o: Self) -> bool {
        match (self, o) {
            (Some(a), Some(b)) => a.same(b),
            (None, None) => true,
            _ => false,
        }
    }
}
impl Key for Any {
    fn hash(self) -> u32 {
        match self {
            Any::N(x) => x.hash(),
            Any::S(x) => x.hash(),
            Any::B(x) => x as u32,
        }
    }
    fn same(self, o: Any) -> bool {
        self == o
    }
}

const NONE: u32 = u32::MAX;
pub struct Table<K, V> {
    /// In the order of insertion; a deleted entry leaves a hole until the next growth.
    e: Vec<Option<(K, V)>>,
    /// Open addressing: the place in `e`, NONE = free, NONE - 1 = deleted.
    slots: Vec<u32>,
    n: usize,
    used: usize,
    /// How often the holes were closed: a walk that meets it finds its place again by counting.
    epoch: u32,
}
pub type Map<K, V> = P<Table<K, V>>;
pub type Set<K> = P<Table<K, ()>>;
impl<K: Key, V: Val> Obj for Table<K, V> {
    fn trace(&self) {
        for (k, v) in self.e.iter().flatten() {
            k.mark();
            v.mark();
        }
    }
    fn json(&self, out: &mut String) {
        // (told apart from a list: wire.ts)
        out.push_str(if std::mem::size_of::<V>() == 0 { "{\"\\u0001s\":[" } else { "{\"\\u0001m\":[" });
        let mut first = true;
        for (k, v) in self.e.iter().flatten() {
            if !first {
                out.push(',')
            }
            first = false;
            if std::mem::size_of::<V>() == 0 {
                k.to_json(out)
            } else {
                out.push('[');
                k.to_json(out);
                out.push(',');
                v.to_json(out);
                out.push(']')
            }
        }
        out.push_str("]}")
    }
    fn read(j: &J) -> Self {
        let mut t = Table::empty();
        let j = if let J::Obj(v) = j { v.first().map_or(j, |x| &x.1) } else { j };
        if let J::Arr(v) = j {
            for x in v {
                match x {
                    J::Arr(p) if std::mem::size_of::<V>() != 0 => t.set(K::from_json(&p[0]), V::from_json(&p[1])),
                    _ => t.set(K::from_json(x), V::from_json(&J::Null)),
                }
            }
        }
        t
    }
    fn copy(&self) -> Self {
        let mut t = Table::empty();
        for (k, v) in self.e.iter().flatten() {
            t.set(k.deep(), v.deep())
        }
        t
    }
}
impl<K: Key, V: Val> Table<K, V> {
    pub fn empty() -> Self {
        Table { e: Vec::new(), slots: Vec::new(), n: 0, used: 0, epoch: 0 }
    }
    #[inline]
    fn find(&self, k: K) -> Option<(usize, usize)> {
        if self.n == 0 {
            return None;
        }
        let mask = self.slots.len() - 1;
        let mut at = k.hash() as usize & mask;
        loop {
            let s = self.slots[at];
            if s == NONE {
                return None;
            }
            if s != NONE - 1 {
                if let Some((q, _)) = &self.e[s as usize] {
                    if q.same(k) {
                        return Some((at, s as usize));
                    }
                }
            }
            at = (at + 1) & mask;
        }
    }
    fn rebuild(&mut self) {
        if self.e.len() != self.n {
            self.e.retain(|x| x.is_some());
            self.epoch += 1;
        }
        let size = (self.n * 2 + 8).next_power_of_two();
        self.slots.clear();
        self.slots.resize(size, NONE);
        for (i, x) in self.e.iter().enumerate() {
            let mut at = x.as_ref().unwrap().0.hash() as usize & (size - 1);
            while self.slots[at] != NONE {
                at = (at + 1) & (size - 1)
            }
            self.slots[at] = i as u32;
        }
        self.used = self.n;
    }
    pub fn set(&mut self, k: K, v: V) {
        if let Some((_, i)) = self.find(k) {
            self.e[i] = Some((self.e[i].as_ref().unwrap().0, v));
            return;
        }
        if (self.used + 1) * 4 > self.slots.len() * 3 || self.e.len() > 32 && self.e.len() > 2 * self.n {
            self.rebuild()
        }
        let mask = self.slots.len() - 1;
        let mut at = k.hash() as usize & mask;
        while self.slots[at] != NONE {
            at = (at + 1) & mask
        }
        self.slots[at] = self.e.len() as u32;
        self.e.push(Some((k, v)));
        self.n += 1;
        self.used += 1;
    }
    fn remove(&mut self, k: K) -> bool {
        match self.find(k) {
            None => false,
            Some((at, i)) => {
                self.slots[at] = NONE - 1;
                self.e[i] = None;
                self.n -= 1;
                true
            }
        }
    }
}
/// A walk over a map that may change meanwhile, as JavaScript allows.
pub struct Walk<K, V> {
    of: P<Table<K, V>>,
    at: usize,
    seen: usize,
    epoch: u32,
}
impl<K: Key, V: Val> Iterator for Walk<K, V> {
    type Item = (K, V);
    #[inline]
    fn next(&mut self) -> Option<(K, V)> {
        let t = self.of.m();
        assert!(self.epoch == t.epoch, "a map was packed while it was walked");
        while self.at < t.e.len() {
            let x = t.e[self.at];
            self.at += 1;
            if x.is_some() {
                self.seen += 1;
                return x;
            }
        }
        None
    }
}
impl<K: Key, V: Val> P<Table<K, V>> {
    pub fn empty() -> Self {
        gc::new(Table::empty())
    }
    pub fn from_iter(it: impl Iterator<Item = (K, V)>) -> Self {
        let m = Self::empty();
        for (k, v) in it {
            m.m().set(k, v)
        }
        m
    }
    #[inline]
    pub fn get(self, k: K) -> Option<V> {
        self.find(k).map(|(_, i)| self.e[i].unwrap().1)
    }
    #[inline]
    pub fn has(self, k: K) -> bool {
        self.find(k).is_some()
    }
    pub fn set(self, k: K, v: V) -> Self {
        self.m().set(k, v);
        self
    }
    pub fn delete(self, k: K) -> bool {
        self.m().remove(k)
    }
    pub fn clear(self) {
        let t = self.m();
        t.e.clear();
        t.slots.fill(NONE);
        t.n = 0;
        t.used = 0;
    }
    #[inline(always)]
    pub fn size(self) -> f64 {
        self.n as f64
    }
    #[inline(always)]
    pub fn count(self) -> i64 {
        self.n as i64
    }
    #[inline]
    pub fn walk(self) -> Walk<K, V> {
        Walk { of: self, at: 0, seen: 0, epoch: self.epoch }
    }
    pub fn keys(self) -> Arr<K> {
        Arr::of(self.walk().map(|x| x.0).collect())
    }
    pub fn values(self) -> Arr<V> {
        Arr::of(self.walk().map(|x| x.1).collect())
    }
    pub fn for_each<R>(self, mut f: impl FnMut(V, K) -> R) {
        for (k, v) in self.walk() {
            f(v, k);
        }
    }
}
impl<K: Key> P<Table<K, ()>> {
    pub fn add(self, k: K) -> Self {
        if !self.has(k) {
            self.m().set(k, ())
        }
        self
    }
    pub fn of_arr(a: Arr<K>) -> Self {
        Self::from_iter(a.v().clone().into_iter().map(|k| (k, ())))
    }
}

impl<K: Key, V: Val> gc::Weak for P<Table<K, V>> {
    fn hold(&self) {
        self.mark_only();
        for (k, v) in self.e.iter().flatten() {
            if k.alive() {
                v.mark()
            }
        }
    }
    fn forget(&self) {
        let dead: Vec<K> = self.e.iter().flatten().filter(|x| !x.0.alive()).map(|x| x.0).collect();
        for k in dead {
            self.delete(k);
        }
    }
}

/// A plain object as a table: keys that read as an array index first, ascending, then the others as they came.
pub struct Fields<V> {
    pub t: Table<Str, V>,
}
pub type Dict<V> = P<Fields<V>>;
impl<V: Val> Obj for Fields<V> {
    fn trace(&self) {
        self.t.trace()
    }
    fn json(&self, out: &mut String) {
        out.push('{');
        for (i, (k, v)) in self.list().into_iter().enumerate() {
            if i > 0 {
                out.push(',')
            }
            k.to_json(out);
            out.push(':');
            v.to_json(out)
        }
        out.push('}')
    }
    fn read(j: &J) -> Self {
        let mut t = Table::empty();
        if let J::Obj(o) = j {
            for (k, v) in o {
                t.set(s(k), V::from_json(v))
            }
        }
        Fields { t }
    }
    fn copy(&self) -> Self {
        Fields { t: self.t.copy() }
    }
}
impl<V: Val> Fields<V> {
    fn list(&self) -> Vec<(Str, V)> {
        let mut v: Vec<(Str, V)> = self.t.e.iter().flatten().copied().collect();
        if v.iter().any(|x| x.0 .0.index.is_some()) {
            v.sort_by_key(|x| x.0 .0.index.map_or(u64::MAX, |i| i as u64))
        }
        v
    }
}
/// What a table may be asked with.
pub trait Name {
    fn name(self) -> Str;
}
impl Name for Str {
    #[inline(always)]
    fn name(self) -> Str {
        self
    }
}
impl Name for f64 {
    #[allow(static_mut_refs)]
    fn name(self) -> Str {
        // (ids: each has its text made once)
        static mut SMALL: Vec<Option<Str>> = Vec::new();
        let k = self as usize;
        if k < 1 << 16 && k as f64 == self {
            let l = unsafe { &mut SMALL };
            if k >= l.len() {
                l.resize(k + 1024, None)
            }
            return *l[k].get_or_insert_with(|| s(&k.to_string()));
        }
        s(&num::to_text(self))
    }
}
impl Name for Any {
    fn name(self) -> Str {
        match self {
            Any::S(x) => x,
            x => s(&x.to_string()),
        }
    }
}
impl<V: Val> P<Fields<V>> {
    pub fn empty() -> Self {
        gc::new(Fields { t: Table::empty() })
    }
    pub fn get(self, k: impl Name) -> Option<V> {
        let k = k.name();
        self.t.find(k).map(|(_, i)| self.t.e[i].unwrap().1)
    }
    pub fn at(self, k: impl Name) -> V
    where
        V: Past,
    {
        self.get(k).unwrap_or_else(V::past)
    }
    pub fn has(self, k: impl Name) -> bool {
        self.t.find(k.name()).is_some()
    }
    pub fn set(self, k: impl Name, v: V) {
        self.m().t.set(k.name(), v)
    }
    pub fn delete(self, k: impl Name) -> bool {
        self.m().t.remove(k.name())
    }
    pub fn keys(self) -> Arr<Str> {
        Arr::of(self.list().into_iter().map(|x| x.0).collect())
    }
    pub fn values(self) -> Arr<V> {
        Arr::of(self.list().into_iter().map(|x| x.1).collect())
    }
    pub fn pairs(self) -> Vec<(Str, V)> {
        self.list()
    }
    /// `{ ...o }` into this one
    pub fn assign(self, o: Dict<V>) -> Self {
        for (k, v) in o.list() {
            self.set(k, v)
        }
        self
    }
    pub fn from_iter(it: impl Iterator<Item = (Str, V)>) -> Self {
        let d = Self::empty();
        for (k, v) in it {
            d.set(k, v)
        }
        d
    }
}
