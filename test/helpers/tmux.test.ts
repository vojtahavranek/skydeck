// The helper of the tests on a real tmux (tmux.ts): no server outlives its test, however the
// test's process ended, and nothing a test starts can reach the user's own server.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { procStartOf, stillRuns, until } from './keeper.ts';
import { sandbox } from './sandbox.ts';
import { hasTmux, testTmux } from './tmux.ts';

test("a test's process killed with SIGKILL leaves no tmux server", async (t) => {
  if (!hasTmux(t)) return;
  const s = sandbox(t);
  const file = join(import.meta.dirname, '..', 'fixtures', 'tmux-stopped.ts');
  // Its sandbox is made inside this one, which removes what it leaves.
  const child = spawn(process.execPath, [file], {
    env: s.env({ TMPDIR: s.root }),
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let server: { pid: number; start: number } | null = null;
  try {
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    await until(() => /^server [0-9]+$/m.test(out), 'its tmux server', 20_000);
    const pid = Number(/^server ([0-9]+)$/m.exec(out)?.[1]);
    const start = procStartOf(pid);
    assert.ok(start !== null, 'the server runs');
    server = { pid, start };

    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    assert.deepEqual(await exited, [null, 'SIGKILL']);

    await until(() => !stillRuns(pid, start), 'its tmux server ended', 10_000);
  } finally {
    child.kill('SIGKILL');
    // Only when the rule is broken: the server this test saw start, and still that process.
    if (server !== null && stillRuns(server.pid, server.start)) {
      process.kill(server.pid, 'SIGKILL');
    }
  }
});

test("the tmux on the sandbox's PATH reaches the test's server whatever the environment says, and refuses without the server's folder", async (t) => {
  if (!hasTmux(t)) return;
  const tmux = testTmux(t);
  const s = sandbox(t);
  tmux.use(s);
  tmux.run('new-session', '-d', '-s', 'dev', 'cat');
  // Where a plain tmux would look instead: a folder of the sandbox, never the user's.
  const other = join(s.root, 'other');
  mkdirSync(other, { mode: 0o700 });
  const call = (...args: string[]): { status: number | null; stdout: string } =>
    spawnSync(join(s.bin, 'tmux'), args, {
      env: s.env({ TMUX_TMPDIR: other, TMUX: `${other}/default,1,0` }),
      encoding: 'utf8',
      timeout: 5000,
    });
  // `-N`: no server is started, also when the rule is broken.
  const seen = call('-N', 'display-message', '-p', '#{pid}');
  assert.deepEqual([seen.status, seen.stdout.trim()], [0, String(tmux.serverPid())]);

  assert.equal(call('-V').status, 0);
  const dir = join(s.root, 'tmux');
  renameSync(dir, `${dir}-gone`);
  try {
    assert.notEqual(call('-V').status, 0, 'nothing runs, not even what needs no server');
  } finally {
    renameSync(`${dir}-gone`, dir);
  }
});
