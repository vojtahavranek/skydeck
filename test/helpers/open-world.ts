// The test world of Open shared by the tests of moving a session of Open (F37, F42) and of
// dropping one at a place (drag and drop): sessions described by a `Spec` each, built through the
// view model's inputs, so that the blocks and the numbers are the real ones; and a seeded generator
// of such worlds for the property tests.
import assert from 'node:assert/strict';

import { NS_PER_DAY } from '../../src/platform/time.ts';
import type { DerivedSession, Holder, Mark } from '../../src/sessions/types.ts';
import type { SessionMeta } from '../../src/store/types.ts';
import type { TerminalInfo } from '../../src/window/hub.ts';
import type { RowPayload } from '../../src/window/protocol.ts';
import { planMove } from '../../src/window/reorder.ts';
import { openRows } from '../../src/window/view/build.ts';
import type { ViewInput } from '../../src/window/view/build.ts';
import { ds, meta, rows } from './derived.ts';
import { BOOT_A, SEC, T0 } from './platform.ts';

export type Input = Omit<ViewInput, 'view' | 'selected'>;
const DAY = NS_PER_DAY;

/** Session `n`'s id. */
export function sid(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

export function termId(n: number): string {
  return n.toString(16).padStart(12, '0');
}

/** One session of the test's world. */
export interface Spec {
  n: number;
  /** A terminal of the window with this slot (null: one without a slot). */
  slot?: number | null;
  group?: string;
  /** Running outside the window: in another terminal, or in Claude Code's background. */
  elsewhere?: 'other' | 'background';
  /** Not running: its terminal (when `slot` is given) ended; Recent or Earlier by its age. */
  ended?: 'week' | 'earlier';
  /** An empty copy (of session 99) running elsewhere, which only Show done lists. */
  emptyCopy?: boolean;
  /** A second terminal of the window showing the session too (a `/resume` inside a terminal),
   *  with this slot. */
  twin?: number;
  /** F42: not running; the process with this pid held it last and went on with another session
   *  (`/clear`), and still runs. */
  left?: number;
  /** F42: the pid of the process a session running elsewhere runs in (default 9000 + n). */
  pid?: number;
  /** A group from the title (`<titleGroup> …`), not from meta: an empty copy so grouped stays one
   *  the list hides (a group set by hand keeps it). */
  titleGroup?: string;
}

export function holder(sessionId: string, pid: number, background = false): Holder {
  return {
    process: { bootId: BOOT_A, pid, procStart: 500 + pid },
    sinceNs: T0,
    live: background
      ? {
          pid,
          sessionId,
          cwd: null,
          procStart: 500 + pid,
          entrypoint: 'cli',
          name: null,
          status: 'idle',
          waitingFor: null,
          updatedAtNs: null,
          statusUpdatedAtNs: null,
          background: true,
          mtimeNs: T0,
        }
      : null,
    scripted: false,
  };
}

/** The view model's input for `specs`, every terminal running unless its session ended. */
export function world(specs: readonly Spec[]): Input {
  const sessions: DerivedSession[] = [];
  const metas: SessionMeta[] = [];
  const terminals: TerminalInfo[] = [];
  const elsewhere = new Map<string, { pid: number; tty: string | null }>();
  for (const spec of specs) {
    const id = sid(spec.n);
    if (spec.group !== undefined) {
      metas.push(meta(id, { group: spec.group }));
    }
    if (spec.left !== undefined) {
      const lastHolding = {
        process: { bootId: BOOT_A, pid: spec.left, procStart: 500 + spec.left },
        alive: true,
        endedAtNs: T0 - SEC,
        endDetail: 'clear' as const,
      };
      sessions.push(ds({ id, lastActivityNs: T0 - SEC, lastHolding }));
    } else if (spec.ended !== undefined) {
      const age = spec.ended === 'week' ? DAY : 30n * DAY;
      sessions.push(ds({ id, lastActivityNs: T0 - age - BigInt(spec.n) * SEC }));
    } else if (spec.elsewhere !== undefined) {
      const pid = spec.pid ?? 9000 + spec.n;
      const copy =
        spec.emptyCopy === true
          ? {
              marks: ['continued', 'empty-copy'] as Mark[],
              continuedFrom: sid(99),
              copyOf: sid(99),
              transcript: {
                aiTitle:
                  spec.titleGroup === undefined ? 'made-up title' : `${spec.titleGroup} copy`,
                lastUserNs: null,
                lastTurnRole: null,
              },
            }
          : {};
      sessions.push(
        ds({
          id,
          state: 'running',
          holders: [holder(id, pid, spec.elsewhere === 'background')],
          ...copy,
        }),
      );
      elsewhere.set(id, { pid, tty: null });
    } else {
      sessions.push(
        ds({
          id,
          state: 'working',
          holders: [holder(id, 4000 + spec.n)],
          ...(spec.titleGroup === undefined
            ? {}
            : { transcript: { aiTitle: `${spec.titleGroup} work` } }),
        }),
      );
    }
    if (spec.twin !== undefined) {
      terminals.push({
        id: termId(100 + spec.n),
        slot: spec.twin,
        state: 'running',
        sessionId: id,
        expectedSessionId: id,
        kind: 'resume',
        label: null,
        dir: '/home/dev/projects/demo',
        program: { pid: 4100 + spec.n, procStart: 4600 + spec.n },
        openedNs: T0 - DAY + BigInt(100 + spec.n) * SEC,
        cols: 80,
        rows: 24,
        exit: null,
        notReported: false,
      });
    }
    if (spec.slot !== undefined) {
      terminals.push({
        id: termId(spec.n),
        slot: spec.slot,
        state: spec.ended === undefined ? 'running' : 'ended',
        sessionId: id,
        expectedSessionId: id,
        kind: 'resume',
        label: null,
        dir: '/home/dev/projects/demo',
        program: { pid: 4000 + spec.n, procStart: 4500 + spec.n },
        openedNs: T0 - DAY + BigInt(spec.n) * SEC,
        cols: 80,
        rows: 24,
        exit: null,
        notReported: false,
      });
    }
  }
  if (specs.some((spec) => spec.emptyCopy === true)) {
    sessions.push(ds({ id: sid(99), transcript: { aiTitle: 'made-up title' } }));
  }
  return { rows: rows(sessions, { metas }), terminals, elsewhere, nowNs: T0 };
}

/** `input` with the slots of `changes` (by terminal id; null: none) applied. */
export function applied(input: Input, changes: ReadonlyMap<string, number | null>): Input {
  return {
    ...input,
    terminals: input.terminals.map((terminal) => ({
      ...terminal,
      slot: changes.has(terminal.id) ? (changes.get(terminal.id) ?? null) : terminal.slot,
    })),
  };
}

/** Open as drawn: "n:slot" per row (slot `-` for none). */
export function drawn(input: Input): string[] {
  return openRows(input).map((row) => `${nOf(row)}:${row.slot ?? '-'}`);
}

export function nOf(row: RowPayload): number {
  return Number.parseInt(row.id.slice(-12), 16);
}

/** A small seeded generator (mulberry32), so that a failure can be run again. */
export function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** A picker of one item of a list, by `random`. */
export function picker(random: () => number): <T>(items: readonly T[]) => T {
  return <T>(items: readonly T[]): T => {
    const item = items[Math.floor(random() * items.length)];
    assert.ok(item !== undefined);
    return item;
  };
}

/**
 * A generated world of up to 14 sessions of every kind (numbered terminals, terminals without a
 * number, sessions elsewhere and in the background, empty copies, ended ones, a session two
 * terminals show), some in groups, after up to three earlier moves applied as the server applies
 * them (a kept order and new slots). `random` and `pick` go on being used by the caller.
 */
export function generatedWorld(
  random: () => number,
  pick: <T>(items: readonly T[]) => T,
): { specs: Spec[]; input: Input; earlier: number } {
  const free = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  const specs: Spec[] = [];
  const count = 1 + Math.floor(random() * 14);
  for (let n = 1; n <= count; n += 1) {
    // Group texts a title can carry too (the default group pattern: two characters or more,
    // a dash, digits): the copies below are grouped by their title, so that they stay copies
    // the list hides (review of F42).
    const group = pick(['', '', 'GG-1', 'HH-1', 'KK-1']);
    const kind = pick([
      'slot',
      'slot',
      'slot',
      'slot',
      'slotless',
      'other',
      'background',
      'copy',
      'ended',
      'twin',
    ]);
    const base: Spec = group === '' ? { n } : { n, group };
    if (kind === 'slot' && free.length > 0) {
      const at = Math.floor(random() * free.length);
      const [slot] = free.splice(at, 1);
      specs.push({ ...base, slot: slot ?? null });
    } else if (kind === 'slot' || kind === 'slotless') {
      specs.push({ ...base, slot: null });
    } else if (kind === 'other' || kind === 'background') {
      specs.push({ ...base, elsewhere: kind });
    } else if (kind === 'twin' && free.length >= 2) {
      const [slot, twin] = [
        free.splice(Math.floor(random() * free.length), 1)[0],
        free.splice(Math.floor(random() * free.length), 1)[0],
      ];
      specs.push({ ...base, slot: slot ?? null, ...(twin === undefined ? {} : { twin }) });
    } else if (kind === 'twin') {
      specs.push({ ...base, slot: null });
    } else if (kind === 'copy') {
      specs.push({
        n,
        ...(group === '' ? {} : { titleGroup: group }),
        elsewhere: 'other',
        emptyCopy: true,
      });
    } else if (free.length > 0) {
      const [slot] = free.splice(0, 1);
      specs.push({ ...base, slot: slot ?? null, ended: 'week' });
    }
  }
  let input = world(specs);
  // Earlier moves, each applied as the server applies it: a kept order and new slots.
  const earlier = Math.floor(random() * 4);
  for (let step = 0; step < earlier; step += 1) {
    const one = pick(specs);
    const plan = planMove(input, pick([true, false]), sid(one.n), pick(['up', 'down']));
    if (plan.ok) input = applied({ ...input, openOrder: plan.order }, plan.slots);
  }
  return { specs, input, earlier };
}
