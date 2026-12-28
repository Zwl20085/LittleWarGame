// Runs before the page: the keys of the window, and `window.littlewar` (src/update/shell.ts) for the game.
(() => {
  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  const tell = (cmd, args) => { invoke(cmd, args).catch((err) => console.warn(`[shell] ${cmd}:`, err)); };
  Object.defineProperty(window, 'littlewar', {
    value: Object.freeze({
      status: () => invoke('update_status'),
      onStatus: (cb) => {
        const on = (e) => cb(e.detail);
        window.addEventListener('littlewar:update', on);
        return () => window.removeEventListener('littlewar:update', on);
      },
      check: () => tell('update_check'),
      restartToUpdate: () => tell('update_install'),
      setAutoDownload: (on) => invoke('update_auto', { on }),
      quit: () => tell('quit'),
    }),
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'F11') tell('toggle_fullscreen');
    else if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'i') tell('toggle_devtools');
    else return;
    e.preventDefault();
  }, true);
  // The browser's own menu (reload, print, ...) has no place in a game.
  window.addEventListener('contextmenu', (e) => e.preventDefault());
})();
