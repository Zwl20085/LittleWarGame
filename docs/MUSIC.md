# Sound and music

All sound is recorded: effects and music in `public/assets/audio/`, listed with source and licence in
`manifest.json` (credits: `CREDITS.md` there; tools and raw sources: `assets-src/audio/`). The game
synthesises nothing.

## Music

| file (`src/audio/`) | answers |
|---|---|
| `warMood.ts` | is a battle on? (heat that follows minutes of fighting, not a loud moment) |
| `samples/musicPlaylist.ts` | which piece, when: lists `menu`, `match`, `battle`, `victory`, `defeat` |
| `samples/musicDeck.ts` | plays it (streamed) |

- A piece plays to its own ending, then 20 to 60 s of silence, then the next. Every piece is heard before
  any returns, also across starts of the game (`lwg.musicHeard` in local storage).
- Fighting that flares up and dies down never restarts the music. A battle that lasts (or a general
  offensive, or the player's capital under attack) takes the next piece from `battle`; it may cut a quiet
  piece that has played two minutes, once in ten minutes at most, and its own piece plays out.
- The settings show the piece playing and have a button for the next one.

New pieces: add them to `assets-src/audio/music.json` (list, title, Chinese title), fetch and encode with
`tools/fetch-classical.mjs` or `tools/fetch-commons.mjs` and `tools/music.ts`. Four pieces for `battle`
(marked `commons` there) are chosen but not fetched yet: Wikimedia limits the rate. Public domain or CC0 / CC-BY only.

## Effects

`battle.ts` gives every shot in view its own voice (`battleCats.ts`: sound, spacing, cap per category;
`shots.ts`: level by place on the screen; `voices.ts`: the voice budget), `vehicles.ts` the engines of tanks,
trucks, trains, aircraft and ships, `ambience.ts` the country, `alerts.ts` the player's news, `orders.ts`
the player's orders.

## Mix

Levels are in `levels.ts`, with what they measure. The battle ducks the music by up to 8 dB
(`mixer.musicDuckGain`), a close heavy burst everything else for a moment (`impactDuck.ts`).

```sh
node scripts/audio-render.mjs                          # lists the jobs
node scripts/audio-render.mjs out mix-battle-all       # a WAV through the real graph, with its loudness
```
