// skydeck as an app (S2 12.13): Edge's offer to install the page, and the settings screen's row
// that takes it up. Edge offers once per load, maybe before the screen was ever opened, so app.js
// makes this at its start. The page asks nothing by itself: Edge's question comes only from a
// click on the row's button, and an offer is good for one question. On a yes this same window
// becomes the app (`appinstalled`), and the row goes. In a browser's tab no offer is listened to:
// an app installed there would be in the user's own profile, where `skydeck window` never looks.

/** @import { AppPayload } from '../src/window/protocol.ts' */
import { INSTALL, installRow } from './install-text.js';

/**
 * Chromium's `beforeinstallprompt`, which no typings hold.
 * @typedef {Event & { prompt: () => Promise<{ outcome: 'accepted' | 'dismissed' }> }} InstallOffer
 */

/**
 * @param {object} deps
 * @param {boolean} deps.inTab
 * @param {MediaQueryList} deps.overlay  whether the page's title bar is the window's (12.12)
 */
export function createInstall({ inTab, overlay }) {
  /** Edge's offer, not used yet. @type {InstallOffer | null} */
  let offer = null;
  /** The offer whose question is open, or was answered yes. @type {InstallOffer | null} */
  let asked = null;
  /** `appinstalled` came to this page: its window is the app now. */
  let installedHere = false;
  /** @type {AppPayload} */
  let app = { installed: null, off: false };
  /** Called when the button that had the keyboard goes. */
  let keyboardLost = () => {};

  const root = document.createElement('div');
  root.className = 'short-setting';
  root.dataset['part'] = 'app';
  root.hidden = true;
  const line = document.createElement('div');
  line.className = 'short-line';
  const label = document.createElement('span');
  label.className = 'short-label';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = INSTALL;
  const text = document.createElement('span');
  line.append(label, button, text);
  const hint = document.createElement('div');
  hint.className = 'short-hint';
  hint.id = 'settings-app-hint';
  button.setAttribute('aria-describedby', hint.id);
  root.append(line, hint);

  const draw = () => {
    const row = installRow({
      asApp: overlay.matches || installedHere,
      offered: offer !== null,
      asking: asked !== null,
      inTab,
      app,
    });
    const held = document.activeElement === button;
    root.hidden = row === null;
    const pressable = row !== null && row.button !== null;
    button.hidden = !pressable;
    text.hidden = pressable;
    if (row !== null) {
      text.textContent = pressable ? '' : row.text;
      hint.textContent = row.hint;
      if (row.button === 'asking') button.setAttribute('aria-disabled', 'true');
      else button.removeAttribute('aria-disabled');
    }
    if (held && !pressable) keyboardLost();
  };

  button.addEventListener('click', async () => {
    if (offer === null) return;
    const one = offer;
    offer = null;
    asked = one;
    draw();
    let accepted = false;
    try {
      accepted = (await one.prompt()).outcome === 'accepted';
    } catch {
      // Edge did not ask: as after a no.
    }
    // A yes waits for `appinstalled`; a newer offer may have taken this one's place meanwhile.
    if (!accepted && asked === one) {
      asked = null;
      draw();
    }
  });
  if (!inTab) {
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      offer = /** @type {InstallOffer} */ (event);
      draw();
    });
    window.addEventListener('appinstalled', () => {
      offer = null;
      installedHere = true;
      draw();
    });
  }
  overlay.addEventListener('change', draw);

  return {
    /**
     * The row, for the settings screen, which holds it in a group that is hidden until the
     * server's payload came. `lost` gives the keyboard another place when the row's button goes.
     * @param {string} name
     * @param {() => void} lost
     * @returns {HTMLElement}
     */
    row(name, lost) {
      label.textContent = name;
      keyboardLost = lost;
      draw();
      return root;
    },
    /** What the server says now. @param {AppPayload} now */
    update(now) {
      app = now;
      draw();
    },
  };
}
