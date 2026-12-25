// Panels on a real server with real programs (S2 7.12; src/window/panels.ts wired in server.ts):
// a page turns one on, opens it, talks to it and closes it, and no program is left; a flooding one
// does not hold up a terminal; without a panel the list is what it was.
import assert from 'node:assert/strict';
import { existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import type { PanelMessage } from '../../src/window/protocol.ts';
import { until } from '../helpers/keeper.ts';
import { PIDS, programPids, sh, writePanel } from '../helpers/panels.ts';
import { S1 } from '../helpers/platform.ts';
import { connectTestPage, serverSandbox, WAIT_MS } from '../helpers/window.ts';
import type { ServerSandbox, TestPage } from '../helpers/window.ts';

/** Says each line it reads, as `{"got":…}`. */
const ECHO = `${PIDS} while IFS= read -r line; do printf '{"got":%s}\\n' "$line"; done`;

async function started(t: TestContext) {
  const d = serverSandbox(t);
  d.resumable(S1);
  const { server } = await d.start();
  return { d, server, page: await connectTestPage(t, d, server) };
}

const panelsDir = (d: ServerSandbox): string => d.deck.places.panelsDir;

/** Turns the panel on as it is shown, and opens it as `run`. */
async function open(page: TestPage, name: string, run: number) {
  const { panels = [] } = await page.act({ kind: 'panels' });
  const rev = panels.find((one) => one.name === name)?.rev ?? '';
  const on = await page.act({ kind: 'panel-on', name, rev });
  assert.equal(on.ok, true, JSON.stringify(on));
  return page.act({ kind: 'panel-open', name, run });
}

/** Answers each message of the panel until one satisfies `test`; that one. */
async function told(page: TestPage, what: string, test: (message: PanelMessage) => boolean) {
  for (;;) {
    const message = await page.next('panel', what);
    if (message.session !== undefined || message.lines !== undefined) {
      page.send({ t: 'panel-got', run: message.run });
    }
    if (test(message)) return message;
  }
}

describe('panels on a server', () => {
  test('turned on, opened, talked to, told of another session, closed: no process is left', async (t) => {
    const { d, page } = await started(t);
    const secret = 'MARKER-title';
    const folder = writePanel(panelsDir(d), 'echo', { title: secret, program: sh(ECHO) });
    await page.list((list) => list.panels === 1, 'the list counts the panel');

    const early = await page.act({ kind: 'panel-open', name: 'echo', run: 1 });
    assert.deepEqual([early.ok, early.panelOff], [false, true]);
    assert.equal(existsSync(join(folder, 'pids')), false);

    const opened = await open(page, 'echo', 2);
    assert.deepEqual(
      opened.panel,
      { html: '<p>a panel</p>', title: secret },
      JSON.stringify(opened),
    );
    const program = await programPids(t, folder);
    assert.equal(program.alive(), 2);
    const none = '{"got":{"type":"session","session":null}}';
    await told(page, 'the first session', (one) => one.lines?.includes(none) === true);

    page.send({ t: 'panel-in', run: 2, line: '{"say":"MARKER-line"}' });
    const said = '{"got":{"type":"message","message":{"say":"MARKER-line"}}}';
    await told(page, 'the answer', (one) => one.lines?.includes(said) === true);

    page.view({ selected: S1 });
    const session = await told(page, 'the session', (one) => one.session?.id === S1);
    assert.equal(session.session?.folder, join(d.s.home, 'project'));
    assert.equal(session.session?.state, 'not-running');
    // Both may come in one message: the program answers within the gap.
    const says = (one: PanelMessage) => one.lines?.some((line) => line.includes(S1)) === true;
    if (!says(session)) await told(page, 'the session, said', says);

    assert.equal((await page.act({ kind: 'panel-close', run: 2 })).ok, true);
    await until(() => program.alive() === 0, 'the program and its child ended', 5000);
    assert.doesNotMatch(d.serverLog().join('\n'), /MARKER/);
  });

  for (const [what, end] of [
    ['the page goes', (page: TestPage) => page.close()],
    ['the server stops', (_: TestPage, stop: () => Promise<void>) => stop()],
    [
      'its folder goes',
      (_: TestPage, __: unknown, folder: string) => {
        renameSync(folder, join(folder, '..', '.away'));
        return Promise.resolve();
      },
    ],
  ] as const) {
    test(`${what}: no process is left`, async (t) => {
      const { d, server, page } = await started(t);
      const folder = writePanel(panelsDir(d), 'echo', { program: sh(ECHO) });
      assert.equal((await open(page, 'echo', 1)).ok, true);
      const program = await programPids(t, folder);
      await end(page, () => server.stop('the test'), folder);
      await until(() => program.alive() === 0, 'the program and its child ended', WAIT_MS);
    });
  }

  test('one that ends says how, and its own child ends with it', async (t) => {
    const { d, page } = await started(t);
    const text = `${PIDS} echo '{"n":1}'; echo broken >&2; exit 3`;
    const folder = writePanel(panelsDir(d), 'ends', { program: sh(text) });
    assert.equal((await open(page, 'ends', 1)).ok, true);
    const last = await told(page, 'the end', (one) => one.ended !== undefined);
    assert.deepEqual(last.ended, { text: 'the program ended (status 3)', lines: ['broken'] });
    const program = await programPids(t, folder);
    await until(() => program.alive() === 0, 'its child ended', 5000);
  });

  test('a flooding program: a terminal still answers, and the page is never behind', async (t) => {
    const { d, page } = await started(t);
    const resumed = await page.act({ kind: 'resume', sessionId: S1, cols: 80, rows: 24 });
    assert.equal(resumed.ok, true, JSON.stringify(resumed));
    const list = await page.list(
      (one) => one.terminals.some((term) => term.state === 'running'),
      'the terminal',
    );
    const term = list.terminals[0]?.id ?? '';
    page.send({ t: 'attach', term, cols: 80, rows: 24 });
    const snap = await page.next('snap');
    const screen = (): string => snap.data + page.output(snap.ch);
    await until(() => screen().includes('> '), 'the prompt', WAIT_MS);

    const flood = `${PIDS} while :; do echo '{"n":"\\"\\"\\"\\"\\"\\"\\"\\""}'; done`;
    const folder = writePanel(panelsDir(d), 'flood', { program: sh(flood) });
    let count = 0;
    let largest = 0;
    page.ws.on('message', (data: Buffer, isBinary: boolean) => {
      if (isBinary || !data.subarray(0, 12).includes('"panel"')) return;
      count++;
      largest = Math.max(largest, data.length);
      page.send({ t: 'panel-got', run: 1 });
    });
    assert.equal((await open(page, 'flood', 1)).ok, true);
    const program = await programPids(t, folder);
    await until(() => count > 10, 'ten messages', WAIT_MS);
    page.send({ t: 'input', term, data: 'typed-meanwhile' });
    await until(() => screen().includes('typed-meanwhile'), 'the echo', WAIT_MS);
    const snaps = page.all.filter((item) => 'text' in item && item.text.t === 'snap');
    assert.equal(snaps.length, 1, 'no fresh snap: the page was never behind');
    assert.ok(largest < 768 * 1024, String(largest));

    await page.act({ kind: 'panel-close', run: 1 });
    await until(() => program.alive() === 0, 'the program ended', 5000);
  });

  test('without a panel the list has no field of it, and a first one is seen', async (t) => {
    const { d, page } = await started(t);
    const first = await page.next('list');
    assert.equal('panels' in first, false);
    assert.deepEqual((await page.act({ kind: 'panels' })).panels, []);
    writePanel(panelsDir(d), 'one', {});
    await page.list((list) => list.panels === 1, 'the count');
    page.view({ switcher: '> panel o' });
    const list = await page.list((list) => list.switcher?.command === true, 'the switcher');
    assert.deepEqual(list.switcher?.panels, [{ name: 'one', title: 'one' }]);
    page.view({ switcher: 'one' });
    const plain = await page.list((list) => list.switcher?.query === 'one', 'the switcher');
    assert.equal('panels' in (plain.switcher ?? {}), false);
  });
});
