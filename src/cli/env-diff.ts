/**
 * Issue #235 (S2 5.1, 5.2, 16.3): what `skydeck doctor` and `skydeck window` share when they name
 * the variables the window's server's copy of the environment lacks, or has with another value:
 * the asking command's key, the words of the line, and what `skydeck window` said last. Names
 * only: no value is printed or stored, and none leaves this process but as an HMAC under the key.
 */

import type { Platform } from '../platform/types.ts';
import type { Store } from '../store/store.ts';
import { sanitize } from '../text/sanitize.ts';
import type { ControlClient } from '../window/client.ts';
import { digestEnvironment, environmentDifference } from '../window/env-compare.ts';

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

/** S2 10.2: what `skydeck window` said last, `{ server, names }`; names only, never a value. */
export const SAID_KEY = 'window_env_diff_said';

/** How long `skydeck window` waits for `POST /env-digest`: the server has just answered a ping. */
export const WINDOW_ASK_MS = 1000;

/**
 * S2 5.1 step 1, for `skydeck window` when it found its own server running in a terminal of the
 * user's own: the variables this terminal has that the server's copy lacks, or has with another
 * value, as one line on standard error (`skydeck: ` and differenceLine), and only when the server
 * `serverId` or the list differs from the one said last (kv `window_env_diff_said`, written after
 * the line). No difference, a server before the route, a failed request or anything else: nothing
 * is printed and nothing is written. Never throws and starts no program; a store that cannot be
 * read or written does not keep the line back.
 */
export async function sayEnvironmentDifference(
  io: { stderr(text: string): void },
  deck: { platform: Pick<Platform, 'env' | 'randomBytes'>; store: Pick<Store, 'getKv' | 'setKv'> },
  serverId: string,
  client: () => Pick<ControlClient, 'envDigest'>,
): Promise<void> {
  let names: string[];
  try {
    const key = newKey(deck.platform);
    const copy = await client().envDigest(key, WINDOW_ASK_MS);
    if (copy === 'unknown-route') return;
    names = environmentDifference(digestEnvironment(deck.platform.env, key), copy);
  } catch {
    return; // advisory: the command's own result is what counts
  }
  if (names.length === 0 || saidBefore(deck.store, serverId, names)) return;
  try {
    io.stderr(`skydeck: ${differenceLine('terminal', names)}\n`);
  } catch {
    return;
  }
  try {
    deck.store.setKv(SAID_KEY, JSON.stringify({ server: serverId, names }));
  } catch {
    // A busy store: the line may come once more next time.
  }
}

/** Whether kv `window_env_diff_said` names exactly this server and these names. */
function saidBefore(
  store: Pick<Store, 'getKv'>,
  serverId: string,
  names: readonly string[],
): boolean {
  let said: unknown;
  try {
    said = JSON.parse(store.getKv(SAID_KEY) ?? 'null');
  } catch {
    return false;
  }
  if (typeof said !== 'object' || said === null || Array.isArray(said)) return false;
  const { server, names: before } = said as { server?: unknown; names?: unknown };
  return (
    server === serverId &&
    Array.isArray(before) &&
    before.length === names.length &&
    before.every((name, i) => name === names[i])
  );
}
