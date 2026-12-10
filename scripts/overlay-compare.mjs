// 5.0 overlay lines: before/after sheets from scripts/overlay-shots.mjs output (old | new, side by side,
// each 1280x720) plus crops at full resolution, written to docs/media/visual-baseline/overlay/.
// Usage: node scripts/overlay-compare.mjs [shotsDir=.probe/overlay/shots] [outDir=docs/media/visual-baseline/overlay]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';

const [, , shots = '.probe/overlay/shots', outDir = 'docs/media/visual-baseline/overlay'] = process.argv;
mkdirSync(outDir, { recursive: true });
const ffmpeg = (args) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { stdio: 'inherit' });

/** Full-resolution crops (x, y, w, h at 2560x1440) where the lines are, per view. */
const CROPS = { overview: [0, 700, 1100, 740], mid: [0, 0, 1100, 700], town: [600, 300, 1100, 800], river: [1000, 450, 1100, 750], close: [700, 300, 1100, 700] };

for (const season of ['summer', 'winter']) {
  for (const view of ['overview', 'mid', 'close', 'town', 'river']) {
    const a = `${shots}/old-${season}-${view}.jpg`;
    const b = `${shots}/new-${season}-${view}.jpg`;
    if (!existsSync(a) || !existsSync(b)) { console.log(`skip ${season}-${view}`); continue; }
    ffmpeg(['-i', a, '-i', b, '-filter_complex', '[0]scale=1280:-2[a];[1]scale=1280:-2[b];[a][b]hstack=inputs=2', '-q:v', '3', `${outDir}/pair-${season}-${view}.jpg`]);
    const [x, y, w, h] = CROPS[view];
    ffmpeg(['-i', a, '-i', b, '-filter_complex', `[0]crop=${w}:${h}:${x}:${y}[a];[1]crop=${w}:${h}:${x}:${y}[b];[a][b]hstack=inputs=2`, '-q:v', '3', `${outDir}/crop-${season}-${view}.jpg`]);
    console.log(`pair-${season}-${view}.jpg, crop-${season}-${view}.jpg`);
  }
}
for (const clip of ['new-summer-pan-mid.mp4', 'old-summer-pan-mid.mp4']) {
  if (!existsSync(`${shots}/${clip}`)) continue;
  // Re-encoded smaller for the docs (1280 wide, H.264 CRF 26).
  ffmpeg(['-i', `${shots}/${clip}`, '-vf', 'scale=1280:-2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '26', '-preset', 'slow', '-movflags', '+faststart', `${outDir}/${clip.replace('-summer', '')}`]);
  console.log(clip);
}
