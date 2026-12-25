/**
 * A session that starts other sessions (S2 11.4): `POST /new` with a `caller`, which `skydeck new`
 * sends when a Claude Code session ran it. Who the caller is, is found here and never taken from
 * the request: from the command's own process up through `/proc` to the program of a terminal of the
 * window. Then the limits, before anything is prepared or stored: a child leads nobody, no task and
 * only listed flags, a label that is free, at most MAX_CHILDREN running children, enough memory.
 *
 * Who leads whom is one `kv` entry of ids (S2 10.2), written before the child's terminal is
 * spawned. A process gets a new session id at `/clear`, and a Restart or a restore then opens a
 * terminal for that id alone; so ids are compared by their root (`rootOf`).
 *
 * The checks and the reservation run without an `await`: a terminal's `open()` waits before it
 * spawns, and of two starts at once the second must see the first.
 */
import { ledFlagsRefusal } from '../claude/launch.ts';
import { isSessionId } from '../claude/session-id.ts';
import { SkydeckError } from '../platform/errors.ts';
import type { Deck } from '../sessions/deck.ts';
import { cleanGroup, cleanLabel } from '../sessions/labels.ts';
import { SHORT_ID_LENGTH } from '../sessions/list.ts';
import type { ListRow } from '../sessions/list.ts';
import { loadRows } from '../sessions/load.ts';
import { memoryShort } from '../sessions/memory.ts';
import { refresh } from '../sessions/refresh.ts';
import type { Store } from '../store/store.ts';
import type { KvKey, LinkRow } from '../store/types.ts';
import { sanitize } from '../text/sanitize.ts';
import type { TerminalHub, TerminalInfo } from './hub.ts';
import type { Launched, Launches } from './launches.ts';
import { holderPlace } from './mapping.ts';
import type { NewRequest } from './protocol.ts';
import { MAY_START } from './view/sections.ts';

export const LED_KEY: KvKey = 'window_led_sessions';

/** How many running sessions one session may lead. */
const MAX_CHILDREN = 4;
/** A label or a group is a name, not a place for a task. */
const MAX_NAME = 80;
/** The newest entries kept. */
const MAX_ENTRIES = 200;
const TERMINAL_ID = /^[0-9a-f]{12}$/;

const USAGE = 2;
const REFUSED = 4;

/** The refusal of a caller that is in no terminal of the window; the command says it too, when it
 *  cannot read its own process. */
export const UNKNOWN_CALLER =
  'skydeck cannot tell which session of the window this command belongs to, so it starts nothing';

/** `leader` started `child` from the terminal `term`. */
export interface Led {
  child: string;
  leader: string;
  term: string;
}

/** The entries of a stored text, oldest first; what is not well formed is left out. */
export function parseLed(text: string | null): Led[] {
  let value: unknown;
  try {
    value = JSON.parse(text ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return (value as unknown[]).flatMap((one) => {
    if (typeof one !== 'object' || one === null) return [];
    const { child, leader, term } = one as Record<string, unknown>;
    return typeof child === 'string' &&
      isSessionId(child) &&
      typeof leader === 'string' &&
      isSessionId(leader) &&
      typeof term === 'string' &&
      TERMINAL_ID.test(term)
      ? [{ child, leader, term }]
      : [];
  });
}

/** Stores `led` (oldest first), the newest MAX_ENTRIES of it. */
export function writeLed(store: Pick<Store, 'setKv'>, led: readonly Led[]): void {
  store.setKv(LED_KEY, JSON.stringify(led.slice(-MAX_ENTRIES)));
}

/**
 * From a session id to the first session of its chain, back through the links in which the same
 * process moved on: `clear` and `fork`. Not `copy` (a session of its own) nor `switch` (another
 * session that existed already). Each id is visited once, so a loop ends.
 */
export function rootOf(links: readonly LinkRow[]): (sessionId: string) => string {
  const latest = new Map<string, LinkRow>();
  for (const link of links) {
    if (link.kind !== 'clear' && link.kind !== 'fork') continue;
    const known = latest.get(link.toSession);
    if (
      known === undefined ||
      link.timeNs > known.timeNs ||
      (link.timeNs === known.timeNs && link.eventId > known.eventId)
    ) {
      latest.set(link.toSession, link);
    }
  }
  return (sessionId) => {
    const visited = new Set([sessionId]);
    let id = sessionId;
    for (;;) {
      const from = latest.get(id)?.fromSession;
      if (from === undefined || visited.has(from)) return id;
      visited.add(from);
      id = from;
    }
  };
}

export interface LeadDeps {
  deck: Deck;
  hub: Pick<TerminalHub, 'list'>;
  launches: Pick<Launches, 'newSession'>;
  log: (line: string) => void;
}

export interface Lead {
  /** Starts a session for the session that `request.caller` belongs to, or refuses. Throws what
   *  `Launches.newSession` throws. */
  start(request: NewRequest, size: { cols: number; rows: number }): Promise<Launched>;
}

type Refusal = {
  kind: 'caller' | 'child' | 'flags' | 'label' | 'count' | 'memory';
  code: number;
  line: string;
};

/** A start that has not settled: its label is taken, and once it is prepared its session counts. */
interface Starting {
  label: string;
  sessionId: string | null;
}

/** Labels are the same without regard to case: a person tells them apart by their words. */
const folded = (label: string): string => sanitize(label).trim().normalize('NFC').toLowerCase();

const idsOf = (term: TerminalInfo): string[] =>
  term.sessionId === null ? [term.expectedSessionId] : [term.sessionId, term.expectedSessionId];

export function createLead(deps: LeadDeps): Lead {
  const { deck, hub, launches } = deps;
  const starting = new Set<Starting>();

  /** The terminal whose program the command runs under, or null when that cannot be told. */
  function callerTerminal(caller: NewRequest['caller']): TerminalInfo | null {
    if (caller === undefined) return null;
    const terminals = hub.list().filter((term) => term.program !== null && term.exit === null);
    const programs = new Map(
      terminals.flatMap(({ id, program }) =>
        program === null ? [] : [[program.pid, { procStart: program.procStart, termId: id }]],
      ),
    );
    const place = holderPlace({ process: caller }, programs, deck.platform.proc);
    return typeof place === 'string'
      ? null
      : (terminals.find((term) => term.id === place.termId) ?? null);
  }

  /** The refusal of the label or the group, or null; `cleanLabel`'s and `cleanGroup`'s words. */
  function nameRefusal(request: NewRequest): string | null {
    if (request.label === null) {
      return 'a session started by another session needs a label: --label <text>';
    }
    try {
      if ([...cleanLabel(request.label)].length > MAX_NAME) {
        return `a label here has at most ${MAX_NAME} characters`;
      }
      if (request.group !== null && [...cleanGroup(request.group)].length > MAX_NAME) {
        return `a group here has at most ${MAX_NAME} characters`;
      }
    } catch (error) {
      if (error instanceof SkydeckError) return error.message;
      throw error;
    }
    return null;
  }

  function labelTaken(label: string, rows: readonly ListRow[], open: readonly TerminalInfo[]) {
    const taken = [
      ...rows.flatMap((row) => [
        row.label,
        ...row.session.holders.map((holder) => holder.live?.name ?? null), // what sessions send to
      ]),
      ...open.map((term) => term.label),
      ...[...starting].map((one) => one.label),
    ];
    return taken.some((one) => one !== null && folded(one) === folded(label));
  }

  /** The running children of the caller, in the order they were started, each as the caller knows it:
   *  its label; without one (after a `/clear` of its own) the label its terminal was opened with, then
   *  the name other sessions send to; else its short id. */
  function runningChildren(
    led: readonly Led[],
    caller: { term: string; roots: ReadonlySet<string> },
    root: (sessionId: string) => string,
    rows: readonly ListRow[],
    open: readonly TerminalInfo[],
  ): string[] {
    const own = led.filter((one) => one.term === caller.term || caller.roots.has(root(one.leader)));
    return [...new Set(own.map((one) => root(one.child)))].flatMap((child) => {
      const row = rows.find((one) => root(one.id) === child);
      const term = open.find((one) => idsOf(one).some((id) => root(id) === child));
      if (row !== undefined || term !== undefined) {
        const names = [
          row?.label,
          term?.label,
          ...(row?.session.holders ?? []).map((holder) => holder.live?.name),
        ].map((name) => sanitize(name ?? '').trim());
        const id = row?.id ?? term?.sessionId ?? term?.expectedSessionId ?? child;
        return [names.find((name) => name !== '') ?? id.slice(0, SHORT_ID_LENGTH)];
      }
      const held = [...starting].find(
        (one) => one.sessionId !== null && root(one.sessionId) === child,
      );
      return held === undefined ? [] : [sanitize(held.label).trim()];
    });
  }

  /** The limits, in their order; the caller's terminal when none is met. */
  function check(request: NewRequest): Refusal | TerminalInfo {
    const terminal = callerTerminal(request.caller);
    if (terminal === null) {
      return {
        kind: 'caller',
        code: REFUSED,
        line: UNKNOWN_CALLER,
      };
    }
    // A `/clear` whose event still waits in the spool counts.
    refresh(deck);
    const rows = loadRows(deck).filter((row) => row.state !== 'not-running');
    const open = hub.list().filter((term) => MAY_START.has(term.state));
    const root = rootOf(deck.store.links());
    const led = parseLed(deck.store.getKv(LED_KEY));
    const roots = new Set(idsOf(terminal).map(root));
    if (led.some((one) => roots.has(root(one.child)))) {
      return {
        kind: 'child',
        code: REFUSED,
        line: 'this session was started by another session, so it cannot start sessions itself',
      };
    }
    const flags = ledFlagsRefusal(request.flags);
    if (flags !== null) return { kind: 'flags', code: USAGE, line: flags };
    const name = nameRefusal(request);
    if (name !== null) return { kind: 'label', code: USAGE, line: name };
    if (labelTaken(request.label ?? '', rows, open)) {
      return {
        kind: 'label',
        code: USAGE,
        line: 'a running session is already called that; choose another label',
      };
    }
    const children = runningChildren(led, { term: terminal.id, roots }, root, rows, open);
    if (children.length >= MAX_CHILDREN) {
      // More than the limit: some were brought back by a resume or a restore, which are not counted.
      const most = children.length === MAX_CHILDREN ? 'the most' : `more than the ${MAX_CHILDREN}`;
      return {
        kind: 'count',
        code: REFUSED,
        line:
          `this session already leads ${children.length} running sessions, ${most} a session may lead: ` +
          `${children.join(', ')}. A finished one counts until it is ended: ` +
          'send one of them the work, or ask your user to end one in the window',
      };
    }
    const memory = memoryShort(deck);
    return memory === null
      ? terminal
      : { kind: 'memory', code: REFUSED, line: `${memory}; nothing was started` };
  }

  return {
    async start(request, size) {
      const checked = check(request);
      if ('line' in checked) {
        deps.log(`new: refused (${checked.kind})`);
        return { code: checked.code, lines: [checked.line], refused: true, sessionId: null };
      }
      const own: Starting = { label: request.label ?? '', sessionId: null };
      starting.add(own);
      try {
        return await launches.newSession(request, size, {
          prepared(sessionId) {
            writeLed(deck.store, [
              ...parseLed(deck.store.getKv(LED_KEY)),
              {
                child: sessionId,
                leader: checked.sessionId ?? checked.expectedSessionId,
                term: checked.id,
              },
            ]);
            own.sessionId = sessionId;
          },
        });
      } finally {
        starting.delete(own);
      }
    },
  };
}
