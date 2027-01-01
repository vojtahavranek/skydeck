// skydeck as an app (S2 12.13): Edge's offer to install the page, and the settings screen's row
// that takes it up. Edge offers once per load, maybe before the screen was ever opened, so app.js
// makes this at its start. The page asks nothing by itself: Edge's question comes only from a
// click on the row's button, and an offer is good for one question. On a yes this same window
// becomes the app (`appinstalled`), and the row goes on to the shortcut in the Windows Start menu
// (S2 5.6): a click asks the server for it (`act shortcut-add`). In a browser's tab no offer is listened to:
// an app installed there would be in the user's own profile, where `skydeck window` never looks.

/** @import { ResultMessage, SettingsPayload } from '../src/window/protocol.ts' */
/** @import { InstallRow } from './install-text.js' */
import { installRow, withCommand } from './install-text.js';

/**
 * Chromium's `beforeinstallprompt`, which no typings hold.
 * @typedef {Event & { prompt: () => Promise<{ outcome: 'accepted' | 'dismissed' }> }} InstallOffer
 */

/**
 * What the settings screen gives the row.
 * @typedef {object} RowHost
 * @property {(action: { kind: string }) => Promise<ResultMessage>} act
 * @property {(text: string) => void} say  the key bar's message
 * @property {() => boolean} shown  whether the screen is open
 * @property {() => void} lost  gives the keyboard another place when the row's button goes
 */

/** Sets `text` only when it differs, so that it is read out once. @param {HTMLElement} at @param {string} text */
function setText(at, text) {
  if (at.textContent !== text) at.textContent = text;
}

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
  /** What the server said last. @type {Pick<SettingsPayload, 'app' | 'shortcut'>} */
  let known = { app: { installed: null, off: false }, shortcut: null };
  /** The shortcut: asked for, added (how to pin it) or refused (why) since the screen was opened. */
  let adding = false;
  /** @type {string | null} */
  let added = null;
  /** @type {string | null} */
  let failed = null;
  /** What the button does now. @type {InstallRow['button']} */
  let does = null;
  /** @type {RowHost | null} */
  let host = null;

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
  const text = document.createElement('span');
  text.setAttribute('aria-live', 'polite');
  line.append(label, button, text);
  const hint = document.createElement('div');
  hint.className = 'short-hint';
  hint.id = 'settings-app-hint';
  hint.setAttribute('aria-live', 'polite');
  button.setAttribute('aria-describedby', hint.id);
  root.append(line, hint);

  const draw = () => {
    // On a Mac the window is no installed app, and there is no Start menu.
    const mac = document.documentElement.dataset['system'] === 'mac';
    const row = mac
      ? null
      : installRow({
          asApp: overlay.matches || installedHere,
          offered: offer !== null,
          asking: asked !== null,
          inTab,
          app: known.app,
          shortcut: known.shortcut,
          adding,
          added,
          failed,
        });
    const held = document.activeElement === button;
    root.hidden = row === null;
    does = row?.button ?? null;
    const pressable = does !== null;
    button.hidden = !pressable;
    text.hidden = pressable;
    if (row !== null) {
      setText(text, pressable ? '' : row.text);
      if (pressable) setText(button, row.text);
      setText(hint, row.hint);
      if (row.refused) hint.dataset['outcome'] = 'refused';
      else delete hint.dataset['outcome'];
      if (does === 'asking' || does === 'adding') button.setAttribute('aria-disabled', 'true');
      else button.removeAttribute('aria-disabled');
    }
    if (held && !pressable) host?.lost();
  };

  const ask = async () => {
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
  };

  const add = async () => {
    if (host === null) return;
    const { act, say, shown } = host;
    adding = true;
    failed = null;
    draw();
    const result = await act({ kind: 'shortcut-add' });
    adding = false;
    if (result.settings !== undefined) known = result.settings;
    const why = result.error ?? 'skydeck could not do that';
    if (!shown()) {
      // The screen is closed: a failure is not lost, the key bar says it.
      if (!result.ok) say(withCommand(why));
    } else if (result.ok) {
      added = result.lines.join(' ');
    } else {
      failed = why;
    }
    draw();
  };

  button.addEventListener('click', () => {
    if (does === 'install') void ask();
    else if (does === 'add') void add();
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
     * server's payload came.
     * @param {string} name
     * @param {RowHost} screen
     * @returns {HTMLElement}
     */
    row(name, screen) {
      label.textContent = name;
      host = screen;
      draw();
      return root;
    },
    /** The screen opens: what came of a click while it was open before is not said again. */
    opened() {
      added = null;
      failed = null;
      draw();
    },
    /** What the server says now. @param {SettingsPayload} now */
    update(now) {
      known = now;
      draw();
    },
  };
}
