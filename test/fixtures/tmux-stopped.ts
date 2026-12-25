// A test whose process is killed while its tmux server runs: no hook of it ever runs
// (test/helpers/tmux.test.ts starts it). It prints the server's pid and waits.
import { test } from 'node:test';

import { sandbox } from '../helpers/sandbox.ts';
import { testTmux } from '../helpers/tmux.ts';

test('waits to be killed', async (t) => {
  const tmux = testTmux(t);
  tmux.use(sandbox(t));
  tmux.run('new-session', '-d', '-s', 'dev', 'cat');
  process.stdout.write(`\nserver ${tmux.serverPid()}\n`);
  await new Promise((resolve) => setTimeout(resolve, 60_000));
});
