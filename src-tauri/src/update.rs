//! The updater (docs/UPDATER.md): asks GitHub for the latest release, reads its signed manifest, downloads the
//! installer it names, checks it, and runs it when the player says so. Nothing runs that the manifest does not cover.
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ed25519_dalek::{pkcs8::DecodePublicKey, Signature, VerifyingKey};
use reqwest::{blocking::Client, redirect, Url};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

/// Ed25519 public key (base64 SPKI DER), printed by scripts/release/keygen.mjs; pack.mjs reads this line.
const UPDATE_PUBLIC_KEY: &str = "MCowBQYDK2VwAyEABtzQVf6yjdoPuLitgXYfDivKuoRSmi+iuqtzg8PrPd8=";
const FEED: &str = "https://api.github.com/repos/Zwl20085/LittleWarGame/releases/latest";
const RELEASE_PAGE: &str = "https://github.com/Zwl20085/LittleWarGame/releases/tag/v";
/// GitHub serves release files from github.com and sends the download on to one of the other two.
const HOSTS: [&str; 4] = ["api.github.com", "github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"];
const FEED_BYTES: u64 = 1 << 20;
const MANIFEST_BYTES: u64 = 64 << 10;
const SIG_BYTES: u64 = 1 << 10;
const INSTALLER_BYTES: u64 = 512 << 20;

type Res<T> = Result<T, String>;
fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum State {
    Idle,
    Checking,
    UpToDate,
    /// There is a newer release, and the player fetches it by hand (from its page).
    Available,
    Downloading,
    /// The installer is here and checked.
    Ready,
    Error,
}

/// What the page is told (src/update/shell.ts).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub state: State,
    pub version: Option<String>,
    pub progress: Option<f64>,
    pub auto_download: bool,
    pub release_url: Option<String>,
}

pub type Version = (u32, u32, u32);

/// Plain x.y.z.
fn version(s: &str) -> Option<Version> {
    let mut it = s.split('.').map(|p| if !p.is_empty() && p.len() <= 6 && p.bytes().all(|b| b.is_ascii_digit()) { p.parse().ok() } else { None });
    match (it.next()??, it.next()??, it.next()??, it.next()) {
        (a, b, c, None) => Some((a, b, c)),
        _ => None,
    }
}

// ---------------------------------------------------------------- release, manifest

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    browser_download_url: String,
}

impl Release {
    fn url(&self, name: &str) -> Option<&str> {
        self.assets.iter().find(|a| a.name == name).map(|a| a.browser_download_url.as_str())
    }
}

/// `game-<version>.json`. The other fields in it are for the Electron shells up to 6.3 (scripts/release/pack.mjs).
#[derive(Deserialize)]
struct Manifest {
    schema: u32,
    version: String,
    installers: Installers,
}

#[derive(Deserialize)]
struct Installers {
    setup: Installer,
}

#[derive(Clone, Debug, Deserialize)]
struct Installer {
    name: String,
    sha256: String,
    size: u64,
}

fn verify(data: &[u8], sig: &str, key: &str) -> Res<()> {
    let key = VerifyingKey::from_public_key_der(&B64.decode(key).map_err(text)?).map_err(text)?;
    let sig = Signature::from_slice(&B64.decode(sig.trim()).map_err(text)?).map_err(text)?;
    key.verify_strict(data, &sig).map_err(|_| "the manifest's signature is wrong".into())
}

/// The installer that a signed manifest names for version `v`.
fn read_manifest(data: &[u8], sig: &str, key: &str, v: &str) -> Res<Installer> {
    verify(data, sig, key)?;
    let m: Manifest = serde_json::from_slice(data).map_err(text)?;
    let i = m.installers.setup;
    // (an old manifest under a new tag is refused as well)
    if m.schema != 1 || m.version != v || i.name != format!("LittleWar-{v}-setup.exe") {
        return Err("the manifest is not this release's".into());
    }
    if i.size == 0 || i.size > INSTALLER_BYTES {
        return Err("the manifest's size is wrong".into());
    }
    Ok(i)
}

fn intact(file: &Path, want: &Installer) -> bool {
    let sum = || -> std::io::Result<String> {
        let mut h = Sha256::new();
        let mut f = File::open(file)?;
        let mut buf = vec![0; 1 << 20];
        loop {
            match f.read(&mut buf)? {
                0 => return Ok(hex(&h.finalize())),
                n => h.update(&buf[..n]),
            }
        }
    };
    fs::metadata(file).is_ok_and(|m| m.len() == want.size) && sum().is_ok_and(|s| s == want.sha256)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

// ---------------------------------------------------------------- network

/// https to GitHub, no credentials, no other port. `local`: the feed of a test, on this machine.
fn allowed(url: &Url, local: bool) -> bool {
    let plain = url.username().is_empty() && url.password().is_none();
    plain && ((local && url.host_str() == Some("127.0.0.1")) || (url.scheme() == "https" && url.port().is_none() && url.host_str().is_some_and(|h| HOSTS.contains(&h))))
}

struct Net {
    client: Client,
    local: bool,
}

impl Net {
    fn new(local: bool) -> Res<Net> {
        // (reqwest's blocking client counts the timeout for each read: only silence ends a download)
        let hops = redirect::Policy::custom(move |a| {
            if a.previous().len() > 5 || !allowed(a.url(), local) {
                a.error("redirect refused")
            } else {
                a.follow()
            }
        });
        let client = Client::builder().user_agent("LittleWar").redirect(hops).timeout(Duration::from_secs(30)).build().map_err(text)?;
        Ok(Net { client, local })
    }

    /// Feeds the body to `take`, never more than `max` bytes of it.
    fn get(&self, url: &str, max: u64, mut take: impl FnMut(&[u8]) -> Res<()>) -> Res<()> {
        let url = Url::parse(url).map_err(text)?;
        if !allowed(&url, self.local) {
            return Err(format!("{} is not a host of the updater", url.host_str().unwrap_or("?")));
        }
        let mut res = self.client.get(url).send().and_then(|r| r.error_for_status()).map_err(text)?;
        let mut buf = vec![0; 64 << 10];
        let mut got = 0;
        loop {
            let n = res.read(&mut buf).map_err(text)?;
            if n == 0 {
                return Ok(());
            }
            got += n as u64;
            if got > max {
                return Err("the answer is too long".into());
            }
            take(&buf[..n])?;
        }
    }

    fn bytes(&self, url: Option<&str>, max: u64) -> Res<Vec<u8>> {
        let mut out = Vec::new();
        self.get(url.ok_or("the release lacks a file")?, max, |b| {
            out.extend_from_slice(b);
            Ok(())
        })?;
        Ok(out)
    }
}

// ---------------------------------------------------------------- the updater

struct Inner {
    status: Status,
    checked: bool,
    /// Offered but not fetched (auto-download is off).
    waiting: Option<(Installer, String)>,
    ready: Option<(PathBuf, Installer)>,
}

struct Shared {
    /// `<app data>/updates` holds the installer until it has done its work.
    dir: PathBuf,
    settings: PathBuf,
    current: String,
    feed: String,
    key: String,
    /// Was this copy put here by the installer? A portable one only says that there is a newer version.
    installed: bool,
    tell: Box<dyn Fn(&Status) + Send + Sync>,
    inner: Mutex<Inner>,
}

pub struct Updater(Arc<Shared>);

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    auto_download: bool,
}

impl Updater {
    pub fn new(data: PathBuf, current: String, tell: impl Fn(&Status) + Send + Sync + 'static) -> Updater {
        let installed = std::env::current_exe().is_ok_and(|e| e.with_file_name("uninstall.exe").exists());
        Updater::with(data, current, FEED, UPDATE_PUBLIC_KEY, installed, tell)
    }

    fn with(data: PathBuf, current: String, feed: &str, key: &str, installed: bool, tell: impl Fn(&Status) + Send + Sync + 'static) -> Updater {
        let settings = data.join("updater.json");
        let auto = fs::read(&settings).ok().and_then(|b| serde_json::from_slice::<Settings>(&b).ok()).is_none_or(|s| s.auto_download);
        let status = Status { state: State::Idle, version: None, progress: None, auto_download: auto, release_url: None };
        let dir = data.join("updates");
        tidy(&dir, &current);
        let inner = Mutex::new(Inner { status, checked: false, waiting: None, ready: None });
        Updater(Arc::new(Shared { dir, settings, current, feed: feed.into(), key: key.into(), installed, tell: Box::new(tell), inner }))
    }

    pub fn status(&self) -> Status {
        self.0.lock().status.clone()
    }

    /// Once per start of the program.
    pub fn check(&self) {
        if !std::mem::replace(&mut self.0.lock().checked, true) {
            self.spawn(|s| s.check());
        }
    }

    pub fn set_auto(&self, on: bool) -> Status {
        if let Err(e) = serde_json::to_vec(&Settings { auto_download: on }).map_err(text).and_then(|b| fs::create_dir_all(self.0.dir.parent().unwrap()).and_then(|_| fs::write(&self.0.settings, b)).map_err(text)) {
            eprintln!("[updater] settings: {e}");
        }
        let waiting = {
            let mut g = self.0.lock();
            g.status.auto_download = on;
            if on { g.waiting.take() } else { None }
        };
        if let Some((want, url)) = waiting {
            self.spawn(move |s| s.fetch(want, &url));
        }
        self.status()
    }

    /// Runs the installer, once; true when it has started.
    pub fn install(&self) -> bool {
        let Some((file, want)) = self.0.lock().ready.take() else { return false };
        // (checked again: it has lain in a folder that others can write to)
        let run = if intact(&file, &want) { std::process::Command::new(&file).arg("/UPDATE").spawn().map_err(text) } else { Err("the installer has been changed".into()) };
        match run {
            Ok(_) => true,
            Err(e) => {
                let _ = fs::remove_file(&file);
                self.0.failed(e);
                false
            }
        }
    }

    fn spawn(&self, work: impl FnOnce(&Shared) -> Res<()> + Send + 'static) {
        let s = self.0.clone();
        std::thread::spawn(move || {
            if let Err(e) = work(&s) {
                s.failed(e);
            }
        });
    }
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn set(&self, state: State, progress: Option<f64>) {
        let s = {
            let mut g = self.lock();
            g.status.state = state;
            g.status.progress = progress;
            g.status.clone()
        };
        (self.tell)(&s);
    }

    fn failed(&self, e: String) {
        eprintln!("[updater] {e}");
        self.set(State::Error, None);
    }

    fn net(&self) -> Res<Net> {
        Net::new(self.feed != FEED)
    }

    fn check(&self) -> Res<()> {
        self.set(State::Checking, None);
        let net = self.net()?;
        let rel: Release = serde_json::from_slice(&net.bytes(Some(&self.feed), FEED_BYTES)?).map_err(text)?;
        let v = rel.tag_name.trim().trim_start_matches('v').to_string();
        if rel.draft || rel.prerelease || version(&v).is_none() || version(&v) <= version(&self.current) {
            self.set(State::UpToDate, None);
            return Ok(());
        }
        {
            let mut g = self.lock();
            g.status.version = Some(v.clone());
            g.status.release_url = Some(format!("{RELEASE_PAGE}{v}"));
        }
        let manifest = format!("game-{v}.json");
        if !self.installed || rel.url(&manifest).is_none() {
            self.set(State::Available, None);
            return Ok(());
        }
        let data = net.bytes(rel.url(&manifest), MANIFEST_BYTES)?;
        let sig = net.bytes(rel.url(&format!("{manifest}.sig")), SIG_BYTES)?;
        let want = read_manifest(&data, &String::from_utf8_lossy(&sig), &self.key, &v)?;
        let url = rel.url(&want.name).ok_or("the release lacks its installer")?.to_string();
        let offer = {
            let mut g = self.lock();
            if g.status.auto_download {
                None
            } else {
                // (in one go: the player may allow the download at any moment)
                g.waiting = Some((want.clone(), url.clone()));
                g.status.state = State::Available;
                Some(g.status.clone())
            }
        };
        match offer {
            Some(s) => (self.tell)(&s),
            None => self.fetch(want, &url)?,
        }
        Ok(())
    }

    fn fetch(&self, want: Installer, url: &str) -> Res<()> {
        let file = self.dir.join(&want.name);
        if !intact(&file, &want) {
            self.set(State::Downloading, Some(0.0));
            fs::create_dir_all(&self.dir).map_err(text)?;
            let part = self.dir.join(format!("{}.part", want.name));
            let done = self.download(&want, url, &part).and_then(|_| if intact(&part, &want) { fs::rename(&part, &file).map_err(text) } else { Err("the installer is not the signed one".into()) });
            if done.is_err() {
                let _ = fs::remove_file(&part);
            }
            done?;
        }
        self.lock().ready = Some((file, want));
        self.set(State::Ready, Some(1.0));
        Ok(())
    }

    fn download(&self, want: &Installer, url: &str, part: &Path) -> Res<()> {
        let mut out = File::create(part).map_err(text)?;
        let (mut got, mut told) = (0u64, 0u64);
        self.net()?.get(url, want.size, |b| {
            got += b.len() as u64;
            if got * 100 / want.size > told {
                told = got * 100 / want.size;
                self.set(State::Downloading, Some(got as f64 / want.size as f64));
            }
            out.write_all(b).map_err(text)
        })
    }
}

/// Installers that have done their work, and what a broken download left.
fn tidy(dir: &Path, current: &str) {
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        let v = name.strip_prefix("LittleWar-").and_then(|n| n.strip_suffix("-setup.exe")).and_then(version);
        if v.is_none() || v <= version(current) {
            let _ = fs::remove_file(e.path());
        }
    }
}

#[cfg(test)]
mod tests;
