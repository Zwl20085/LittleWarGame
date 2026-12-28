/**
 * Start-screen backdrop: a short film of the game's own wars, played in a loop over its first picture.
 * It is filmed beforehand (`node scripts/readme-clips.mjs title`), so the start screen builds no scene
 * and runs no battle: the picture stands at once, the film fades in when it can play. On the low
 * quality tier, with reduced motion, or if the film cannot play, the picture stays.
 */
import { h } from '../dom';
import { onSettingsChange, prefersReducedMotion, settings } from '../settings';

/** Served from public/ (Vite copies it to the build root); relative so file/app protocols work. */
const STILL_URL = 'assets/menu/title-still.jpg';
const FILM_URL = 'assets/menu/title.webm';

export class Backdrop {
  readonly el: HTMLElement;
  private film: HTMLVideoElement | null = null;
  /** Ends the download of a film no longer wanted, and frees it. */
  private dropFilm: () => void = () => undefined;
  private readonly offSettings: () => void;
  private readonly onVis = (): void => this.run();

  constructor() {
    this.el = h('div', { class: 'mn-backdrop' }, h('img', { class: 'mn-still', src: STILL_URL, alt: '', decoding: 'async', fetchpriority: 'high' }));
    this.offSettings = onSettingsChange(() => this.sync());
    document.addEventListener('visibilitychange', this.onVis);
    this.sync();
  }

  dispose(): void {
    this.offSettings();
    document.removeEventListener('visibilitychange', this.onVis);
    this.stop();
    this.el.remove();
  }

  /** Start or stop the film to match the settings. */
  private sync(): void {
    const want = settings().quality !== 'low' && !prefersReducedMotion();
    if (want && !this.film) this.start();
    else if (!want && this.film) this.stop();
  }

  private start(): void {
    const film = h('video', { class: 'mn-film' });
    film.muted = true;
    film.loop = true;
    film.playsInline = true;
    film.addEventListener('playing', () => film.classList.add('on'), { once: true });
    this.film = film;
    this.el.append(film);
    // Fetched whole: the desktop shell serves no byte ranges, which a looping <video> asks for.
    const load = new AbortController();
    let url = '';
    this.dropFilm = () => {
      load.abort();
      film.removeAttribute('src');
      film.load(); // (lets go of the decoder)
      film.remove();
      if (url) URL.revokeObjectURL(url);
    };
    void fetch(FILM_URL, { signal: load.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const body = await r.blob();
        if (load.signal.aborted) return;
        url = URL.createObjectURL(new Blob([body], { type: 'video/webm' }));
        film.src = url;
        this.run();
      })
      .catch((err: unknown) => { if (!load.signal.aborted) console.warn('Start-screen film not shown', err); });
  }

  private stop(): void {
    this.dropFilm();
    this.film = null;
  }

  /** The film rests while the window is hidden. */
  private run(): void {
    const film = this.film;
    if (!film?.src) return;
    if (document.hidden) film.pause();
    else film.play().catch(() => undefined); // (refused or broken: the picture stays)
  }
}
