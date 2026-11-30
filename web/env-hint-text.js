// Issue #234 (S2 5.2, 12.1): the words of the bar that says a startup file of the login shell
// changed after the window's server took its environment, in parts as web/update-text.js's
// `awayParts` gives them (a part with `code` is drawn as code; one with `whole` too is never broken
// across lines: the command, while a long path may wrap). Pure: no DOM, no clock — the
// caller gives its `now` in milliseconds and its time zone. The server's texts are put into the
// sentence as they are; the page decides nothing.

import { dateTime } from './banner-text.js';

/** @import { EnvHintPayload } from '../src/window/protocol.ts' */

/**
 * The bar's text: the file, when the environment was taken, what that means, and what to do.
 * Without a readable time the parenthesis is left out.
 * @param {EnvHintPayload} hint
 * @param {number} nowMs
 * @param {string} timeZone
 * @returns {{ text: string; code?: boolean; whole?: boolean }[]}
 */
export function hintParts(hint, nowMs, timeZone) {
  const when = dateTime(hint.takenAtNs, nowMs, timeZone);
  return [
    { text: hint.file, code: true },
    {
      text: ` changed after this window's server took its environment${when === '' ? '' : ` (${when})`}. New sessions here do not have the change yet. To apply it, open a new terminal and run `,
    },
    { text: 'skydeck window --restart', code: true, whole: true },
    { text: ', then restart the sessions that need it.' },
  ];
}
