// The settings screen's row `skydeck as an app` (S2 12.13), pure (no DOM): what it shows for the
// state the page is in, or that it is not there. web/install.js holds the state and draws it.

/** @import { AppPayload, ShortcutPayload } from '../src/window/protocol.ts' */

/**
 * @typedef {object} InstallState
 * @property {boolean} [mac]  the server runs on a Mac
 * @property {boolean} asApp  the page runs as the installed app
 * @property {boolean} [installedHere]  it was installed from this page, whose browser still runs
 * @property {boolean} offered  Edge offers the installation
 * @property {boolean} asking  Edge's question is open, or its yes is being carried out
 * @property {boolean} inTab  the page is in a browser's tab
 * @property {AppPayload} app  what the server knows
 * @property {ShortcutPayload | null} shortcut  what the server found in the Start menu
 * @property {boolean} adding  the server was asked for the shortcut and has not answered
 * @property {string | null} added  it was added while this screen is open: how to pin it
 * @property {string | null} failed  the last try while this screen is open failed: why
 */

/**
 * `install`, `add`: a button that says `text`; `asking`, `adding`: the same one, which does nothing
 * now; null: `text` alone. `refused`: the hint is the reason of a failure.
 * @typedef {object} InstallRow
 * @property {'install' | 'asking' | 'add' | 'adding' | null} button
 * @property {string} text
 * @property {string} hint
 * @property {true} [refused]
 */

const INSTALL = 'Install';
const MAC_OFFER = 'A window of its own, with skydeck’s icon and name in the Dock and in Cmd+Tab.';
// The browser `skydeck window` started itself keeps its icon; one the app starts has none.
const MAC_INSTALLED =
  'The browser’s own icon stays until you quit it: go to it, press Cmd+Q, then run skydeck window.';
const ADD = 'Add shortcut';
const COMMAND = 'skydeck window --shortcut';

/** skydeck's reason, with the command where it does not name it. @param {string} reason */
export function withCommand(reason) {
  return reason.includes(COMMAND)
    ? reason
    : `${reason}. The command for it, in a WSL terminal: ${COMMAND}`;
}

/**
 * The row in the app: the shortcut, which can start skydeck's server as Edge's icon cannot.
 * @param {InstallState} state
 * @returns {InstallRow | null}
 */
function shortcutRow({ shortcut, adding, added, failed }) {
  if (added !== null) return { button: null, text: 'Added.', hint: added };
  if (shortcut === null) return null;
  const { state, why } = shortcut;
  if (state === 'other' || state === 'foreign' || state === 'cannot') {
    return {
      button: null,
      text: state === 'cannot' ? 'No shortcut from here' : 'No shortcut yet',
      hint: withCommand(why ?? ''),
    };
  }
  if (failed !== null && !adding) {
    return { button: 'add', text: ADD, hint: withCommand(failed), refused: true };
  }
  if (state === 'this' && !adding) return null;
  return {
    button: adding ? 'adding' : 'add',
    text: ADD,
    hint: 'Start skydeck from the Windows Start menu, even when its server is off.',
  };
}

/**
 * The row for `state`; null: no row.
 * @param {InstallState} state
 * @returns {InstallRow | null}
 */
export function installRow(state) {
  const { mac, asApp, installedHere, offered, asking, inTab, app } = state;
  if (mac && installedHere) return { button: null, text: 'Installed', hint: MAC_INSTALLED };
  if (asApp) return shortcutRow(state);
  if (offered || asking) {
    return {
      button: offered ? 'install' : 'asking',
      text: INSTALL,
      hint: mac
        ? MAC_OFFER
        : 'A window of its own, with one title bar. Say no when Edge offers to pin it or to start it with Windows: Edge’s icon cannot start skydeck’s server, the shortcut of the next step can.',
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
