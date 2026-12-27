//! The few regular expressions of the rules: ^ $ \b \d \w . (a|b) groups, * + ?, matched by backtracking.
use super::*;

struct M<'a> {
    p: Vec<char>,
    t: Vec<char>,
    groups: Vec<(usize, usize)>,
    _l: std::marker::PhantomData<&'a ()>,
}
fn word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}
impl M<'_> {
    /// The end of the item that starts at `i`.
    fn item(&self, i: usize) -> usize {
        match self.p[i] {
            '\\' => i + 2,
            '(' => self.close(i) + 1,
            '[' => i + self.p[i..].iter().position(|c| *c == ']').unwrap() + 1,
            _ => i + 1,
        }
    }
    fn close(&self, i: usize) -> usize {
        let mut d = 0;
        let mut k = i;
        loop {
            match self.p[k] {
                '\\' => k += 1,
                '(' => d += 1,
                ')' => {
                    d -= 1;
                    if d == 0 {
                        return k;
                    }
                }
                _ => {}
            }
            k += 1;
        }
    }
    fn one(&self, i: usize, c: char) -> bool {
        match self.p[i] {
            '\\' => match self.p[i + 1] {
                'd' => c.is_ascii_digit(),
                'w' => word(c),
                's' => c.is_whitespace(),
                q => q == c,
            },
            '.' => true,
            '[' => {
                let e = self.item(i) - 1;
                let mut k = i + 1;
                let not = self.p[k] == '^';
                if not {
                    k += 1
                }
                let mut hit = false;
                while k < e {
                    if k + 2 < e && self.p[k + 1] == '-' {
                        hit |= self.p[k] <= c && c <= self.p[k + 2];
                        k += 3
                    } else {
                        hit |= self.p[k] == c;
                        k += 1
                    }
                }
                hit != not
            }
            q => q == c,
        }
    }
    /// Matches p[i..e] at `at`, then what comes after (`then`).
    fn seq(&mut self, i: usize, e: usize, at: usize, then: &mut dyn FnMut(&mut Self, usize) -> bool) -> bool {
        // alternatives of this level
        let mut k = i;
        while k < e {
            if self.p[k] == '|' {
                return self.seq(i, k, at, then) || self.seq(k + 1, e, at, then);
            }
            k = self.item(k);
        }
        if i == e {
            return then(self, at);
        }
        let n = self.item(i);
        if self.p[i] == '^' {
            return at == 0 && self.seq(n, e, at, then);
        }
        if self.p[i] == '$' {
            return at == self.t.len() && self.seq(n, e, at, then);
        }
        if self.p[i] == '\\' && self.p[i + 1] == 'b' {
            let a = at > 0 && word(self.t[at - 1]);
            let b = at < self.t.len() && word(self.t[at]);
            return a != b && self.seq(n, e, at, then);
        }
        let q = if n < e { self.p[n] } else { ' ' };
        let (min, max, next) = match q {
            '*' => (0, usize::MAX, n + 1),
            '+' => (1, usize::MAX, n + 1),
            '?' => (0, 1, n + 1),
            _ => (1, 1, n),
        };
        if self.p[i] == '(' {
            assert!((min, max) == (1, 1), "a repeated group");
            let g = self.p[..i].iter().filter(|c| **c == '(').count();
            return self.seq(i + 1, n - 1, at, &mut |m, end| {
                while m.groups.len() <= g {
                    m.groups.push((0, 0))
                }
                m.groups[g] = (at, end);
                m.seq(next, e, end, then)
            });
        }
        let mut c = 0;
        while c < max && at + c < self.t.len() && self.one(i, self.t[at + c]) {
            c += 1
        }
        while c >= min {
            if self.seq(next, e, at + c, then) {
                return true;
            }
            if c == 0 {
                break;
            }
            c -= 1
        }
        false
    }
}
/// The place of the first match from `from` on, and its groups.
fn find(re: Str, t: &[char], from: usize) -> Option<(usize, usize, Vec<(usize, usize)>)> {
    let l = &re.0.s;
    let p: Vec<char> = l[1..l.rfind('/').unwrap()].chars().collect();
    for at in from..=t.len() {
        let mut m = M { p: p.clone(), t: t.to_vec(), groups: Vec::new(), _l: Default::default() };
        let n = m.p.len();
        let mut end = 0;
        if m.seq(0, n, at, &mut |_, e| {
            end = e;
            true
        }) {
            return Some((at, end, m.groups));
        }
    }
    None
}
fn cut(t: &[char], a: usize, b: usize) -> Str {
    s(&t[a..b].iter().collect::<String>())
}
#[allow(static_mut_refs)]
pub fn test(re: Str, t: Str) -> bool {
    // (the same few texts are asked about over and over)
    static mut KNOWN: Option<std::collections::HashMap<(usize, usize), bool>> = None;
    let known = unsafe { KNOWN.get_or_insert_with(Default::default) };
    if known.len() > 1 << 16 {
        known.clear()
    }
    *known.entry((re.0 as *const _ as usize, t.0 as *const _ as usize)).or_insert_with(|| find(re, &t.0.s.chars().collect::<Vec<_>>(), 0).is_some())
}
pub fn exec(re: Str, t: Str) -> Option<Arr<Str>> {
    let c: Vec<char> = t.0.s.chars().collect();
    find(re, &c, 0).map(|(a, b, g)| Arr::of(std::iter::once((a, b)).chain(g).map(|(a, b)| cut(&c, a, b)).collect()))
}
pub fn replace(re: Str, t: Str, mut f: impl FnMut(Str, Str) -> Str) -> Str {
    let all = re.0.s.ends_with("/g");
    let c: Vec<char> = t.0.s.chars().collect();
    let mut out = String::new();
    let mut at = 0;
    while let Some((a, b, g)) = find(re, &c, at) {
        out.extend(&c[at..a]);
        out.push_str(&f(cut(&c, a, b), g.first().map_or(s(""), |x| cut(&c, x.0, x.1))).0.s);
        at = b;
        if !all || b == a {
            break;
        }
    }
    out.extend(&c[at..]);
    s(&out)
}
