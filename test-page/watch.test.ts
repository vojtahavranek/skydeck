// S2 7.11 on the real page and server: a session that runs in a tmux pane (a tmux server of the
// test's own, the stand-in `claude` in it) watched in the window, across a restart of the server.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { onMac } from '../test/helpers/mac.ts';
import { S3 } from '../test/helpers/platform.ts';
import { hasTmux, testTmux } from '../test/helpers/tmux.ts';
import { browser } from './helpers/browser.ts';
import {
  clickRow,
  connection,
  launched,
  PAGE_WAIT_MS,
  RESTARTED,
  shownText,
  showsText,
} from './helpers/shell.ts';
import { inputOf, promptOf, until, untilScreen } from './helpers/terminal.ts';

test(
  'a session in a tmux pane is watched live, takes nothing typed here, and goes on after a restart of the server; Stop brings its card back',
  { skip: onMac('port: until M3') },
  async (t) => {
    if (!hasTmux(t)) return;
    const chromium = await browser(t);
    const tmux = testTmux(t);
    const l = await launched(t, chromium, {
      server: (d) => {
        tmux.use(d.s);
        return { platform: (p) => ({ ...p, env: { ...p.env, ...tmux.env() } }) };
      },
    });
    const { page, d } = l;
    tmux.run(
      ...['new-session', '-d', '-s', 'dev', '-x', '100', '-y', '30'],
      ...['-e', `STANDIN_RECORD=${d.record}`, `${d.standin} --session-id ${S3}`],
    );
    await clickRow(page, S3);
    await page.getByRole('button', { name: 'Watch (read-only)' }).click();
    await showsText(page, '#cards .card', /Watching dev:0\.0, read-only/);
    await untilScreen(page, promptOf(S3));

    await page.locator('#terminal .xterm').click();
    await page.keyboard.type('typed-in-the-window');
    tmux.run('send-keys', '-t', 'dev', 'in-tmux');
    await untilScreen(page, /in-tmux/);
    assert.ok(!inputOf(d.record, S3).includes('typed'), 'only what was typed in tmux came');
    assert.equal(await shownText(page, '#terminal .tv-term:not([hidden]) .tv-hint'), '');

    const port = l.server.port;
    await l.server.stop('the test restarts it');
    const again = await d.start({
      port,
      platform: (p) => ({ ...p, env: { ...p.env, ...tmux.env() } }),
    });
    await showsText(page, '#info-text', RESTARTED);
    await connection(page, 'open');
    assert.equal(again.server.hub.watches?.().length, 1, 'the watch is found again');
    tmux.run('send-keys', '-t', 'dev', '+after-the-restart');
    await untilScreen(page, /in-tmux\+after-the-restart/);

    await page.getByRole('button', { name: 'Stop', exact: true }).click();
    await showsText(page, '#cards .card-title', /Running in another terminal/);
    await until(() => tmux.sessions().join() === 'dev', 'its tmux session gone', PAGE_WAIT_MS);
  },
);
