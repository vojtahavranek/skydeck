// The settings screen's row `skydeck as an app` (S2 12.13), pure (no DOM): what it shows for the
// state the page is in, or that it is not there. web/install.js holds the state and draws it.

/** @import { AppPayload } from '../src/window/protocol.ts' */

/**
 * @typedef {object} InstallState
 * @property {boolean} asApp  the page runs as the installed app
 * @property {boolean} offered  Edge offers the installation
 * @property {boolean} asking  Edge's question is open, or its yes is being carried out
 * @property {boolean} inTab  the page is in a browser's tab
 * @property {AppPayload} app  what the server knows
 */

/**
 * `install`: the button; `asking`: the button, which does nothing now; null: `text` alone.
 * @typedef {{ button: 'install' | 'asking' | null, text: string, hint: string }} InstallRow
 */

export const INSTALL = 'Install';

/**
 * The row for `state`; null: no row.
 * @param {InstallState} state
 * @returns {InstallRow | null}
 */
export function installRow({ asApp, offered, asking, inTab, app }) {
  if (asApp) return null;
  if (offered || asking) {
    return {
      button: offered ? 'install' : 'asking',
      text: INSTALL,
      hint: 'A window of its own, with one title bar.',
    };
  }
  if (app.installed === true) {
    return {
      button: null,
      text: 'Installed',
      hint: app.off
        ? 'window.appId is "off": skydeck window opens the plain window.'
        : 'skydeck window opens it.',
    };
  }
  if (inTab) {
    return {
      button: null,
      text: 'Not from this tab',
      hint: 'Run skydeck window and install it there.',
    };
  }
  return {
    button: null,
    text: 'Not offered now',
    hint: 'Press F5 and look here again. If it stays so, the install guide says what to do.',
  };
}
