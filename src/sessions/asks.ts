// Whether a session asks its user something now (design 6.2): a dialog of Claude Code is open, a
// permission question or a question of its own. A pure function of the row's holders.
import { sanitize } from '../text/sanitize.ts';
import type { DerivedSession } from './types.ts';

export interface Asks {
  /** true: a dialog is open; false: none is, or the session does not run; null: not known. */
  asks: boolean | null;
  /** Claude Code's words for what it waits for, sanitised; null when it gives none. */
  detail: string | null;
}

/**
 * The live-session file says `waiting` exactly while a dialog is open (`idle` is a turn that
 * ended), so the status decides, not `waitingFor`. A running session none of whose holders has a
 * file with a status skydeck knows is not known to ask or not to.
 */
export function asksOf(session: Pick<DerivedSession, 'state' | 'holders'>): Asks {
  const asking = session.holders.find((holder) => holder.live?.status === 'waiting');
  if (asking !== undefined) {
    const detail = sanitize(asking.live?.waitingFor ?? '').trim();
    return { asks: true, detail: detail === '' ? null : detail };
  }
  const known =
    session.state === 'not-running' ||
    session.holders.some((holder) => ['busy', 'idle'].includes(holder.live?.status ?? ''));
  return { asks: known ? false : null, detail: null };
}
