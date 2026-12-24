// The keeper's third kind of terminal, a watch (S2 7.11): its meta and hello, the pid line's shell
// mark (it holds no slot), its `file` run as a shell's is, and what is refused. Real python3 in a
// sandbox; the program is the stand-in shell.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import type { ShellSpec, WatchMeta } from '../../src/window/frames.ts';
import { parseHello } from '../../src/window/frames.ts';
import { keeperSandbox, SESSION, within } from '../helpers/keeper.ts';
import { SHELL_PROMPT } from '../helpers/shell-standin.ts';

const watchMeta = (box: ReturnType<typeof keeperSandbox>): WatchMeta => ({
  kind: 'watch',
  sessionId: SESSION,
  target: 'work:0.0',
  openedNs: box.shellSpec().meta.openedNs,
  build: 'test-build',
  dir: '/',
});

describe('keeper: a watch', { concurrency: true }, () => {
  test("its hello echoes exactly the watch meta's six fields with lock null; its pid line ends with shell; its file runs", async (t) => {
    const box = keeperSandbox(t);
    const meta = watchMeta(box);
    const k = await box.start({ shell: { meta: meta as unknown as ShellSpec['meta'] } });

    assert.equal(readFileSync(k.pidFile, 'utf8').endsWith(' 5 0 shell\n'), true);
    const { client, hello } = await k.claim();
    assert.equal(hello.lock, null);
    assert.deepEqual(hello.meta, meta);
    const raw = (client.frames.find((f) => f.type === 'H') ?? { payload: new Uint8Array() })
      .payload;
    const parsed = parseHello(raw);
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.value.meta, meta);
    client.send('G');
    await client.waitForOutput(SHELL_PROMPT, 15_000);
  });

  const cases: [string, (meta: WatchMeta) => Record<string, unknown>][] = [
    ['no sessionId', (meta) => ({ ...meta, sessionId: undefined })],
    ['a sessionId that is none', (meta) => ({ ...meta, sessionId: 'x' })],
    ['openedNs a number', (meta) => ({ ...meta, openedNs: 1 })],
    ['no build', (meta) => ({ ...meta, build: undefined })],
    ['a dir that is null', (meta) => ({ ...meta, dir: null })],
    ['no target', (meta) => ({ ...meta, target: undefined })],
    ["a key outside its form (a shell's)", (meta) => ({ ...meta, of: 'a1b2c3d4e5f6' })],
  ];
  for (const [what, change] of cases) {
    test(`a watch spec with ${what} is refused (bad-spec, exit 2)`, async (t) => {
      const box = keeperSandbox(t);
      const spec = box.shellSpec();
      const k = await box.start({
        rawSpec: JSON.stringify({ ...spec, meta: change(watchMeta(box)) }),
        waitReady: false,
      });
      assert.equal((await within(k.exited, 'the keeper ended')).code, 2);
      assert.deepEqual(box.logLines(), [`keeper ${spec.id}: bad-spec`]);
      assert.equal(existsSync(spec.socket), false);
    });
  }

  for (const [what, change] of [
    ['no file', (spec: ShellSpec) => ({ ...spec, file: undefined })],
    ['a relative file', (spec: ShellSpec) => ({ ...spec, file: 'bin/tmux' })],
    ['a lock', (spec: ShellSpec) => ({ ...spec, lock: '1 2 3' })],
  ] as const) {
    test(`a watch spec with ${what} is refused (bad-spec, exit 2)`, async (t) => {
      const box = keeperSandbox(t);
      const spec = box.shellSpec();
      const k = await box.start({
        rawSpec: JSON.stringify({ ...change(spec), meta: watchMeta(box) }),
        waitReady: false,
      });
      assert.equal((await within(k.exited, 'the keeper ended')).code, 2);
      assert.deepEqual(box.logLines(), [`keeper ${spec.id}: bad-spec`]);
    });
  }
});
