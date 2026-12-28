# Desktop shell, packages and updates

The desktop game is a Tauri program (`src-tauri/`): one small Rust program with `dist/` built into it, which shows the page
in the system's own web view (WebView2 on Windows, the same engine as Edge). It replaced the Electron shell in 6.3.2.

| File | Role |
|---|---|
| `src-tauri/tauri.conf.json` | The id of the program, the page's Content Security Policy |
| `src-tauri/src/main.rs` | The window, one instance, F11, dev tools (Ctrl+Shift+I), links to github.com in the browser |
| `src-tauri/src/shell.js` | Runs before the page: those keys, and `window.littlewar` for the game |
| `src-tauri/src/update.rs` | The updater and `UPDATE_PUBLIC_KEY`; tests in `src/update/tests.rs` (`cargo test` in `src-tauri`) |
| `src-tauri/installer.nsi` | The setup, and the portable program (unpacks to a temporary folder, plays, clears up) |
| `src/update/shell.ts`, `src/ui/update.ts`, `src/ui/pause.ts` | The page's side: status, title-screen notice, the auto-download setting |
| `scripts/release/{win,pack,keygen}.mjs` | Packages, signed manifest, key |

## Building

`npm run app` builds and opens the game. `npm run dist:win` makes `release/LittleWar-<ver>-setup.exe` and `-portable.exe`.

- **On Windows:** Rust ([rustup.rs](https://rustup.rs), with the Visual Studio build tools it asks for) and
  [NSIS](https://nsis.sourceforge.io).
- **On Linux** (Debian/Ubuntu): `apt install mingw-w64 nsis` and `rustup target add x86_64-pc-windows-gnu`. To open the
  window there: `libwebkit2gtk-4.1-dev librsvg2-dev`.

## Release

1. `npm run dist:win`
2. `npm run pack:update`, on the machine with the signing key: writes `game-<ver>.json` (the names, sizes and hashes of the
   packages) and `game-<ver>.json.sig` (its Ed25519 signature) into `release/`. It fails if the key does not fit
   `UPDATE_PUBLIC_KEY`.
3. Upload both packages and both `game-` files to a GitHub release with the tag `v<ver>`.

Every release is a full installer. The Electron shells (3.0 to 6.3.1) read the same manifest: `minShell` is the release's own
version, so they download the setup to the Downloads folder and ask the player to run it. The setup removes them, except one
installed for all users: it then asks the player to do so.

**The key.** `npm run release:keygen` once wrote the private key to `%USERPROFILE%\.littlewar\update-signing-key.pem` (or
`$LITTLEWAR_SIGNING_KEY`), never into the repository. Keep a backup: without it, installed games refuse every later release.

## What the updater does

Once per start, if "check for updates" is on:

1. It asks GitHub for the latest release. Drafts, prereleases and versions that are not newer are left alone.
2. It checks the signature of the manifest, then that the manifest is of this very version (an old one under a new tag is refused).
3. It downloads the setup to `%LOCALAPPDATA%\io.github.zwl20085.littlewar\updates`, never more than the signed size, and
   checks size and SHA-256. With auto-download off it first shows the card with a link to the release.
4. "Restart now" checks the file once more, starts it with `/UPDATE` and quits. The setup asks nothing, waits until the game
   has closed, replaces it and starts it again. If it cannot, the old game starts when the setup is closed.

Requests go only to `api.github.com`, `github.com`, `objects.githubusercontent.com` and `release-assets.githubusercontent.com`,
over https, redirects included. A portable copy, or a release without a manifest, only gets the card with the link.

States for the page: `idle`, `checking`, `up-to-date`, `available`, `downloading`, `ready`, `error`.
