// The title bar's status buttons on a real server (src/window/buttons.ts wired in server.ts): when
// their programs run, what a page can ask, and that a stop leaves none of them.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { Platform } from '../../src/platform/types.ts';
import { controlClient } from '../../src/window/client.ts';
import { within } from '../helpers/keeper.ts';
import { serverSandbox, WAIT_MS } from '../helpers/window.ts';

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

describe('the status buttons of a server', () => {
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
