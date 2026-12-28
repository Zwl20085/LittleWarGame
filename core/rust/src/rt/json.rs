//! JSON in and out: how the rules, the set-up of a war and (for the checks) the state cross the border.
use super::*;

#[derive(Debug, Clone)]
pub enum J {
    Miss,
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<J>),
    Obj(Vec<(String, J)>),
}
/// The numbers of the typed arrays go beside the text, as they are: written ones here, read ones too.
static mut BESIDE: Vec<u8> = Vec::new();
#[allow(static_mut_refs)]
pub fn kept() -> &'static mut Vec<u8> {
    unsafe { &mut BESIDE }
}
pub fn keep(b: &[u8]) -> usize {
    let k = kept();
    k.resize(k.len().next_multiple_of(8), 0);
    let at = k.len();
    k.extend_from_slice(b);
    at
}
static MISS: J = J::Miss;
impl J {
    pub fn get(&self, k: &str) -> &J {
        match self {
            J::Obj(v) => v.iter().find(|(n, _)| n == k).map_or(&MISS, |(_, j)| j),
            J::Arr(v) => k.strip_prefix('_').and_then(|n| n.parse::<usize>().ok()).and_then(|n| v.get(n)).unwrap_or(&MISS),
            _ => &MISS,
        }
    }
    pub fn parse(s: &str) -> J {
        let b = s.as_bytes();
        let mut i = 0;
        value(b, &mut i)
    }
}
fn ws(b: &[u8], i: &mut usize) {
    while *i < b.len() && b[*i] <= b' ' {
        *i += 1;
    }
}
fn text(b: &[u8], i: &mut usize) -> String {
    *i += 1;
    let mut out = Vec::new();
    while b[*i] != b'"' {
        if b[*i] == b'\\' {
            *i += 1;
            match b[*i] {
                b'n' => out.push(b'\n'),
                b't' => out.push(b'\t'),
                b'r' => out.push(b'\r'),
                b'b' => out.push(8),
                b'f' => out.push(12),
                b'u' => {
                    let hex = |at: usize| u32::from_str_radix(std::str::from_utf8(&b[at..at + 4]).unwrap(), 16).unwrap();
                    let mut c = hex(*i + 1);
                    *i += 4;
                    if (0xd800..0xdc00).contains(&c) {
                        c = 0x10000 + ((c - 0xd800) << 10) + (hex(*i + 3) - 0xdc00);
                        *i += 6;
                    }
                    let mut buf = [0; 4];
                    out.extend_from_slice(char::from_u32(c).unwrap().encode_utf8(&mut buf).as_bytes());
                }
                c => out.push(c),
            }
        } else {
            out.push(b[*i]);
        }
        *i += 1;
    }
    *i += 1;
    String::from_utf8(out).unwrap()
}
fn value(b: &[u8], i: &mut usize) -> J {
    ws(b, i);
    match b[*i] {
        b'{' => {
            *i += 1;
            let mut v = Vec::new();
            loop {
                ws(b, i);
                match b[*i] {
                    b'}' => break,
                    b',' => *i += 1,
                    _ => {
                        let k = text(b, i);
                        ws(b, i);
                        *i += 1;
                        v.push((k, value(b, i)));
                    }
                }
            }
            *i += 1;
            J::Obj(v)
        }
        b'[' => {
            *i += 1;
            let mut v = Vec::new();
            loop {
                ws(b, i);
                match b[*i] {
                    b']' => break,
                    b',' => *i += 1,
                    _ => v.push(value(b, i)),
                }
            }
            *i += 1;
            J::Arr(v)
        }
        b'"' => J::Str(text(b, i)),
        b't' => {
            *i += 4;
            J::Bool(true)
        }
        b'f' => {
            *i += 5;
            J::Bool(false)
        }
        b'n' => {
            *i += 4;
            J::Null
        }
        _ => {
            let a = *i;
            while *i < b.len() && matches!(b[*i], b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9') {
                *i += 1;
            }
            J::Num(std::str::from_utf8(&b[a..*i]).unwrap().parse().unwrap())
        }
    }
}
pub fn quote(s: &str, out: &mut String) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            c if c < ' ' => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}
