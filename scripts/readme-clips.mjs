// Films the clips of the two READMEs, and the film behind the start screen (clip `title`), from real wars. A war is played twice: the first time only its events are noted
// (salvos, missiles, raids, ships' guns, fights: readme-notes.js); the second time the same seed is played again and filmed
// at the best of them, on a clock the script steps, so a machine without a graphics card films as smoothly as a fast one.
// What is filmed, and which clip is cut from which shots: readme-shots.mjs.
//
//   npm run build && node scripts/readme-clips.mjs [clip ...]      (`title` alone: the film of the start screen, about an hour without a graphics card;
//     then build again, for the clips that show the start screen)
//     --stills       one sheet with three pictures of every shot instead (media/readme/stills/): to look at the framing
//     --war <name>   only the shots of this war (several wars can be filmed side by side), no cutting
//     --cut          only cut the clips from the frames there are
//
// Notes and frames are kept in media/readme/ and used again: delete that folder after a change of the game.
// Needs ffmpeg with libwebp. BROWSER_EXE names another browser than Playwright's own.
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { CLIPS, WARS } from './readme-shots.mjs';

const args = process.argv.slice(2);
const opt = (name, or) => (args.includes(name) ? args[args.indexOf(name) + 1] : or);
const OUT = opt('--out', 'docs/media');
const DIST = opt('--dist', 'dist');
const onlyWar = opt('--war', null);
const stills = args.includes('--stills');
const wanted = args.filter((a, i) => !a.startsWith('--') && !['--war', '--out', '--dist'].includes(args[i - 1]));
const TMP = 'media/readme';
const unknown = [...wanted.filter((c) => !CLIPS.some((o) => o.name === c)), ...(onlyWar && !WARS.some((o) => o.name === onlyWar) ? [onlyWar] : [])];
if (unknown.length) throw new Error(`no such clip or war: ${unknown.join(', ')} (clips: ${CLIPS.map((c) => c.name).join(', ')}; wars: ${WARS.map((w) => w.name).join(', ')})`);
/** 20 frames a second: one tick of the simulation each, so nothing judders. */
const FPS = 20;
/** Seconds of war run before the first frame of a shot. */
const LEAD = 0.5;
const VIEW = { width: 1280, height: 720 };

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  const asked = decodeURIComponent(req.url.split('?')[0]);
  const path = asked === '/' ? '/index.html' : asked;
  try {
    const body = await readFile(join(DIST, normalize(path)));
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;

/** The page's clock under our hand: time moves, and animation frames run, only when we step. */
const CLOCK = () => {
  const realNow = performance.now.bind(performance);
  const realRaf = window.requestAnimationFrame.bind(window);
  let manual = false;
  let at = 0;
  let queue = [];
  performance.now = () => (manual ? at : realNow());
  window.requestAnimationFrame = (cb) => (manual ? queue.push(cb) : realRaf(cb));
  window.__clock = {
    hold() { if (!manual) { at = realNow(); manual = true; } },
    step(ms) { at += ms; const q = queue; queue = []; for (const cb of q) cb(at); },
  };
};

const { chromium } = await import('playwright').catch(() => import('playwright-core'));
const browser = args.includes('--cut') ? null : await chromium.launch({
  ...(process.env.BROWSER_EXE ? { executablePath: process.env.BROWSER_EXE } : {}),
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
});

async function open(war, lang) {
  const page = await browser.newPage({ viewport: war.view ?? VIEW, deviceScaleFactor: 1 });
  page.setDefaultTimeout(180000); // (without a graphics card a picture can take long)
  page.on('pageerror', (e) => console.error(`[${war.name}] ${e.message}`));
  await page.addInitScript(CLOCK);
  await page.addInitScript((l) => localStorage.setItem('lwg.lang', l), lang);
  await page.goto(`${base}/?${war.query}`);
  if (war.title) { // the start screen: its film is stepped too
    await page.waitForSelector('.mn-film.on'); // (missing: film `title` first, and build again)
    await page.waitForTimeout(2000);
    await page.evaluate(() => { window.__clock.hold(); document.querySelector('.mn-film').pause(); });
    return page;
  }
  await page.waitForFunction(() => window.__game?.host?.ready && window.__game.renderer.startReady && !window.__game.startOverlay, null, { timeout: 300000 });
  await page.evaluate(() => {
    const g = window.__game;
    g.ctx.paused = true;
    g.renderer.setQualityMode('high');
    Object.defineProperty(g.renderer.effects, 'shake', { get: () => 0, set: () => undefined });
    // The game puts up a few houses a frame after the camera has jumped: here all of them stand in the first picture.
    const art = g.renderer.buildingArt;
    const frame = art.frame.bind(art);
    art.frame = (fx, ...view) => {
      frame(fx, ...view);
      for (let i = 0; i < 40 && art.deferred; i++) frame([], ...view);
    };
    window.__clock.hold();
  });
  return page;
}

/** First time through: what happened, where and when. `notes.js` runs in the page after every half second of war. */
async function notesOf(war) {
  if (!war.until) return null;
  const file = `${TMP}/${war.name}.json`;
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const page = await open(war, 'en');
  await page.addScriptTag({ path: 'scripts/readme-notes.js' });
  const t0 = Date.now();
  const notes = await page.evaluate(async (until) => {
    const g = window.__game;
    const w = g.match.world;
    while (w.time < until && !w.result) {
      await g.fastForwardTo(w.time + 0.5);
      window.__note(w);
    }
    return { events: window.__events, until: w.time, map: { w: w.terrain.width, d: w.terrain.depth, features: w.map.features, cities: w.map.cities } };
  }, war.until);
  await page.close();
  writeFileSync(file, JSON.stringify(notes));
  console.log(`[${war.name}] ${notes.until.toFixed(0)} s of war, ${notes.events.length} events, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  return notes;
}

const idle = (page) => page.waitForFunction(() => !window.__game || !window.__game.host.busy, null, { timeout: 60000, polling: 5 });

/** A pointer to be seen in clips of the interface (the browser draws none into its pictures). */
const POINTER = () => {
  const el = document.createElement('div');
  el.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24"><path d="M4 2l15 11-7 1 4 7-3 1.5-4-7-5 5z" fill="#fff" stroke="#111" stroke-width="1.4"/></svg>';
  el.style.cssText = 'position:fixed;left:0;top:0;z-index:99999;pointer-events:none';
  document.body.append(el);
  window.addEventListener('mousemove', (e) => { el.style.transform = `translate(${e.clientX - 4}px,${e.clientY - 2}px)`; }, true);
};

/** Film one shot into `dir`: the war stands at its time already. */
async function film(page, war, shot, done, every) {
  const dir = `${done}.part`; // (a shot broken off does not count as filmed)
  rmSync(dir, { recursive: true, force: true });
  rmSync(done, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  if (shot.view) await page.setViewportSize(shot.view);
  if (!war.title) await page.evaluate((s) => {
    const g = window.__game;
    const w = g.match.world;
    const rig = g.renderer.rig;
    const at = s.spot ? new Function('w', 'g', s.spot)(w, g) : s;
    g.ctx.hudHidden = !s.hud;
    g.hud.hiddenHint.style.visibility = 'hidden';
    g.renderer.setDiorama(!s.ink);
    const r = g.renderer; // (the game shows some of its ink again on the next frame: hold it)
    for (const o of [r.front.lines.mesh, r.opArrows.mesh, r.orderLines.group, r.sectorInk.group, r.routeInk.mesh, r.rings.mesh]) {
      const shown = s.ink || (s.rings && o === r.rings.mesh);
      Object.defineProperty(o, 'visible', { configurable: true, enumerable: true, ...(shown ? { value: true, writable: true } : { get: () => false, set: () => undefined }) });
    }
    g.renderer.depthBlur = !s.sharp;
    g.renderer.day.hold = s.day ?? 0.8;
    rig.minElevation = 12;
    rig.follow = null; // (of the shot before)
    rig.lookAt(at.x, at.z);
    rig.setZoom(s.zoom);
    rig.setElevation(s.elev ?? 38);
    rig.setYawGoal(s.yaw ?? at.yaw ?? rig.yaw);
    rig.zoom = rig.zoomTarget;
    rig.elevationDeg = rig.elevationGoal;
    rig.yaw = rig.yawTarget;
    if (s.clear) {
      const el = (rig.elevationDeg * Math.PI) / 180;
      window.__clock.step(50); // (the distance of the camera)
      const gy = w.terrain.heightAt(at.x, at.z);
      const hidden = (yaw) => {
        let n = 0;
        for (const side of [-24, -12, 0, 12, 24]) for (let d = 12; d < rig.distance * Math.cos(el); d += 3) {
          const x = at.x + Math.cos(yaw) * d - Math.sin(yaw) * side;
          const z = at.z + Math.sin(yaw) * d + Math.cos(yaw) * side;
          const top = w.terrain.heightAt(x, z) + Math.max(w.terrain.buildingH(x, z), w.terrain.groundAt(x, z) === 2 ? 14 : 0);
          if (top > gy + 3 + d * Math.tan(el)) n += side ? 1 : 3;
        }
        return n;
      };
      const turns = Array.from({ length: 24 }, (_, i) => (i % 2 ? 1 : -1) * Math.ceil(i / 2) * (Math.PI / 12)); // (nearest to the wanted side first)
      const best = turns.map((a) => ({ a, n: hidden(rig.yaw + a) + Math.abs(a) })).sort((a, b) => a.n - b.n)[0];
      rig.setYawGoal(rig.yaw + best.a);
      rig.yaw = rig.yawTarget;
    }
    // The camera looks at the bottom of the sea: aim behind a ship, so that the ray to there meets the water at the ship.
    const deep = (w.terrain.surfaceAt(at.x, at.z) - w.terrain.heightAt(at.x, at.z)) / Math.tan((rig.elevationDeg * Math.PI) / 180);
    if (deep > 0) rig.lookAt(at.x - Math.cos(rig.yaw) * deep, at.z - Math.sin(rig.yaw) * deep);
    // The subject right of the middle, by this share of half the width (the menu stands on the left).
    const off = (s.right ?? 0) * (160 / s.zoom) * rig.aspect;
    const aside = (p) => ({ x: p.x - Math.sin(rig.yaw) * off, z: p.z + Math.cos(rig.yaw) * off });
    if (off) { const p = aside(rig.target); rig.lookAt(p.x, p.z); }
    // (an aircraft: the ground behind it as the camera sees it, between two ticks as it is drawn itself)
    const flying = () => {
      const p = w.planes.find((o) => o.id === s.plane);
      if (!p) return null;
      const k = Math.min(1, (performance.now() - g.host.lastSnapAt) / Math.max(16, (g.host.lastBatch * w.dt * 1000) / g.ctx.speed));
      const [x, y, z] = [p.px + (p.x - p.px) * k, p.py + (p.y - p.py) * k, p.pz + (p.z - p.pz) * k];
      const high = r.planes.height.drawn(x, y, z);
      let at = { x, z };
      for (let i = 0; i < 3; i++) { // (the ground there may lie higher or lower than under it)
        const behind = (high - w.terrain.heightAt(at.x, at.z)) / Math.tan((rig.elevationDeg * Math.PI) / 180);
        at = aside({ x: x - Math.cos(rig.yaw) * behind, z: z - Math.sin(rig.yaw) * behind });
      }
      return at;
    };
    rig.followRate = s.plane ? 1000 : null;
    rig.follow = s.plane ? flying : s.follow ? () => { const u = w.units.get(s.follow); return u ? aside(u.pos) : null; } : null;
    // (a ship is drawn coming round slowly to the way she lies: after the leap in time she would swing about in the picture)
    for (const v of r.ships.views.values()) {
      const u = w.units.get(v.id);
      if (!u) continue;
      v.heading = u.heading;
      v.speed = u.speedNow;
      v.track.n = 0;
      v.yaw = v.model.mounts.map((m) => { // (each turret as far round as its arc lets it)
        const rest = m.aft ? Math.PI : 0;
        const off = Math.atan2(Math.sin(u.turret - u.heading - rest), Math.cos(u.turret - u.heading - rest));
        return rest + Math.max(-2.35, Math.min(2.35, off));
      });
    }
    // (standing still: shadows, art and ground of the new place arrive)
    for (let i = 0; i < 6; i++) window.__clock.step(50);
    g.host.unranTicks = 0;
    g.acc = 0;
    g.ctx.speed = s.speed ?? 1;
    g.ctx.paused = false;
  }, shot);
  if (shot.acts) await page.evaluate(POINTER);
  const lead = Math.round((shot.lead ?? LEAD) * FPS);
  const n = Math.round(shot.secs * FPS);
  const picks = stills ? [0, Math.floor(n / 2), n - 1] : null;
  const view = page.viewportSize();
  let mouse = { x: view.width * 0.5, y: view.height * 0.6 };
  let k = 0;
  for (let i = -lead; i < n; i++) {
    await idle(page);
    for (const a of shot.acts ?? []) {
      const from = Math.round(a.at * FPS);
      const steps = 14; // the pointer glides there, then clicks
      if (i < from || i > from + steps) continue;
      if (i === from || a.hover) a.to = await page.evaluate((js) => { const p = new Function('g', 'w', js)(window.__game, window.__game.match.world); if (p instanceof Element) { const b = p.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; } return p; }, a.on);
      if (!a.to) continue;
      const u = 1 - (1 - (i - from) / steps) ** 2;
      if (i === from) a.was = mouse;
      mouse = { x: a.was.x + (a.to.x - a.was.x) * u, y: a.was.y + (a.to.y - a.was.y) * u };
      await page.mouse.move(mouse.x, mouse.y);
      if (i === from + steps && !a.hover) await page.mouse.click(mouse.x, mouse.y);
    }
    await page.evaluate(async ([m, ms, draw]) => {
      const rig = window.__game?.renderer.rig;
      if (m && rig) {
        if (m.yaw) { rig.yaw += m.yaw * ms / 1000; rig.setYawGoal(rig.yaw); }
        if (m.zoom) rig.setZoom(rig.zoomTarget * m.zoom ** (ms / 1000));
        if (m.x || m.z) { rig.target.x += (m.x ?? 0) * ms / 1000; rig.target.z += (m.z ?? 0) * ms / 1000; }
      }
      // (a long lead, and for the stills the frames between, are simulated and not drawn; effects need a few drawn ones to build up)
      if (window.__game) window.__game.renderSuspended = !draw;
      window.__clock.step(ms);
      const reel = window.__game ? null : document.querySelector('.mn-film');
      if (reel) await new Promise((done) => { reel.onseeked = done; reel.currentTime += ms / 1000; });
    }, [i >= 0 ? shot.move : null, 1000 / FPS, picks ? picks.some((p) => i <= p && i > p - 8) : i > -20 && i % every === 0]);
    if (i < 0 || (picks ? !picks.includes(i) : i % every)) continue;
    await page.screenshot({ path: `${dir}/${String(picks ? k++ : i).padStart(4, '0')}.jpg`, type: 'jpeg', quality: 94 });
  }
  await idle(page);
  if (!war.title) await page.evaluate(() => { window.__game.ctx.paused = true; });
  renameSync(dir, done);
  if (shot.view) await page.setViewportSize(war.view ?? VIEW);
  if (stills) sheet(`${done}/%04d.jpg`, `${TMP}/stills/${done.split('/').pop()}.jpg`);
}

const ffmpeg = (...a) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...a], { stdio: 'inherit' });
const sheet = (from, to) => ffmpeg('-i', from, '-vf', 'scale=640:-1,tile=3x1', '-frames:v', '1', '-q:v', '3', to);
const framesOf = (shot, lang) => `${TMP}/${stills ? 'peek' : 'frames'}/${shot}${lang === 'zh' ? '-zh' : ''}`;
const SHOTS = new Map(WARS.flatMap((w) => Object.keys(w.shots).map((name) => [name, w])));
/** Of the frames of a shot (one a tick) a clip shows every n-th. */
const everyOf = (clip) => clip.every ?? 2;
const inLang = (shot) => (typeof SHOTS.get(shot).shots[shot] === 'object' && SHOTS.get(shot).shots[shot].hud) || SHOTS.get(shot).title;

/** WebP pictures (lossy, without alpha) as one endless WebP animation. */
function animation(pictures, ms) {
  const chunk = (id, body) => {
    const head = Buffer.alloc(8);
    head.write(id, 0, 'latin1');
    head.writeUInt32LE(body.length, 4);
    return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
  };
  const vp8 = pictures.map((p) => { const at = p.indexOf('VP8 ', 12, 'latin1'); return p.subarray(at, at + 8 + p.readUInt32LE(at + 4) + (p.readUInt32LE(at + 4) % 2)); });
  const size = Buffer.alloc(6); // width and height, less one, 24 bits each (they stand in the frame header, 14 bits each)
  size.writeUIntLE((vp8[0].readUInt16LE(14) & 0x3fff) - 1, 0, 3);
  size.writeUIntLE((vp8[0].readUInt16LE(16) & 0x3fff) - 1, 3, 3);
  const time = Buffer.alloc(4);
  time.writeUIntLE(ms, 0, 3);
  time[3] = 2; // (drawn over the one before, without blending)
  const body = Buffer.concat([
    Buffer.from('WEBP'), chunk('VP8X', Buffer.concat([Buffer.from([2, 0, 0, 0]), size])), chunk('ANIM', Buffer.alloc(6)),
    ...vp8.map((v) => chunk('ANMF', Buffer.concat([Buffer.alloc(6), size, time, v]))),
  ]);
  return chunk('RIFF', body);
}

/** The film behind the start screen: its shots melt into each other and the last into the first, so that it runs in a loop; and its first picture. Parts are [shot, from second]: each runs to its end. */
function film30(clip) {
  const melt = 1;
  const shots = clip.parts.map(([shot, from = 0]) => ({ dir: framesOf(shot, 'en'), from: Math.round(from * FPS), secs: existsSync(framesOf(shot, 'en')) ? readdirSync(framesOf(shot, 'en')).length / 30 - (from * FPS) / 30 : 0 }));
  const missing = clip.parts.filter((_, i) => !shots[i].secs);
  if (missing.length) throw new Error(`${clip.name}: no frames of ${missing.join(', ')}`);
  const reel = [...shots, { ...shots[0], secs: melt }];
  let at = 0;
  const steps = reel.slice(1).map((_, i) => { at += reel[i].secs - melt; return `[${i ? `m${i}` : '0:v'}][${i + 1}:v]xfade=duration=${melt}:offset=${at.toFixed(3)}[m${i + 1}]`; });
  const graph = `${steps.join(';')};[m${steps.length}]trim=start=${melt},setpts=PTS-STARTPTS,eq=contrast=1.06:saturation=0.88,colorbalance=rm=0.03:bm=-0.03`;
  const reels = reel.flatMap((o) => ['-framerate', '30', '-start_number', String(o.from), '-t', o.secs.toFixed(3), '-i', `${o.dir}/%04d.jpg`]);
  mkdirSync(clip.film, { recursive: true });
  const to = `${clip.film}/${clip.name}.webm`;
  ffmpeg(...reels, '-filter_complex', `${graph},scale=out_color_matrix=bt709:out_range=tv,format=yuv420p`, '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-c:v', 'libvpx-vp9', '-crf', String(clip.crf), '-b:v', '0', '-row-mt', '1', '-tile-columns', '2', '-cpu-used', '3', '-g', '150', to);
  ffmpeg('-i', to, '-vf', 'scale=in_color_matrix=bt709:in_range=tv:out_range=pc', '-frames:v', '1', '-q:v', '3', `${clip.film}/${clip.name}-still.jpg`);
  console.log(`${to} ${(statSync(to).size / 1048576).toFixed(2)} MB, ${at.toFixed(1)} s`);
}

/** Cut a clip from the frames of its shots: parts are [shot, from second, seconds]. */
function cut(clip) {
  if (clip.film) return film30(clip);
  const langs = clip.parts.some(([s]) => inLang(s)) ? ['en', 'zh'] : ['en'];
  for (const lang of langs) {
    const dir = `${TMP}/cut-${clip.name}`;
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    let k = 0;
    for (const [shot, from = 0, secs = Infinity] of clip.parts) {
      const src = framesOf(shot, inLang(shot) ? lang : 'en');
      const files = (existsSync(src) ? readdirSync(src).sort() : []).filter((f) => { const n = parseInt(f, 10); return n % everyOf(clip) === 0 && n >= from * FPS && n < (from + secs) * FPS; });
      if (!files.length) { console.log(`${clip.name}: no frames of ${shot}`); return; }
      for (const f of files) copyFileSync(`${src}/${f}`, `${dir}/${String(k++).padStart(4, '0')}.jpg`);
    }
    const name = `${OUT}/${clip.name}${lang === 'zh' ? '-zh' : ''}`;
    if (clip.still) ffmpeg('-i', `${dir}/${String(k - 1).padStart(4, '0')}.jpg`, '-q:v', '3', `${name}.jpg`);
    else {
      // Each picture is packed whole: the animation encoder of ffmpeg leaves blocks of the picture before standing on fine ground.
      ffmpeg('-framerate', String(FPS), '-i', `${dir}/%04d.jpg`, '-vf', `scale=${clip.width ?? 800}:-1:flags=lanczos`, '-c:v', 'libwebp', '-quality', String(clip.quality ?? 50), '-compression_level', '5', `${dir}/%04d.webp`);
      const pictures = readdirSync(dir).filter((f) => f.endsWith('.webp')).sort().map((f) => readFileSync(`${dir}/${f}`));
      writeFileSync(`${name}.webp`, animation(pictures, (1000 / FPS) * everyOf(clip)));
      console.log(`${name}.webp ${(statSync(`${name}.webp`).size / 1048576).toFixed(2)} MB, ${((k / FPS) * everyOf(clip)).toFixed(1)} s`);
    }
    rmSync(dir, { recursive: true });
  }
}

const clips = CLIPS.filter((c) => !wanted.length || wanted.includes(c.name));
const needed = new Set(clips.flatMap((c) => c.parts.map(([s]) => s)));
mkdirSync(`${TMP}/stills`, { recursive: true });
mkdirSync(OUT, { recursive: true });
if (!args.includes('--cut')) {
  for (const war of WARS) {
    if (onlyWar && war.name !== onlyWar) continue;
    const mine = Object.keys(war.shots).filter((s) => needed.has(s));
    const todo = (lang) => mine.filter((s) => (lang === 'en' || inLang(s)) && (stills || !existsSync(framesOf(s, lang))));
    if (!todo('en').length && !todo('zh').length) continue;
    const notes = await notesOf(war);
    for (const lang of ['en', 'zh']) {
      if (lang === 'zh' && stills) continue;
      const queue = [];
      for (const name of todo(lang)) {
        const s = typeof war.shots[name] === 'function' ? war.shots[name](notes) : war.shots[name];
        if (s) queue.push([name, s]);
        else console.log(`[${war.name}] ${name}: nothing of the kind in this war`);
      }
      if (!queue.length) continue;
      queue.sort((a, b) => a[1].at - b[1].at);
      let page = await open(war, lang);
      for (const [name, s] of queue) {
        const t0 = Date.now();
        const start = s.at - (s.lead ?? LEAD) * (s.speed ?? 1);
        if (!war.title && (await page.evaluate(() => window.__game.match.world.time)) > start + 0.1) { // (the shot before ran into this one: the war from its start again)
          await page.close();
          page = await open(war, lang);
        }
        const at = war.title ? 0 : await page.evaluate(async (t) => { await window.__game.fastForwardTo(t); return window.__game.match.world.time; }, start);
        const t1 = Date.now();
        await film(page, war, s, framesOf(name, lang), Math.min(...CLIPS.filter((c) => c.parts.some(([p]) => p === name)).map(everyOf)));
        console.log(`[${war.name}] ${name} at ${at.toFixed(1)} s: ${((t1 - t0) / 1000).toFixed(0)} s to get there, ${((Date.now() - t1) / 1000).toFixed(0)} s to film`);
      }
      await page.close();
    }
  }
}
await browser?.close();
server.close();
if (!stills && !onlyWar) for (const c of clips) cut(c);
