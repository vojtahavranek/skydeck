// Sessions on a Mac, from what its programs print (src/platform/mac.ts, made-up answers): the
// hook's spool file and Claude Code's live file name one process, a restart gives a boot id that
// brings the restore offer, and the arguments read from a process tell its flags and a copy.
import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import { isLiveFileTrusted, readLiveFiles } from '../../src/claude/live.ts';
import { macProc } from '../../src/platform/mac.ts';
import type { Proc } from '../../src/platform/types.ts';
import type { Deck } from '../../src/sessions/deck.ts';
import { ingestSpool } from '../../src/sessions/ingest.ts';
import { reconcile } from '../../src/sessions/reconcile.ts';
import { refresh } from '../../src/sessions/refresh.ts';
import {
  RESTORE_ORDER_KEY,
  formatRememberedOrder,
  parseRememberedOrder,
  rememberOrder,
} from '../../src/sessions/restore-order.ts';
import { restorePlan } from '../../src/sessions/restore.ts';
import { parsePageMessage } from '../../src/window/protocol.ts';
import { bannerPayload } from '../../src/window/view/banner.ts';
import { deckWith, testDeck } from '../helpers/deck.ts';
import type { TestDeck } from '../helpers/deck.ts';
import { S1, S2, SEC, T0 } from '../helpers/platform.ts';
import { HOUR, addSession, restoreDeck, sid } from '../helpers/restore.ts';

/** As `sysctl` prints it: in upper case. */
const BEFORE = '6C1D2E3F-4A5B-4C6D-8E7F-9A0B1C2D3E4F';
const AFTER = '7D2E3F4A-5B6C-4D7E-9F8A-0B1C2D3E4F5A';
const PID = 4242;
const LSTART = 'Thu Nov 12 08:59:58 2026';
const START = Date.UTC(2026, 10, 12, 8, 59, 58) / 1000;

/** A Mac started as `boot` on which `claude` alone runs with `argv`, or nothing (null). */
function mac(boot: string, argv: readonly string[] | null, asked: () => void = () => {}): Proc {
  const running = argv === null ? '' : ` ${PID}     1 ttys003  ${LSTART}    \n`;
  const answer = (stdout: string) => ({ code: 0, stdout, stderr: '' });
  return macProc(
    (command) =>
      answer(
        command === '/usr/sbin/sysctl'
          ? `${boot}\n`
          : `    1     0 ??       ${LSTART}    \n${running}`,
      ),
    () => 0,
    (pid) => pid === 1 || (pid === PID && argv !== null),
    () => {
      asked();
      return answer(Buffer.from((argv ?? []).map((arg) => `${arg}\0`).join('')).toString('hex'));
    },
  );
}

const fixture = (name: string): string =>
  fileURLToPath(new URL(`../fixtures/claude/${name}`, import.meta.url));

/** `test`'s deck on a Mac that runs `argv`, with the live file of that process. */
function running(t: TestContext, argv: readonly string[]): { d: TestDeck; deck: Deck } {
  const d = testDeck(t);
  const live = join(d.deck.places.claudeHome, 'sessions', `${PID}.json`);
  copyFileSync(fixture('sessions/mac-busy.json'), live);
  const seconds = Number(T0 / SEC) - 10; // reconcile leaves one just written for later
  utimesSync(live, seconds, seconds);
  return { d, deck: onThisMac(d.deck, mac(BEFORE, argv)) };
}

function onThisMac(deck: Deck, proc: Proc): Deck {
  const { platform, ...rest } = deckWith(deck, { proc });
  return { ...rest, platform: { ...platform, system: 'mac' } };
}

describe('sessions on a Mac', () => {
  test('the hook’s spool file and the live file name the same process, which runs', (t) => {
    const { deck } = running(t, ['claude', '--verbose']);
    const name = '1794474000000000000-4242-1.ev';
    writeFileSync(
      join(deck.places.spoolDir, name),
      readFileSync(fixture(`spool-mac/${name}`), 'utf8'),
    );
    ingestSpool(deck);
    const [event, ...more] = deck.store.events();
    assert.equal(more.length, 0);
    assert.deepEqual(
      [event?.sessionId, event?.pid, event?.procStart, event?.bootId, event?.argv],
      [S1, PID, START, BEFORE.toLowerCase(), null],
    );
    const [live] = readLiveFiles(deck.platform.files, deck.places.claudeHome);
    assert.ok(live !== undefined);
    assert.equal(live.procStart, START);
    assert.equal(isLiveFileTrusted(live, deck.platform.proc), true);
    // The hook read no command: reconcile stores it, once, for the same process.
    assert.deepEqual(reconcile(deck), { observed: 1 });
    assert.deepEqual(reconcile(deck), { observed: 0 });
    const observed = deck.store.events()[1];
    assert.deepEqual(
      [observed?.sessionId, observed?.procStart, observed?.argv],
      [S1, START, ['claude', '--verbose']],
    );
  });

  test('a session that ended while its program still runs stays ended: its command is not stored then', (t) => {
    const { deck } = running(t, ['claude', '--verbose']);
    const name = '1794474000000000000-4242-1.ev';
    const start = readFileSync(fixture(`spool-mac/${name}`), 'utf8');
    const end = start
      .replace('event=SessionStart', 'event=SessionEnd')
      .replace('time_ns=1794474000000000000', 'time_ns=1794474000000000001');
    assert.notEqual(end, start);
    writeFileSync(join(deck.places.spoolDir, name), start);
    writeFileSync(join(deck.places.spoolDir, '1794474000000000001-4242-2.ev'), end);
    ingestSpool(deck);
    assert.deepEqual(
      deck.store.events().map((event) => event.kind),
      ['start', 'end'],
    );
    assert.deepEqual(reconcile(deck), { observed: 0 });
  });

  test('after a restart: the sessions that ran are offered, in the window’s order; "Not now" takes the boot id', (t) => {
    const d = restoreDeck(t);
    const boot = BEFORE.toLowerCase();
    addSession(d, sid(1), { boot, pid: 101, startNs: T0 - HOUR });
    addSession(d, sid(2), { boot, pid: 102, startNs: T0 - HOUR + SEC });
    refresh(d.deck);
    const before = deckWith(d.deck, { proc: mac(BEFORE, null) });
    assert.deepEqual(restorePlan(before, false).entries, [], 'no restart: no offer');
    before.store.setKv(
      RESTORE_ORDER_KEY,
      formatRememberedOrder(
        rememberOrder([], before.platform.proc.bootId() ?? '', [sid(1), sid(2)], () => true),
      ),
    );
    assert.equal(parseRememberedOrder(before.store.getKv(RESTORE_ORDER_KEY))[0]?.bootId, boot);

    const plan = restorePlan(deckWith(d.deck, { proc: mac(AFTER, null) }), false);

    assert.deepEqual(
      plan.entries.map((entry) => [entry.row.id, entry.bootId, entry.preselected]),
      [
        [sid(1), boot, true],
        [sid(2), boot, true],
      ],
    );
    const banner = bannerPayload({ plan, dismissedBootId: null, running: false });
    assert.equal(banner?.bootId, boot);
    assert.equal(banner.entries.length, 2);
    const dismiss = { t: 'act', id: 1, kind: 'dismiss-restore', bootId: banner.bootId };
    assert.equal(parsePageMessage(JSON.stringify(dismiss)).ok, true);
  });

  test('a session no hook reported: its flags are the process’s, exactly', (t) => {
    const { deck } = running(t, ['claude', '--verbose', '--append-system-prompt', 'a "b"\nč']);
    assert.deepEqual(reconcile(deck), { observed: 1 });
    assert.deepEqual(deck.store.events()[0]?.argv, [
      'claude',
      '--verbose',
      '--append-system-prompt',
      'a "b"\nč',
    ]);
    assert.deepEqual(deck.store.links(), []);
  });

  test('a copy that runs is told from its original by its arguments', (t) => {
    const { deck } = running(t, ['claude', '--fork-session', '--resume', S2]);
    assert.deepEqual(reconcile(deck), { observed: 1 });
    assert.deepEqual(
      deck.store.links().map((link) => [link.kind, link.fromSession, link.toSession]),
      [['copy', S2, S1]],
    );
  });

  test('the next command asks for no arguments that are stored; for a session new to the process it does', (t) => {
    const { d, deck } = running(t, ['claude', '--verbose']);
    assert.deepEqual(reconcile(deck), { observed: 1 });
    let asked = 0;
    const count = (): void => void asked++;
    const next = onThisMac(d.deck, mac(BEFORE, ['claude', '--verbose'], count));
    assert.deepEqual(reconcile(next), { observed: 0 });
    assert.equal(asked, 0);

    const live = join(d.deck.places.claudeHome, 'sessions', `${PID}.json`);
    writeFileSync(live, readFileSync(live, 'utf8').replace(S1, S2));
    utimesSync(live, Number(T0 / SEC) - 5, Number(T0 / SEC) - 5);
    assert.deepEqual(reconcile(next), { observed: 1 });
    assert.equal(asked, 1);
  });
});
