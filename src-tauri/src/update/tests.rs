//! A signed release on a small server of this machine, and what the updater makes of it.
use super::*;
use ed25519_dalek::{pkcs8::EncodePublicKey, Signer, SigningKey};
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::net::TcpListener;
use std::sync::mpsc;

type Files = HashMap<String, (u16, Vec<u8>)>;

/// `make` gets the server's address. `/moved/x` sends on to what is stored under `->x`.
fn serve(make: impl FnOnce(&str) -> Files) -> String {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", l.local_addr().unwrap());
    let files = make(&base);
    std::thread::spawn(move || {
        for mut c in l.incoming().flatten() {
            let mut r = BufReader::new(c.try_clone().unwrap());
            let mut first = String::new();
            let _ = r.read_line(&mut first);
            let mut line = String::new();
            while r.read_line(&mut line).is_ok_and(|n| n > 2) {
                line.clear();
            }
            let path = first.split(' ').nth(1).unwrap_or("").to_string();
            let (code, body) = files.get(&path).cloned().unwrap_or((404, vec![]));
            let to = if code == 302 { format!("Location: {}\r\n", String::from_utf8_lossy(&body)) } else { String::new() };
            let _ = write!(c, "HTTP/1.1 {code} X\r\n{to}Content-Length: {}\r\nConnection: close\r\n\r\n", body.len());
            let _ = c.write_all(&body);
        }
    });
    base
}

struct Case {
    installed: bool,
    auto: bool,
    tag: &'static str,
    /// Changes the release before it is served (after it is signed).
    spoil: fn(&mut Files, &str),
}

const GOOD: Case = Case { installed: true, auto: true, tag: "v7.0.0", spoil: |_, _| {} };
const BODY: &[u8] = b"the installer of 7.0.0";

/// Runs one check; the end state, the states on the way, the updater and its folder.
fn run(name: &str, case: Case) -> (Status, Vec<State>, Updater, PathBuf) {
    let key = SigningKey::from_bytes(&[7; 32]);
    let public = B64.encode(key.verifying_key().to_public_key_der().unwrap());
    let base = serve(|base| {
        let v = &case.tag[1..];
        let manifest = format!(r#"{{"schema":1,"version":"{v}","minShell":"{v}","file":"game-{v}.zip","sha256":"{0}","size":{1},"installers":{{"setup":{{"name":"LittleWar-{v}-setup.exe","sha256":"{0}","size":{1}}}}}}}"#, hex(&Sha256::digest(BODY)), BODY.len());
        let sig = B64.encode(key.sign(manifest.as_bytes()).to_bytes());
        let names = [format!("game-{v}.json"), format!("game-{v}.json.sig"), format!("LittleWar-{v}-setup.exe")];
        let assets: Vec<String> = names.iter().map(|n| format!(r#"{{"name":"{n}","browser_download_url":"{base}/{n}"}}"#)).collect();
        let feed = format!(r#"{{"tag_name":"{}","assets":[{}]}}"#, case.tag, assets.join(","));
        let mut f: Files = [("/feed".to_string(), feed.into_bytes()), (format!("/{}", names[0]), manifest.into_bytes()), (format!("/{}", names[1]), sig.into_bytes()), (format!("/{}", names[2]), BODY.to_vec())].into_iter().map(|(k, b)| (k, (200, b))).collect();
        (case.spoil)(&mut f, base);
        f
    });
    let dir = std::env::temp_dir().join(format!("littlewar-update-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(dir.join("updates")).unwrap();
    fs::write(dir.join("updates/LittleWar-6.0.0-setup.exe"), b"done").unwrap();
    fs::write(dir.join("updates/LittleWar-7.0.0-setup.exe.part"), b"broken off").unwrap();
    let (tx, rx) = mpsc::channel();
    let u = Updater::with(dir.clone(), "6.3.2".into(), &format!("{base}/feed"), &public, case.installed, move |s| drop(tx.send(s.clone())));
    assert_eq!(fs::read_dir(dir.join("updates")).unwrap().count(), 0, "old installers and broken downloads go");
    if !case.auto {
        u.set_auto(false);
    }
    u.check();
    u.check(); // (once is enough)
    let mut way = vec![];
    loop {
        let s = rx.recv_timeout(Duration::from_secs(20)).expect("an end state");
        way.push(s.state);
        if !matches!(s.state, State::Checking | State::Downloading) {
            return (s, way, u, dir);
        }
    }
}

fn replace(f: &mut Files, path: &str, from: &str, to: &str) {
    let b = &mut f.get_mut(path).unwrap().1;
    *b = String::from_utf8(b.clone()).unwrap().replace(from, to).into_bytes();
}

#[test]
fn a_signed_release_is_fetched_and_kept_until_it_is_wanted() {
    let (s, way, u, dir) = run("good", GOOD);
    assert_eq!(s.state, State::Ready);
    assert_eq!(s.version.as_deref(), Some("7.0.0"));
    assert_eq!(s.release_url.as_deref(), Some("https://github.com/Zwl20085/LittleWarGame/releases/tag/v7.0.0"));
    assert_eq!(way.iter().filter(|s| **s == State::Checking).count(), 1);
    let file = dir.join("updates/LittleWar-7.0.0-setup.exe");
    assert_eq!(fs::read(&file).unwrap(), BODY);
    // Changed since: it does not run, and it goes.
    fs::write(&file, b"the installer of 6.6.6").unwrap();
    assert!(!u.install());
    assert_eq!(u.status().state, State::Error);
    assert!(!file.exists());
}

#[test]
fn a_release_that_is_not_newer_is_left_alone() {
    for tag in ["v6.3.2", "v6.3.1", "nightly", "v7.0"] {
        assert_eq!(run(tag, Case { tag, ..GOOD }).0.state, State::UpToDate, "{tag}");
    }
}

#[test]
fn nothing_is_kept_that_the_signature_does_not_cover() {
    let spoilt: [(&str, fn(&mut Files, &str)); 6] = [
        ("manifest", |f, _| replace(f, "/game-7.0.0.json", "\"schema\":1", "\"schema\":1 ")),
        ("signature", |f, _| f.get_mut("/game-7.0.0.json.sig").unwrap().1 = B64.encode([1; 64]).into_bytes()),
        ("installer", |f, _| replace(f, "/LittleWar-7.0.0-setup.exe", "7", "8")),
        ("long installer", |f, _| f.get_mut("/LittleWar-7.0.0-setup.exe").unwrap().1.push(0)),
        ("short installer", |f, _| f.get_mut("/LittleWar-7.0.0-setup.exe").unwrap().1.truncate(5)),
        // an old signed manifest under a new tag
        ("replay", |f, base| {
            replace(f, "/feed", "v7.0.0", "v8.0.0");
            replace(f, "/feed", &format!("\"game-7.0.0.json\",\"browser_download_url\":\"{base}"), &format!("\"game-8.0.0.json\",\"browser_download_url\":\"{base}"));
            replace(f, "/feed", "\"game-7.0.0.json.sig\"", "\"game-8.0.0.json.sig\"");
        }),
    ];
    for (name, spoil) in spoilt {
        let (s, _, _, dir) = run(name, Case { spoil, ..GOOD });
        assert_eq!(s.state, State::Error, "{name}");
        assert_eq!(fs::read_dir(dir.join("updates")).unwrap().count(), 0, "{name}");
    }
}

#[test]
fn a_download_may_be_sent_on_only_to_the_hosts_of_github() {
    let there = |f: &mut Files, base: &str| {
        let body = f.insert("/LittleWar-7.0.0-setup.exe".into(), (302, format!("{base}/store").into_bytes())).unwrap();
        f.insert("/store".into(), body);
    };
    assert_eq!(run("sent on", Case { spoil: there, ..GOOD }).0.state, State::Ready);
    let elsewhere = |f: &mut Files, _: &str| drop(f.insert("/LittleWar-7.0.0-setup.exe".into(), (302, b"https://evil.example/x.exe".to_vec())));
    assert_eq!(run("elsewhere", Case { spoil: elsewhere, ..GOOD }).0.state, State::Error);
    let u = |s: &str| Url::parse(s).unwrap();
    assert!(allowed(&u("https://github.com/a"), false) && allowed(&u("https://release-assets.githubusercontent.com/a?b"), false));
    for bad in ["http://github.com/a", "https://github.com:8443/a", "https://x@github.com/a", "https://github.com.evil.example/", "http://127.0.0.1/"] {
        assert!(!allowed(&u(bad), false), "{bad}");
    }
}

#[test]
fn it_waits_when_it_may_not_download_and_a_portable_copy_only_tells() {
    let (s, _, u, dir) = run("wait", Case { auto: false, ..GOOD });
    assert_eq!((s.state, s.auto_download), (State::Available, false));
    assert!(!u.install());
    assert!(!Updater::with(dir.clone(), "6.3.2".into(), "", "", true, |_| {}).status().auto_download, "the choice is kept");
    assert!(u.set_auto(true).auto_download);
    for _ in 0..200 {
        if u.status().state == State::Ready {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(u.status().state, State::Ready);
    assert_eq!(run("portable", Case { installed: false, ..GOOD }).0.state, State::Available);
    assert_eq!(run("unsigned", Case { spoil: |f, _| replace(f, "/feed", "game-7.0.0.json\"", "notes.txt\""), ..GOOD }).0.state, State::Available);
}

/// The key in the program is a key.
#[test]
fn the_key_is_an_ed25519_key() {
    assert!(VerifyingKey::from_public_key_der(&B64.decode(UPDATE_PUBLIC_KEY).unwrap()).is_ok());
}
