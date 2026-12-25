// `skydeck ls` and the new sessions of the window that have not reported yet (design 7.2, 7.4, 7.5;
// S2 7.5): the store does not know them, so `ls` asks the window's server — here the fake serve of
// test/fixtures/fake-serve, whose terminals FAKE_SERVE_OPENED gives, on a real test platform.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import type { SessionJson } from '../../../src/cli/output.ts';
import type { Net } from '../../../src/platform/types.ts';
import { S1, S2, S3, SEC, fakeRunner, runResult } from '../../helpers/platform.ts';
import { userRecord, writeTranscript } from '../../helpers/session-files.ts';
import { hookInput, spoolName, spoolText } from '../../helpers/spool.ts';
import { liveProcess, runOn, startFakeServe, windowMachine } from '../../helpers/window-machine.ts';
import type { WindowMachine } from '../../helpers/window-machine.ts';

const NO_ANSWER =
  "skydeck: the window's server did not answer; sessions that are still starting are not listed\n";
const SERVER_STARTS =
  "skydeck: the window's server is starting; sessions that are still starting may be missing\n";

/** A machine whose window's server lists terminals opened for `opened`. */
async function withServer(t: TestContext, opened: unknown[]): Promise<WindowMachine> {
  const m = windowMachine(t);
  await startFakeServe(t, m, { FAKE_SERVE_OPENED: JSON.stringify(opened) });
  return m;
}

async function sessions(m: WindowMachine, ...args: string[]): Promise<SessionJson[]> {
  const r = await runOn(m, ['ls', '--json', ...args]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, '');
  return (JSON.parse(r.stdout) as { sessions: SessionJson[] }).sessions;
}

/** A hook event of process `line` for `sessionId`, waiting in the spool. */
function hook(
  m: WindowMachine,
  event: 'SessionStart' | 'SessionEnd',
  sessionId: string,
  line: { pid: number; procStart: number; bootId: string },
  agoNs: bigint,
): void {
  const fields = {
    event,
    timeNs: m.platform.clock.nowNs() - agoNs,
    pid: line.pid,
    procStart: line.procStart,
    bootId: line.bootId,
    input: hookInput(
      event,
      sessionId,
      event === 'SessionStart' ? { source: 'startup' } : { reason: 'other' },
    ),
  };
  mkdirSync(m.deck.places.spoolDir, { recursive: true });
  writeFileSync(join(m.deck.places.spoolDir, spoolName(fields, 1)), spoolText(fields));
}

describe('ls: new sessions of the window that have not reported', () => {
  test('one in its time is "starting", one past it "needs you: not ready", with label and group', async (t) => {
    const m = await withServer(t, [
      { sessionId: S1, label: 'first child' },
      { sessionId: S2, notReported: true },
    ]);
    m.deck.store.updateMeta(S1, { label: 'first child', group: 'ABC-1' }, 1n);

    const r = await runOn(m, ['ls']);
    assert.equal(r.code, 0);
    assert.equal(r.stderr, '');
    assert.match(
      r.stdout,
      /^ABC-1\n {2}starting {4}first child +\d+s {2}0b5f3c1e\n\nno group\n {2}starting {4}new session in \S+ +\d+s {2}needs you: not ready {2}1c6a4d2f\n$/,
    );

    const [first, second, ...more] = await sessions(m);
    assert.equal(more.length, 0);
    assert.deepEqual(
      [first?.id, first?.label, first?.group, first?.state, first?.asks, first?.starting],
      [S1, 'first child', 'ABC-1', 'running', null, 'starting'],
    );
    assert.deepEqual(
      [second?.id, second?.label, second?.group, second?.state, second?.asks, second?.starting],
      [S2, null, null, 'running', null, 'not-ready'],
    );
    assert.equal(second?.dir, '/home/dev/projects/demo');
  });

  test('a session that runs by the store is listed once, as the store has it', async (t) => {
    const m = await withServer(t, [{ sessionId: S1, label: 'x', notReported: true }]);
    const { line } = await liveProcess(t, m);
    hook(m, 'SessionStart', S1, line, 5n * SEC);
    const list = await sessions(m);
    assert.deepEqual(
      list.map((one) => [one.id, one.state, one.starting]),
      [[S1, 'running', null]],
    );
  });

  test('a start and an end that are both stored: one row, the starting one', async (t) => {
    const m = await withServer(t, [{ sessionId: S1, label: 'x' }]);
    const { line } = await liveProcess(t, m);
    writeTranscript(m, S1, [userRecord(S1, m.platform.clock.nowNs() - 4n * SEC)]);
    hook(m, 'SessionStart', S1, line, 5n * SEC);
    hook(m, 'SessionEnd', S1, line, 3n * SEC);
    const list = await sessions(m);
    assert.deepEqual(
      list.map((one) => [one.id, one.starting]),
      [[S1, 'starting']],
    );
  });

  test('not listed: an ended terminal, one that shows a session, one opened for a resume', async (t) => {
    const m = await withServer(t, [
      { sessionId: S1, state: 'ended' },
      { sessionId: S2, shown: S2 },
      { sessionId: S3, kind: 'resume' },
    ]);
    assert.deepEqual(await sessions(m), []);
  });

  test('a label, a group and a directory with escape sequences are printed without them', async (t) => {
    const m = await withServer(t, [
      { sessionId: S1, label: 'a\x1b[31mred\x07', notReported: true },
      { sessionId: S2, dir: '/tmp/\x1b[2Jx' },
    ]);
    m.deck.store.updateMeta(S1, { group: 'g\x1b[1mroup' }, 1n);
    const r = await runOn(m, ['ls']);
    assert.match(r.stdout, /^group\n {2}starting {4}ared /);
    assert.match(r.stdout, /new session in \/tmp\/x /);
    assert.doesNotMatch(r.stdout, /[\x00-\x09\x0b-\x1f\x7f-\x9f]/);
  });

  test('--refresh asks the server once', async (t) => {
    const m = await withServer(t, [{ sessionId: S1 }]);
    const asked: string[] = [];
    const net: Net = {
      ...m.platform.net,
      requestUnix(path, request) {
        asked.push(`${request.path} ${request.timeoutMs}`);
        return m.platform.net.requestUnix(path, request);
      },
    };
    const runner = fakeRunner(() => runResult({ stdout: '{}' }));
    const r = await runOn(m, ['ls', '--refresh'], { net, runner });
    assert.match(r.stdout, / 0b5f3c1e\n/);
    assert.deepEqual(asked, ['/status 1000']);
  });
});

describe('ls: the window’s server', () => {
  test('none, or a socket nothing listens on: the list as before, nothing said', async (t) => {
    const m = windowMachine(t);
    assert.deepEqual(await sessions(m), []);
    const fake = await startFakeServe(t, m, {
      FAKE_SERVE_OPENED: JSON.stringify([{ sessionId: S1 }]),
    });
    fake.child.kill('SIGKILL');
    await fake.exited;
    assert.deepEqual(await sessions(m), []);
  });

  test('one that does not answer, or fails: the list, a line on stderr, exit 0', async (t) => {
    for (const env of [{ FAKE_SERVE_MODE: 'silent' }, { FAKE_SERVE_OPENED: '["fail"]' }]) {
      const m = windowMachine(t);
      await startFakeServe(t, m, env as unknown as Record<string, string>);
      const r = await runOn(m, ['ls']);
      assert.deepEqual([r.code, r.stdout, r.stderr], [0, 'no sessions\n', NO_ANSWER]);
    }
  });

  test('one that is starting: the rows it has, and that some may be missing', async (t) => {
    const m = windowMachine(t);
    await startFakeServe(t, m, {
      FAKE_SERVE_STARTING_MS: '60000',
      FAKE_SERVE_OPENED: JSON.stringify([{ sessionId: S1 }]),
    });
    const r = await runOn(m, ['ls']);
    assert.equal(r.code, 0);
    assert.match(r.stdout, / 0b5f3c1e\n/);
    assert.equal(r.stderr, SERVER_STARTS);
  });

  test('an older one, which does not say what a terminal was opened for: nothing added', async (t) => {
    const m = windowMachine(t);
    await startFakeServe(t, m, { FAKE_SERVE_TERMINALS: '2' });
    assert.deepEqual(await sessions(m), []);
  });
});
