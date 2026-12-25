// The registry holds a watch (S2 7.11) as a third kind of terminal, beside the session terminals
// and the sessions' shells: what ends it and what only looks like it, a keeper that says another
// kind than it was given, and one found before it was started. Real keepers; in place of tmux the
// stand-in shell runs, so none of this needs tmux.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import type { WatchSpec } from '../../src/window/frames.ts';
import { PROMPT, SESSION, sleep, until } from '../helpers/keeper.ts';
import { attachMirror, registrySandbox } from '../helpers/registry.ts';
import type { RegistryBox, TestRegistry } from '../helpers/registry.ts';
import { SHELL_PROMPT } from '../helpers/shell-standin.ts';

const FEW = 'feedfacecafe';

function watchSpec(box: RegistryBox, r: TestRegistry): WatchSpec {
  const { meta, ...rest } = box.shellSpec(r, FEW);
  const { openedNs, build } = meta;
  return {
    ...rest,
    meta: { kind: 'watch', sessionId: SESSION, target: 'dev:0.0', openedNs, build, dir: '/' },
  };
}

/** A session terminal, a shell under it and a watch, each started and at its prompt. */
async function three(box: RegistryBox, r: TestRegistry) {
  const session = box.spec();
  await r.registry.spawn(session);
  const shell = box.shellSpec(r, session.id);
  await r.registry.spawnShell(shell);
  const watch = watchSpec(box, r);
  await r.registry.spawnWatch(watch);
  for (const [id, prompt] of [
    [session.id, PROMPT],
    [shell.id, SHELL_PROMPT],
    [watch.id, SHELL_PROMPT],
  ] as const) {
    const m = await attachMirror(r.registry, box.modules, id);
    r.registry.start(id);
    await until(() => m.text().includes(prompt), `the prompt of ${id}`, 15_000);
    m.detach();
  }
  return { session: session.id, shell: shell.id, watch: watch.id };
}

const ids = (all: readonly { id: string }[]): string[] => all.map((one) => one.id);

describe('registry: a watch beside the other terminals (S2 7.11)', () => {
  test('in watches() only; endWatch ends a watch and nothing else; it is out of the list at once', async (t) => {
    const box = await registrySandbox(t);
    const r = box.registry();
    const { session, shell, watch } = await three(box, r);
    const lists = (): string[][] => [
      ids(r.registry.list()),
      ids(r.registry.shells()),
      ids(r.registry.watches()),
    ];
    assert.deepEqual(lists(), [[session], [shell], [watch]]);

    for (const id of [shell, session, 'ba9876543210']) r.registry.endWatch(id, 'not a watch');
    await sleep(500);
    assert.deepEqual(lists(), [[session], [shell], [watch]], 'nothing changed');
    assert.ok(!r.log.some((line) => line.includes('not a watch')));

    r.registry.endWatch(watch, 'the watch is stopped');
    assert.deepEqual(lists(), [[session], [shell], []], 'out of the list before its end');
    assert.equal(r.registry.input(watch, new Uint8Array([65])), 'ended');
    await until(() => !existsSync(box.files.termPid(watch)), 'its keeper ended', 10_000);
    assert.deepEqual(lists(), [[session], [shell], []]);
  });

  test('one found before it was started is refused (N) and forgotten', async (t) => {
    const box = await registrySandbox(t);
    const r1 = box.registry();
    const spec = watchSpec(box, r1);
    await r1.registry.spawnWatch(spec); // no G
    await r1.registry.stopAll();

    const r2 = box.registry();
    await r2.registry.rediscover();

    await until(() => !existsSync(box.files.termPid(spec.id)), 'its keeper ended', 10_000);
    assert.deepEqual(r2.registry.watches(), []);
    assert.equal(r2.programs.get(spec.id), undefined, 'nothing was started');
  });

  test("a watch's keeper that says it holds a shell, and a shell's that says a watch, are not taken for one", async (t) => {
    const box = await registrySandbox(t);
    const said = `"meta": {name: spec["meta"][name] for name in meta_fields(spec["meta"])},`;
    const source = readFileSync(box.keeperFile, 'utf8');
    assert.ok(source.includes(said));
    const shellMeta = `{"kind": "shell", "of": "${FEW}", "openedNs": "1", "build": "b", "dir": "/"}`;
    const watchMeta = `{"kind": "watch", "sessionId": "${SESSION}", "target": "t", "openedNs": "1", "build": "b", "dir": "/"}`;
    const lying = join(box.s.root, 'lying-keeper.py');
    writeFileSync(
      lying,
      source.replace(
        said,
        `"meta": ${watchMeta} if spec["meta"]["kind"] == "shell" else ${shellMeta},`,
      ),
    );
    const r = box.registry({ keeperFile: lying });

    const refused = await Promise.allSettled([
      r.registry.spawnWatch(watchSpec(box, r)),
      r.registry.spawnShell(box.shellSpec(r, FEW)),
    ]);

    assert.deepEqual(
      refused.map((one) => one.status),
      ['rejected', 'rejected'],
    );
    assert.ok(
      r.registry.watches().every((one) => one.state === 'starting'),
      'none runs',
    );
  });
});
