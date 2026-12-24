// A session on a Mac, end to end, with the real hook, ps and sysctl: the start the hook wrote, the
// one in Claude Code's live-session file and the one skydeck reads must be the same number, or
// every session would show as not running (design 5.5). The "Claude process" is a sleep.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import { isAlive, isLiveFileTrusted, readLiveFiles } from '../../src/claude/live.ts';
import { main } from '../../src/cli/main.ts';
import { ingestSpool } from '../../src/sessions/ingest.ts';
import { loadRows } from '../../src/sessions/load.ts';
import { refresh } from '../../src/sessions/refresh.ts';
import { checkResumable } from '../../src/sessions/resume.ts';
import { testDeck } from '../helpers/deck.ts';
import type { RealTestDeck } from '../helpers/deck.ts';
import { needsMac, psField } from '../helpers/mac.ts';
import { BOOT_B, S1, S2, S3 } from '../helpers/platform.ts';

const HOOK = fileURLToPath(new URL('../../bin/skydeck-hook', import.meta.url));

async function sleeper(t: TestContext): Promise<{ pid: number; end: () => Promise<void> }> {
  const child = spawn('/bin/sleep', ['60'], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  await once(child, 'spawn');
  const ended = once(child, 'exit');
  return {
    pid: child.pid ?? 0,
    async end() {
      child.kill('SIGKILL');
      await ended;
    },
  };
}

function hook(d: RealTestDeck, event: string, sessionId: string, pid: number): void {
  const ran = spawnSync(HOOK, [event], {
    input: `${JSON.stringify({ session_id: sessionId, hook_event_name: event, source: 'startup', cwd: d.sandbox.home })}\n`,
    env: d.sandbox.env({ CLAUDE_PID: String(pid), CLAUDE_CODE_ENTRYPOINT: 'cli' }),
    encoding: 'utf8',
  });
  assert.deepEqual([ran.status, ran.stdout, ran.stderr], [0, '', '']);
}

/** A live-session file as Claude Code writes it on a Mac, settled (older than the 2 s of 5.4). */
function liveFile(d: RealTestDeck, sessionId: string, pid: number, status: string): void {
  const path = join(d.places.claudeHome, 'sessions', `${pid}.json`);
  const now = Date.now();
  writeFileSync(
    path,
    JSON.stringify({
      pid,
      sessionId,
      cwd: d.sandbox.home,
      procStart: psField(pid, 'lstart'),
      entrypoint: 'cli',
      kind: 'interactive',
      status,
      updatedAt: now,
      statusUpdatedAt: now,
    }),
  );
  utimesSync(path, now / 1000 - 10, now / 1000 - 10);
}

function transcript(d: RealTestDeck, sessionId: string): void {
  const dir = join(d.places.claudeHome, 'projects', '-demo');
  mkdirSync(dir, { recursive: true });
  const line = {
    type: 'user',
    timestamp: new Date().toISOString(),
    cwd: d.sandbox.home,
    sessionId,
    entrypoint: 'cli',
    message: { role: 'user', content: 'x' },
  };
  writeFileSync(join(dir, `${sessionId}.jsonl`), `${JSON.stringify(line)}\n`);
}

const machine = (t: TestContext, bootId?: string): RealTestDeck => {
  const d = testDeck(t, { real: true, ...(bootId === undefined ? {} : { bootId }) });
  d.sandbox.link('sh', 'date', 'cat', 'base64', 'mkdir', 'mv');
  return d;
};

describe('a session on a Mac', { skip: needsMac() }, () => {
  test("the hook's start, the live file's and skydeck's own are the same", async (t) => {
    const d = machine(t);
    const { proc, files } = d.platform;
    const { pid, end } = await sleeper(t);
    hook(d, 'SessionStart', S1, pid);
    ingestSpool(d.deck);
    const [event] = d.deck.store.events();
    assert.ok(event);
    const key = { bootId: event.bootId, pid: event.pid, procStart: event.procStart };
    assert.equal(isAlive(key, proc, proc.bootId()), true);
    assert.equal(isAlive(key, proc, BOOT_B), false, 'after a restart');

    liveFile(d, S1, pid, 'busy');
    const [live] = readLiveFiles(files, d.places.claudeHome);
    assert.ok(live);
    assert.equal(live.procStart, event.procStart);
    assert.equal(isLiveFileTrusted(live, proc), true);

    await end();
    refresh(d.deck); // drops the snapshot
    assert.equal(isAlive(key, proc, proc.bootId()), false);
    assert.equal(isLiveFileTrusted(live, proc), false);
  });

  test('ls --json: working, waiting and not-running; a running session is not resumed, one that just ended is', async (t) => {
    const d = machine(t);
    const [working, waiting, ended] = [await sleeper(t), await sleeper(t), await sleeper(t)];
    for (const [id, one, status] of [
      [S1, working, 'busy'],
      [S2, waiting, 'idle'],
      [S3, ended, 'idle'],
    ] as const) {
      hook(d, 'SessionStart', id, one.pid);
      liveFile(d, id, one.pid, status);
      transcript(d, id);
    }
    await ended.end();

    assert.equal(await main(['ls', '--json'], d.ctx), 0, d.stderr());
    const text = d.stdout();
    const states = [...text.matchAll(/"id": ?"([0-9a-f-]{36})"[\s\S]*?"state": ?"([a-z-]+)"/g)];
    assert.deepEqual(
      Object.fromEntries(states.map(([, id, state]) => [id, state])),
      { [S1]: 'working', [S2]: 'waiting', [S3]: 'not-running' },
      text,
    );

    const row = (id: string) => {
      refresh(d.deck);
      const found = loadRows(d.deck).find((one) => one.id === id);
      assert.ok(found);
      return found;
    };
    assert.throws(() => checkResumable(row(S1), d.platform.files), /is running \(pid /);
    checkResumable(row(S3), d.platform.files);
    await working.end();
    checkResumable(row(S1), d.platform.files); // at once: refresh judges by a new snapshot
  });

  test('after a restart (another boot id) nothing of the earlier boot runs', async (t) => {
    const d = machine(t, BOOT_B);
    const { pid } = await sleeper(t);
    hook(d, 'SessionStart', S1, pid);
    transcript(d, S1);
    refresh(d.deck);
    const [row] = loadRows(d.deck);
    assert.equal(row?.state, 'not-running');
  });

  test('the hook is quick enough for SessionEnd, whose hooks share 1.5 s', async (t) => {
    const d = machine(t);
    const { pid } = await sleeper(t);
    const started = performance.now();
    hook(d, 'SessionEnd', S1, pid);
    const took = performance.now() - started;
    t.diagnostic(`the hook took ${Math.round(took)} ms`);
    assert.ok(took < 1500, `${took} ms`);
  });
});
