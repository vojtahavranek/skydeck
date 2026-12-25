// The new sessions of the window that have not reported yet, for `skydeck ls` (design 7.2, S2 7.5):
// the store does not know them (Claude Code runs no hook before its folder is trusted), only the
// window's server does, so `ls` asks it. Without a server there are none, and nothing is said.
import type { Deck } from '../sessions/deck.ts';
import type { ListRow } from '../sessions/list.ts';
import { startingRow } from '../sessions/starting-row.ts';
import { sanitize } from '../text/sanitize.ts';
import { controlClient, ServerAbsentError } from '../window/client.ts';
import type { StatusAnswer } from '../window/protocol.ts';
import { resolveRuntimeDir, runtimeFiles } from '../window/runtime.ts';
import { MAY_START } from '../window/view/sections.ts';

type Opened = NonNullable<StatusAnswer['terminals'][number]['opened']>;

export interface Starting {
  /** What the terminals without a session were opened for (`new` only). */
  opened: Opened[];
  /** Why some may be missing, a line for stderr; null when none is. */
  problem: string | null;
}

/** `ls` is not to hang on a server that does not answer. */
const STATUS_MS = 1000;

const NO_ANSWER =
  "the window's server did not answer; sessions that are still starting are not listed";
const SERVER_STARTS =
  "the window's server is starting; sessions that are still starting may be missing";

/** Asks the window's server once. Never throws: whatever fails is the `problem`. */
export async function askStarting(deck: Deck): Promise<Starting> {
  const { platform } = deck;
  let status: StatusAnswer;
  try {
    const sock = runtimeFiles(resolveRuntimeDir(deck, 'follow').dir).serverSock;
    if (platform.files.stat(sock) === null) {
      return { opened: [], problem: null };
    }
    status = await controlClient(platform.net, sock).status(STATUS_MS);
  } catch (error) {
    return { opened: [], problem: error instanceof ServerAbsentError ? null : NO_ANSWER };
  }
  const opened = status.terminals.flatMap((terminal) =>
    terminal.opened?.kind === 'new' &&
    terminal.sessionId === null &&
    (MAY_START as ReadonlySet<string>).has(terminal.state)
      ? [terminal.opened]
      : [],
  );
  return { opened, problem: status.starting === true ? SERVER_STARTS : null };
}

/**
 * `rows` with a row for each of `opened` whose session does not run by the store: in place of the
 * row of its id when there is one (a start and an end that are both stored), so that no session is
 * listed twice. The program runs, so the row does; its group is the one stored for the id.
 */
export function withStarting(
  rows: readonly ListRow[],
  opened: readonly Opened[],
  groupOf: (sessionId: string) => string | null,
): ListRow[] {
  const running = new Set(rows.filter((row) => row.state !== 'not-running').map((row) => row.id));
  const added = new Map<string, ListRow>();
  for (const one of opened) {
    if (running.has(one.sessionId)) continue;
    const row = startingRow({
      id: one.sessionId,
      label: one.label,
      dir: one.dir,
      openedNs: BigInt(one.openedNs),
    });
    const group = sanitize(groupOf(one.sessionId) ?? '').trim();
    added.set(one.sessionId, {
      ...row,
      group: group === '' ? null : group,
      groupSource: group === '' ? null : 'meta',
      state: 'running',
      session: { ...row.session, state: 'running' },
      starting: one.notReported ? 'not-ready' : 'starting',
    });
  }
  return [...rows.filter((row) => !added.has(row.id)), ...added.values()];
}
