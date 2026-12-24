// The title bar's status buttons on a real server (src/window/buttons.ts wired in server.ts): when
// their programs run, what a page can ask, and that a stop leaves none of them.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import type { Platform } from '../../src/platform/types.ts';
import { controlClient } from '../../src/window/client.ts';
import { procStartOf, stillRuns, until, within } from '../helpers/keeper.ts';
import { connectTestPage, serverSandbox, WAIT_MS } from '../helpers/window.ts';
import type { TestPage } from '../helpers/window.ts';

/** A button's program as a `sh` text: its last words are `status`, or `action <id>`. */
const program = (text: string): string[] => ['/bin/sh', '-c', text, 'button'];

/** The servers' platform with the runs of `program`s recorded, and the timers of `periods` held:
 *  each fires only when the test calls it. */
function watched(periods: number[] = []) {
  const runs: string[] = [];
  const timers: { ms: number; fire: () => void; stopped: boolean }[] = [];
  const platform = (p: Platform): Platform => ({
    ...p,
    runner: {
      ...p.runner,
      run(command, args, options) {
        if (args[2] === 'button') runs.push([args[1], ...args.slice(3)].join(' '));
        return p.runner.run(command, args, options);
      },
    },
    clock: {
      ...p.clock,
      every(ms, fire) {
        if (!periods.includes(ms)) return p.clock.every(ms, fire);
        const timer = { ms, fire, stopped: false };
        timers.push(timer);
        return () => {
          timer.stopped = true;
        };
      },
    },
  });
  return { runs, timers, platform };
}

const views = async (page: TestPage) => (await page.act({ kind: 'buttons' })).buttons ?? [];
/** The page's buttons once `test` holds for them. */
async function shown(
  page: TestPage,
  what: string,
  test: (buttons: Awaited<ReturnType<typeof views>>) => boolean,
) {
  const deadline = performance.now() + WAIT_MS;
  for (;;) {
    const now = await views(page);
    if (test(now)) return now;
    assert.ok(performance.now() < deadline, `${what}: ${JSON.stringify(now)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
const idle = (page: TestPage) =>
  shown(page, 'no program runs', (all) => all.every((view) => view.busy === null));

describe('the status buttons of a server', () => {
  test('each program is read at the start and at its own period; an action runs its own program in the server’s environment', async (t) => {
    const first = `echo '{"label":"one"}'`;
    const second = `case "$1" in action) echo "{\\"notify\\":\\"$BUTTON_MARK\\"}";; *) echo '{"label":"two","actions":[{"id":"go","label":"Go"}]}';; esac`;
    const d = serverSandbox(t, {
      env: { BUTTON_MARK: 'from the environment' },
      config: {
        buttons: [
          { name: 'A', command: program(first), every: 7 },
          { name: 'B', command: program(second), every: 9 },
        ],
      },
    });
    const w = watched([7000, 9000]);
    const test = await d.start({ platform: w.platform });
    const page = await connectTestPage(t, d, test.server);
    await page.list((list) => list.statusButtons === 2, 'the list says two buttons');
    assert.deepEqual(
      (await idle(page)).map((view) => view.label),
      ['one', 'two'],
    );
    assert.deepEqual(w.runs, [`${first} status`, `${second} status`]);
    assert.deepEqual(
      w.timers.map((timer) => timer.ms),
      [7000, 9000],
    );
    w.timers[1]?.fire();
    await idle(page);
    assert.deepEqual(w.runs.slice(2), [`${second} status`], 'one tick, one run of that program');

    const refused = await page.act({ kind: 'button-action', index: 1, action: 'other' });
    assert.deepEqual([refused.ok, refused.error], [false, 'no such action']);
    const started = await page.act({ kind: 'button-action', index: 1, action: 'go' });
    assert.equal(started.ok, true, JSON.stringify(started));
    const told = await shown(page, 'the text', (all) => (all[1]?.notices.length ?? 0) > 0);
    assert.equal(told[1]?.notices[0]?.text, 'from the environment');
    assert.equal(w.runs[3], `${second} action go`);
  });

  test('a stop leaves no timer and no running program', async (t) => {
    const d = serverSandbox(t, {
      config: {
        buttons: [{ name: 'A', command: program('echo $$ > pid; exec /bin/sleep 120'), every: 7 }],
      },
    });
    const w = watched([7000]);
    const test = await d.start({ platform: w.platform });
    const file = join(d.s.home, 'pid');
    const text = (): string => (existsSync(file) ? readFileSync(file, 'utf8') : '');
    await until(() => text().endsWith('\n'), 'the program runs', WAIT_MS);
    const pid = Number(text());
    const start = procStartOf(pid);
    assert.ok(start !== null);
    const runs = (): boolean => stillRuns(pid, start);
    t.after(() => {
      if (runs()) process.kill(pid, 'SIGKILL');
    });
    assert.deepEqual(
      w.timers.map((timer) => timer.stopped),
      [false],
    );
    await test.server.stop('the test');
    assert.deepEqual(
      w.timers.map((timer) => timer.stopped),
      [true],
    );
    await until(() => !runs(), 'the program ended', 5000); // its own limit is 10 s
  });

  test('without buttons the list says none', async (t) => {
    const d = serverSandbox(t);
    const test = await d.start();
    const page = await connectTestPage(t, d, test.server);
    assert.equal((await page.next('list')).statusButtons, 0);
    assert.deepEqual(await views(page), []);
  });

  test('a stop asked for before the first tick of the start runs no program', async (t) => {
    const d = serverSandbox(t, {
      config: { buttons: [{ name: 'A', command: program(':'), every: 7 }] },
    });
    const w = watched([7000]);
    let asked = false;
    const test = await d.start({
      platform: (p) => {
        const inner = w.platform(p);
        return {
          ...inner,
          runner: {
            ...inner.runner,
            async run(command, args, options) {
              if (command === 'python3' && !asked) {
                asked = true; // the start waits for this answer, its control socket is open
                await controlClient(d.platform.net, d.files.serverSock).shutdown();
              }
              return inner.runner.run(command, args, options);
            },
          },
        };
      },
    });
    assert.equal(await within(test.server.done, 'the stop', WAIT_MS), 0);
    assert.equal(asked, true);
    assert.deepEqual(w.runs, []);
    assert.deepEqual(w.timers, []);
  });
});
