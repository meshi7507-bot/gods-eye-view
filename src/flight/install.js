/**
 * @module flight/install
 * @description Lets the flight game be installed as an app: registers the
 * service worker in production builds, shows an install button where the
 * browser offers one (Android, desktop Chrome and Edge), and shows the
 * Add to Home Screen steps on iPhone and iPad, where there is no prompt.
 */

/** @param {{button: HTMLButtonElement, iosHint: HTMLElement}} els */
export function setupInstall({ button, iosHint }) {
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    navigator.serviceWorker
      .register(new URL('flight-sw.js', document.baseURI), { scope: './' })
      .catch(() => {});
  }

  const installed =
    window.matchMedia('(display-mode: fullscreen)').matches ||
    window.matchMedia('(display-mode: standalone)').matches ||
    /** @type {any} */ (navigator).standalone === true;
  if (installed) return;

  const ios =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios) {
    iosHint.hidden = false;
    return;
  }

  /** @type {any} */
  let prompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    prompt = e;
    button.hidden = false;
  });
  button.addEventListener('click', async () => {
    if (!prompt) return;
    prompt.prompt();
    await prompt.userChoice.catch(() => null);
    prompt = null;
    button.hidden = true;
  });
  window.addEventListener('appinstalled', () => {
    button.hidden = true;
  });
}
