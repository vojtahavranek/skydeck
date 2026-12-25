// The row of a new session whose program runs in the window and which has not reported yet, so that
// the store knows no session of its id (S2 7.5): the window's list and `skydeck ls` show the same.
import type { Ns } from '../platform/types.ts';
import { sanitize } from '../text/sanitize.ts';
import { SHORT_ID_LENGTH } from './list.ts';
import type { ListRow } from './list.ts';
import type { DerivedSession } from './types.ts';

/**
 * A8 / A28: the new session's id, titled with the label or "new session in <dir>", last active when
 * its terminal was opened. It is a list row like the others, so that the filter, the sections and
 * the payload treat it alike. `label` and `dir` are as given: they are sanitised here.
 */
export function startingRow(opened: {
  id: string;
  label: string | null;
  dir: string;
  openedNs: Ns;
}): ListRow {
  const { id, openedNs } = opened;
  const label = opened.label === null ? '' : sanitize(opened.label).trim();
  const dir = sanitize(opened.dir);
  const session: DerivedSession = {
    id,
    state: 'not-running',
    stateDetail: null,
    sinceNs: openedNs,
    lastActivityNs: openedNs,
    firstSeenNs: openedNs,
    holders: [],
    marks: [],
    continuedFrom: null,
    dir: opened.dir,
    launch: null,
    transcript: null,
    lastHolding: null,
    lastEventId: null,
    bootId: null,
    doneAtNs: null,
    hidden: false,
    parkedAtNs: null,
    parked: false,
  };
  return {
    id,
    shortId: id.slice(0, SHORT_ID_LENGTH),
    title: label === '' ? `new session in ${dir}` : label,
    titleSource: label === '' ? 'fallback' : 'label',
    label: label === '' ? null : label,
    group: null,
    groupSource: null,
    state: 'not-running',
    stateDetail: null,
    sinceNs: openedNs,
    lastActivityNs: openedNs,
    dir,
    marks: [],
    hasNote: false,
    note: null,
    continuedFrom: null,
    done: false,
    parked: false,
    prs: [],
    chip: null,
    ticket: null,
    ticketStatus: null,
    session,
  };
}
