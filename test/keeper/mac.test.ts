// The keeper where there is no /proc (S2 7.1): its process start and boot id come from ps and
// sysctl, as numbers equal to skydeck's own. With stand-ins on any system, and for real on a Mac.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

import { procStartFromLstart, procStartFromStat } from '../../src/claude/procstat.ts';
import { keeperSandbox, until } from '../helpers/keeper.ts';
import { needsMac, psField } from '../helpers/mac.ts';

const KEEPER = fileURLToPath(new URL('../../bin/skydeck-keeper', import.meta.url));
const LSTART = 'Thu Nov  5 09:12:33 2026';
const BOOT = '6C1D2E3F-4A5B-4C6D-8E7F-9A0B1C2D3E4F';

/** The pid line of a keeper whose /proc is empty and whose ps and sysctl are these scripts. */
async function startedWith(
  t: TestContext,
  scripts: { ps: string; sysctl: string },
): Promise<{ pid: number; line: string | null; code: number | null; log: string }> {
  const box = keeperSandbox(t);
  const { platform } = box.tp;
  box.s.link('python3', 'sh');
  const bin = join(box.s.root, 'stand-ins');
  const proc = join(box.s.root, 'no-proc');
  mkdirSync(bin);
  mkdirSync(proc);
  for (const [name, body] of Object.entries(scripts)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    // A Mac checks a new program at its first run, which can take longer than the keeper waits.
    spawnSync(join(bin, name));
  }
  const spec = box.spec();
  const child = await platform.processes.startDetached('python3', ['-I', KEEPER], {
    cwd: '/',
    env: box.s.env({ PATH: `${bin}:${box.s.bin}`, SKYDECK_TEST_PROC: proc }),
    input: JSON.stringify(spec),
    stderrTo: box.keepersLog,
  });
  let code: number | null = null;
  let ended = false;
  void child.exited.then((exit) => {
    code = exit.code;
    ended = true;
  });
  const file = join(box.termsDir, `${spec.id}.pid`);
  await until(() => ended || existsSync(file), 'the pid line or an end');
  const line = existsSync(file) ? readFileSync(file, 'utf8') : null;
  if (!ended) {
    platform.processes.signal(child.pid, 'SIGKILL');
    await child.exited;
  }
  return { pid: child.pid, line, code, log: readFileSync(box.keepersLog, 'utf8') };
}

describe('keeper: without /proc', () => {
  test('the pid line carries the seconds of ps in English and UTC, and the boot id in lower case', async (t) => {
    const k = await startedWith(t, {
      ps: `[ "$LC_ALL $TZ" = "C UTC" ] && echo '${LSTART}    '`,
      sysctl: `[ "$*" = "-n kern.bootsessionuuid" ] && echo ${BOOT}`,
    });
    const start = procStartFromLstart(LSTART, 'utc');
    // The keeper's version is not this case's business.
    assert.equal(k.line?.replace(/ \d+ 0\n$/, ''), `${k.pid} ${start} ${BOOT.toLowerCase()}`);
    assert.equal(k.log, '', 'nothing logged: no prctl is no fault there');
  });

  test('a ps or a sysctl that fails: no pid line, and the keeper ends', async (t) => {
    for (const scripts of [
      { ps: 'exit 1', sysctl: `echo ${BOOT}` },
      { ps: `echo '${LSTART}'`, sysctl: 'exit 1' },
      { ps: 'echo another form', sysctl: `echo ${BOOT}` },
    ]) {
      const k = await startedWith(t, scripts);
      assert.equal(k.line, null);
      assert.equal(k.code, 1);
      assert.match(k.log, /no-pid-line/);
    }
  });

  test(
    'for real: the starts of the keeper and of its program are skydeck’s own',
    { skip: needsMac() },
    async (t) => {
      const box = keeperSandbox(t);
      const k = await box.start();
      const { proc } = box.tp.platform;
      assert.equal(k.pidLine()?.bootId, proc.bootId());
      const { client } = await k.claim();
      client.send('G');
      const started = await client.next('T');
      const { pid, procStart } = JSON.parse(Buffer.from(started.payload).toString()) as {
        pid: number;
        procStart: number;
      };
      for (const [one, start] of [
        [k.pid, k.pidLine()?.procStart],
        [pid, procStart],
      ] as const) {
        assert.equal(start, procStartFromLstart(psField(one, 'lstart') ?? '', 'utc'));
        assert.equal(start, procStartFromStat(proc.stat(one) ?? ''));
      }
    },
  );
});
