/**
 * Issue #235 (S2 5.2, 16.3): what `skydeck doctor` shares when it names the variables the window's
 * server's copy of the environment lacks, or has with another value: the asking command's key and
 * the words of the line. Names only: no value reaches this module.
 */

import type { Platform } from '../platform/types.ts';
import { sanitize } from '../text/sanitize.ts';

/** How many names a line lists before it says how many more there are. */
export const NAMES_SHOWN = 12;

/** The bytes of the key a command sends with `POST /env-digest` (S2 8.3). */
const KEY_BYTES = 32;

/**
 * A fresh random key for one comparison. It lives in this process's memory only: never printed,
 * stored or logged. A command asks the route with it at most once.
 */
export function newKey(platform: Pick<Platform, 'randomBytes'>): Uint8Array {
  return platform.randomBytes(KEY_BYTES);
}

/** Which side was compared with the copy: this terminal, or a fresh login shell of the window. */
export type ComparedSide = 'terminal' | 'fresh-shell';

/**
 * The one line that names `names` (sorted, not empty): how many, the first NAMES_SHOWN of them
 * sanitised and joined by `, ` (`, and <n> more` after them), that sessions started from the
 * window do not get them, and how to apply them.
 */
export function differenceLine(side: ComparedSide, names: readonly string[]): string {
  const shown = names.slice(0, NAMES_SHOWN).map(sanitize).join(', ');
  const more = names.length > NAMES_SHOWN ? `, and ${names.length - NAMES_SHOWN} more` : '';
  const count = names.length === 1 ? '1 variable' : `${names.length} variables`;
  const has = side === 'terminal' ? `this terminal has ${count}` : `a fresh shell has ${count}`;
  const apply =
    side === 'terminal'
      ? 'run skydeck window --restart here or in a new terminal'
      : 'open a new terminal and run skydeck window --restart';
  return `${has} the window's server lacks or has with another value: ${shown}${more}; sessions started from the window do not get them; to apply: ${apply}, then restart the sessions that need it`;
}
