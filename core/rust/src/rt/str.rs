//! Strings: every distinct text exists once, so that comparing two is comparing two addresses.
use super::*;
use std::collections::HashMap;

/// Interned text. (Never freed: the texts of a war are keys and names, a bounded set; free text goes to the log.)
#[derive(Clone, Copy)]
pub struct Str(pub &'static Text);
pub struct Text {
    pub s: String,
    /// The key as an array index, when it reads as one (JavaScript walks such keys first, in order).
    pub index: Option<u32>,
    pub hash: u32,
}
static mut TABLE: Option<HashMap<&'static str, Str>> = None;
#[allow(static_mut_refs)]
fn table() -> &'static mut HashMap<&'static str, Str> {
    unsafe { TABLE.get_or_insert_with(HashMap::new) }
}
pub fn s(t: &str) -> Str {
    if let Some(x) = table().get(t) {
        return *x;
    }
    let index = t.parse::<u32>().ok().filter(|n| n.to_string() == t && *n != u32::MAX);
    let text: &'static Text = Box::leak(Box::new(Text { s: t.to_string(), index, hash: (table().len() as u32).wrapping_mul(0x9e3779b1) }));
    table().insert(&text.s, Str(text));
    Str(text)
}
impl PartialEq for Str {
    #[inline(always)]
    fn eq(&self, o: &Str) -> bool {
        std::ptr::eq(self.0, o.0)
    }
}
impl std::fmt::Display for Str {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0.s)
    }
}
impl std::fmt::Debug for Str {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?}", self.0.s)
    }
}
impl Val for Str {
    fn gone(self, _: bool) -> bool {
        self == Self::unset()
    }
    fn unset() -> Self {
        static NO: Text = Text { s: String::new(), index: None, hash: 0 };
        Str(&NO)
    }
    #[inline(always)]
    fn mark(self) {}
    fn to_json(self, out: &mut String) {
        json::quote(&self.0.s, out)
    }
    fn from_json(j: &J) -> Self {
        match j {
            J::Str(t) => s(t),
            J::Miss => Self::unset(),
            _ => panic!("a text was expected, not {j:?}"),
        }
    }
    fn deep(self) -> Self {
        self
    }
}
impl Str {
    pub fn len(self) -> f64 {
        self.0.s.encode_utf16().count() as f64
    }
    pub fn count(self) -> i64 {
        self.len() as i64
    }
    pub fn truthy(self) -> bool {
        !self.0.s.is_empty()
    }
    pub fn starts_with(self, o: Str) -> bool {
        self.0.s.starts_with(&o.0.s)
    }
    pub fn ends_with(self, o: Str) -> bool {
        self.0.s.ends_with(&o.0.s)
    }
    pub fn includes(self, o: Str) -> bool {
        self.0.s.contains(&o.0.s)
    }
    pub fn index_of(self, o: Str) -> f64 {
        self.0.s.find(&*o.0.s).map_or(-1.0, |i| self.0.s[..i].chars().count() as f64)
    }
    pub fn slice(self, a: f64, b: Option<f64>) -> Str {
        let c: Vec<char> = self.0.s.chars().collect();
        let (a, b) = range(c.len(), a, b);
        s(&c[a..b.max(a)].iter().collect::<String>())
    }
    pub fn split(self, by: Str) -> Arr<Str> {
        Arr::of(self.0.s.split(&by.0.s).map(s).collect())
    }
    pub fn code_at(self, i: f64) -> f64 {
        if i < 0.0 {
            return f64::NAN;
        }
        self.0.s.encode_utf16().nth(i as usize).map_or(f64::NAN, |c| c as f64)
    }
    pub fn pad_start(self, n: f64, by: Str) -> Str {
        // (`by` is one character: the compiler looks after that)
        let has = self.0.s.encode_utf16().count();
        s(&(by.0.s.repeat((n as usize).saturating_sub(has)) + &self.0.s))
    }
    pub fn char_at(self, i: f64) -> Str {
        self.slice(i, Some(i + 1.0))
    }
    pub fn replace_once(self, a: Str, b: Str) -> Str {
        s(&self.0.s.replacen(&a.0.s, &b.0.s, 1))
    }
    pub fn upper(self) -> Str {
        s(&self.0.s.to_uppercase())
    }
    pub fn cat(self, o: Str) -> Str {
        s(&format!("{self}{o}"))
    }
    /// `<` on texts, and localeCompare for the plain ones the rules use.
    pub fn cmp(self, o: Str) -> std::cmp::Ordering {
        self.0.s.cmp(&o.0.s)
    }
    /// localeCompare: letters before case, as ICU's root collation has it for plain ASCII.
    pub fn locale(self, o: Str) -> f64 {
        let key = |t: &str| -> Vec<(u8, u8)> { t.bytes().map(|b| (if b.is_ascii_alphabetic() { 200 + (b.to_ascii_lowercase() - b'a') } else if b.is_ascii_digit() { 100 + b - b'0' } else { b.min(99) }, b.is_ascii_uppercase() as u8)).collect() };
        let (a, b) = (key(&self.0.s), key(&o.0.s));
        let first = a.iter().map(|x| x.0).cmp(b.iter().map(|x| x.0));
        first.then_with(|| a.cmp(&b)) as i8 as f64
    }
}
/// An object, or a number / text / boolean.
#[derive(Clone, Copy)]
pub enum Mix<T> {
    O(T),
    N(f64),
    S(Str),
    B(bool),
}
impl<T: PartialEq> PartialEq for Mix<T> {
    fn eq(&self, o: &Self) -> bool {
        match (self, o) {
            (Mix::O(a), Mix::O(b)) => a == b,
            (Mix::N(a), Mix::N(b)) => a == b,
            (Mix::S(a), Mix::S(b)) => a == b,
            (Mix::B(a), Mix::B(b)) => a == b,
            _ => false,
        }
    }
}
impl<T: Copy> Mix<T> {
    pub fn o(self) -> T {
        if let Mix::O(x) = self { x } else { panic!("not an object") }
    }
    pub fn n(self) -> f64 {
        if let Mix::N(x) = self { x } else { panic!("not a number") }
    }
    pub fn s(self) -> Str {
        if let Mix::S(x) = self { x } else { panic!("not a text") }
    }
    pub fn b(self) -> bool {
        if let Mix::B(x) = self { x } else { panic!("not a boolean") }
    }
    pub fn truthy(self) -> bool {
        match self {
            Mix::O(_) => true,
            Mix::N(x) => num::truthy(x),
            Mix::S(x) => x.truthy(),
            Mix::B(x) => x,
        }
    }
    pub fn kind(self) -> Str {
        s(match self {
            Mix::O(_) => "object",
            Mix::N(_) => "number",
            Mix::S(_) => "string",
            Mix::B(_) => "boolean",
        })
    }
}
impl<T: Val> Val for Mix<T> {
    fn unset() -> Self {
        Mix::N(0.0)
    }
    fn mark(self) {
        if let Mix::O(x) = self {
            x.mark()
        }
    }
    fn to_json(self, out: &mut String) {
        match self {
            Mix::O(x) => x.to_json(out),
            Mix::N(x) => x.to_json(out),
            Mix::S(x) => x.to_json(out),
            Mix::B(x) => x.to_json(out),
        }
    }
    fn from_json(j: &J) -> Self {
        match j {
            J::Num(x) => Mix::N(*x),
            J::Str(x) => Mix::S(s(x)),
            J::Bool(x) => Mix::B(*x),
            _ => Mix::O(T::from_json(j)),
        }
    }
    fn deep(self) -> Self {
        if let Mix::O(x) = self { Mix::O(x.deep()) } else { self }
    }
}
impl<T: Copy + 'static> Past for Mix<T> {}

/// `number | string`
#[derive(Clone, Copy, Debug)]
pub enum Any {
    N(f64),
    S(Str),
    B(bool),
}
impl PartialEq for Any {
    fn eq(&self, o: &Any) -> bool {
        match (self, o) {
            (Any::N(a), Any::N(b)) => a == b,
            (Any::S(a), Any::S(b)) => a == b,
            (Any::B(a), Any::B(b)) => a == b,
            _ => false,
        }
    }
}
impl std::fmt::Display for Any {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Any::N(x) => f.write_str(&num::to_text(*x)),
            Any::S(x) => write!(f, "{x}"),
            Any::B(x) => write!(f, "{x}"),
        }
    }
}
impl Any {
    pub fn n(self) -> f64 {
        if let Any::N(x) = self { x } else { panic!("not a number: {self:?}") }
    }
    pub fn s(self) -> Str {
        if let Any::S(x) = self { x } else { panic!("not a text: {self:?}") }
    }
    pub fn b(self) -> bool {
        if let Any::B(x) = self { x } else { panic!("not a boolean: {self:?}") }
    }
    pub fn truthy(self) -> bool {
        match self {
            Any::N(x) => num::truthy(x),
            Any::S(x) => x.truthy(),
            Any::B(x) => x,
        }
    }
    pub fn kind(self) -> Str {
        s(match self {
            Any::N(_) => "number",
            Any::S(_) => "string",
            Any::B(_) => "boolean",
        })
    }
}
impl Val for Any {
    fn unset() -> Self {
        Any::N(0.0)
    }
    fn mark(self) {}
    fn to_json(self, out: &mut String) {
        match self {
            Any::N(x) => x.to_json(out),
            Any::S(x) => x.to_json(out),
            Any::B(x) => x.to_json(out),
        }
    }
    fn from_json(j: &J) -> Self {
        match j {
            J::Str(_) => Any::S(Str::from_json(j)),
            J::Bool(b) => Any::B(*b),
            _ => Any::N(f64::from_json(j)),
        }
    }
    fn deep(self) -> Self {
        self
    }
}
