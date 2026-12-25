// The window's panels (S2 12.6, 15.6), the parts without a page: their words, the panel's width,
// and the check of what a panel's frame posts. A panel can post anything, and one message the
// server refuses would close the window's whole connection, so nothing of a panel's goes on
// before it passed here. Pure: node:test and the root type check load it
// (test/web/panels-text.test.ts).

/** @import { PanelView } from '../src/window/protocol.ts' */

/** The page's localStorage: the panel's width in whole px; absent while it has the default. */
export const PANEL_WIDTH_KEY = 'skydeck-panel-width';
/** panels.css holds the shown width with the same numbers (the unit test holds them equal). */
export const MIN_WIDTH = 240;
export const DEFAULT_SHARE = 0.4;
export const BAR_WIDTH = 6;
/** What a wide panel leaves the right side; in a narrow window MIN_WIDTH comes first. */
export const RIGHT_ROOM = 320;
export const BAR_TITLE =
  'Drag to change the width of the panel. Double-click: back to its first width.';

/** What the server takes of one `skydeck.send` (src/window/protocol.ts, MAX_PANEL_LINE_BYTES). */
export const MAX_SEND_BYTES = 16 * 1024;
export const MAX_SENDS_PER_SECOND = 50;
/** S2 9.6: the longest address skydeck opens. */
export const MAX_ADDRESS = 2048;
const MAX_NOTE = 300;
/** An address is shown with this many characters around the cut in its middle. */
const SHOWN_START = 40;
const SHOWN_END = 20;

export const RELOADED = 'the panel reloaded its page; press Reload';
export const NOT_CONNECTED = 'not connected';
export const TOO_MANY = `the panel sent more than ${MAX_SENDS_PER_SECOND} messages in a second; some were left out`;

const utf8 = new TextEncoder();

/**
 * The width a stored value stands for: a whole number, at least MIN_WIDTH; else null.
 * @param {unknown} value
 * @returns {number | null}
 */
export function widthOf(value) {
  return typeof value === 'string' && /^[0-9]{1,5}$/.test(value)
    ? Math.max(MIN_WIDTH, Number(value))
    : null;
}

/**
 * A dragged width, whole and within what panels.css shows beside a list of `list` px.
 * @param {number} width
 * @param {number} windowWidth
 * @param {number} list
 * @returns {number}
 */
export function held(width, windowWidth, list) {
  const most = windowWidth - list - BAR_WIDTH - RIGHT_ROOM;
  return Math.max(MIN_WIDTH, Math.floor(Math.min(width, most)));
}

/**
 * A program as a command line reads: a word with anything but plain characters in quotes.
 * @param {readonly string[]} words
 * @returns {string}
 */
export function programText(words) {
  return words
    .map((word) =>
      /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", String.raw`'\''`)}'`,
    )
    .join(' ');
}

/**
 * @param {Pick<PanelView, 'state'>} view
 * @param {boolean} open  whether this window shows it
 * @returns {string}
 */
export function stateText(view, open) {
  switch (view.state) {
    case 'new':
      return 'new · off';
    case 'off':
      return 'off';
    case 'changed':
      return 'off: it changed';
    case 'on':
      return open ? 'open' : 'on';
  }
}

/**
 * What turning a panel on means, line by line: a label and its text.
 * @param {Pick<PanelView, 'program' | 'folder' | 'from'>} view
 * @returns {[string, string][]}
 */
export function askLines(view) {
  return [
    ['Runs', view.program === null ? 'no program, only its page' : programText(view.program)],
    ['In', view.folder],
    ['From', view.from ?? 'this folder; skydeck did not fetch it'],
  ];
}
export const RIGHTS = 'It runs with your rights.';

/**
 * A `skydeck.send`'s value as the line the server takes, or why it is left out.
 * @param {unknown} value
 * @returns {{ line: string } | { note: string }}
 */
export function sendLine(value) {
  let line;
  try {
    line = JSON.stringify(value);
  } catch {
    // a cycle, a BigInt
  }
  if (typeof line !== 'string') {
    return { note: 'the panel sent something that is not JSON; it was left out' };
  }
  if (utf8.encode(line).length > MAX_SEND_BYTES) {
    return { note: 'the panel sent a message longer than 16 KB; it was left out' };
  }
  return { line };
}

/**
 * The address a `skydeck.open` offers, or why it does not.
 * @param {unknown} url
 * @returns {{ href: string } | { note: string }}
 */
export function linkOffer(url) {
  const parsed = typeof url === 'string' ? URL.parse(url) : null;
  if (parsed?.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') {
    return { note: 'the panel offered a link that is not a plain https address; it was left out' };
  }
  if (parsed.href.length > MAX_ADDRESS) {
    return { note: `the panel offered a link longer than ${MAX_ADDRESS} characters` };
  }
  return { href: parsed.href };
}

/**
 * An address cut in its middle; where it leads (its scheme and host) stays whole.
 * @param {string} href
 * @returns {string}
 */
export function shownAddress(href) {
  const start = Math.max(SHOWN_START, new URL(href).origin.length + 1);
  return href.length <= start + SHOWN_END + 1
    ? href
    : `${href.slice(0, start)}…${href.slice(-SHOWN_END)}`;
}

/**
 * A panel's own error as a note.
 * @param {unknown} text
 * @returns {string}
 */
export function errorNote(text) {
  return typeof text === 'string' ? text.slice(0, MAX_NOTE) : 'an error in the panel';
}

/**
 * Lets at most MAX_SENDS_PER_SECOND through in any second.
 * @returns {(nowMs: number) => boolean}
 */
export function sendLimit() {
  /** @type {number[]} */
  let times = [];
  return (now) => {
    times = times.filter((at) => now - at < 1000);
    if (times.length >= MAX_SENDS_PER_SECOND) return false;
    times.push(now);
    return true;
  };
}
