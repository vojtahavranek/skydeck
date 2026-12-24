// A watch through the window's server (S2 7.11, 15.1): a page's `act watch` on a session that runs
// in a pane of a tmux server of the test's own (the stand-in `claude` in it, test/helpers/tmux.ts).
// It is listed in `list.watches` alone, attached as a terminal is, takes no input, and ends by `act
// unwatch` or once its session has ended. Each refusal reaches the page in its words. In the test
// process on realTestPlatform.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import { WATCH_OPEN_TEXTS, WATCH_SESSION_PREFIX } from '../../src/window/watches.ts';
import type { ListMessage, WatchPayload } from '../../src/window/protocol.ts';
import { until } from '../helpers/keeper.ts';
import { S1, S2, S3 } from '../helpers/platform.ts';
import { readRecords } from '../helpers/standin.ts';
import { hasTmux, testTmux } from '../helpers/tmux.ts';
import type { TestTmux } from '../helpers/tmux.ts';
import { connectTestPage, rowsOf, serverSandbox } from '../helpers/window.ts';
import type { ServerSandbox, TestPage, TestServer } from '../helpers/window.ts';

const WAIT_MS = 15_000;
const AREA = { cols: 97, rows: 31 };

interface InTmux {
  d: ServerSandbox;
  server: TestServer;
  page: TestPage;
  tmux: TestTmux;
  /** The first list with S1 in the window and S3 running elsewhere. */
  before: ListMessage;
}

/** S1 in a terminal of the window; S3 running in the tmux session `name`; a focused page. */
async function inTmux(t: TestContext, name = 'dev'): Promise<InTmux> {
  const tmux = testTmux(t);
  const d = serverSandbox(t);
  tmux.use(d.s);
  d.resumable(S1);
  const server = await d.start({
    platform: (p) => ({ ...p, env: { ...p.env, ...tmux.env() } }),
  });
  const page = await connectTestPage(t, d, server.server, { view: { selected: S3 } });
  page.send({ t: 'focus', focused: true, selected: S3, area: AREA });
  const resumed = await page.act({ kind: 'resume', sessionId: S1, cols: 80, rows: 24 });
  assert.equal(resumed.ok, true, JSON.stringify(resumed));
  tmux.run(
    ...['new-session', '-d', '-s', name, '-x', '100', '-y', '30'],
    ...['-e', `STANDIN_RECORD=${d.record}`, `${d.standin} --session-id ${S3}`],
  );
  const before = await page.list(
    (list) =>
      list.terminals.some((term) => term.sessionId === S1 && term.state === 'running') &&
      rowsOf(list).some((row) => row.id === S3 && row.elsewhere !== null),
    'S1 in the window, S3 elsewhere',
  );
  return { d, server, page, tmux, before };
}

/** `act watch` for S3, and the entry the next list brings. */
async function watched(w: InTmux): Promise<{ watch: WatchPayload; list: ListMessage }> {
  const result = await w.page.act({ kind: 'watch', sessionId: S3 });
  assert.equal(result.ok, true, JSON.stringify(result));
  const list = await w.page.list((one) => (one.watches ?? []).length > 0, 'the watch in the list');
  const [watch, ...more] = list.watches ?? [];
  assert.ok(watch !== undefined);
  assert.deepEqual(more, []);
  return { watch, list };
}

const noWatch = (list: ListMessage): boolean => (list.watches ?? []).length === 0;

/** What the page's list says of everything but the watches. */
const others = (list: ListMessage): unknown => ({
  rows: rowsOf(list).map(({ id, state, terminal, slot, elsewhere }) => ({
    id,
    state,
    terminal,
    slot,
    elsewhere,
  })),
  sections: list.sections.map((section) => [section.name, section.rows.length]),
  terminals: list.terminals.map(({ id, sessionId, slot }) => ({ id, sessionId, slot })),
  shells: list.shells,
});

describe('a watch through the server (S2 7.11)', () => {
  test('act watch lists it, at the size of the focused page, beside unchanged rows, numbers and terminals; its screen comes, typing does nothing; act unwatch ends it', async (t) => {
    if (!hasTmux(t)) return;
    const w = await inTmux(t);
    const { page, tmux } = w;

    const { watch, list } = await watched(w);
    assert.deepEqual(
      { ...watch, id: '', state: '' },
      { id: '', sessionId: S3, target: 'dev:0.0', state: '', ...AREA, ownsSize: false },
    );
    assert.deepEqual(others(list), others(w.before));
    assert.equal(w.server.server.hub.list().length, 1, "only S1's terminal");

    page.send({ t: 'attach', term: watch.id, ...AREA });
    const snap = await page.next('snap', 'the snap of the watch');
    assert.equal(snap.term, watch.id);
    const screen = (): string => snap.data + page.output(snap.ch);
    await until(
      () => screen().includes(`standin ${S3.slice(0, 8)}>`),
      "the session's screen",
      WAIT_MS,
    );
    const owned = await page.list(
      (one) => one.watches?.[0]?.ownsSize === true,
      'the page that shows it owns its size',
    );
    assert.equal(owned.watches?.[0]?.id, watch.id);

    page.send({ t: 'input', term: watch.id, data: 'from-the-page' });
    // Again: the same one (and the server has read the input before it answers).
    assert.equal((await page.act({ kind: 'watch', sessionId: S3 })).ok, true);
    assert.equal(w.server.server.hub.watches?.().length, 1);
    tmux.run('send-keys', '-t', 'dev', 'in-tmux');
    await until(() => screen().includes('in-tmux'), 'what was typed in tmux', WAIT_MS);
    const typed = readRecords(w.d.record)
      .flatMap((record) => ('hex' in record ? [String(record.hex)] : []))
      .map((hex) => Buffer.from(hex, 'hex').toString('utf8'))
      .join('');
    assert.ok(!typed.includes('from-the-page'), typed);

    assert.equal((await page.act({ kind: 'unwatch', term: watch.id })).ok, true);
    const after = await page.list(noWatch, 'the watch gone from the list');
    assert.deepEqual(others(after), others(w.before));
    await until(() => tmux.sessions().join() === 'dev', 'its tmux session gone', WAIT_MS);
  });

  test('a refusal reaches the page in its words, and nothing is started', async (t) => {
    if (!hasTmux(t)) return;
    const { page, tmux, server } = await inTmux(t);
    for (const sessionId of [S1, S2]) {
      const refused = await page.act({ kind: 'watch', sessionId });
      assert.equal(refused.ok, false);
      assert.equal(refused.error, WATCH_OPEN_TEXTS.notElsewhere);
    }
    assert.deepEqual(server.server.hub.watches?.(), []);
    assert.deepEqual(tmux.sessions(), ['dev']);
  });

  test('its session ends and the pane stays: the watch ends by itself', async (t) => {
    if (!hasTmux(t)) return;
    const w = await inTmux(t);
    w.tmux.run('set-option', '-t', 'dev', 'remain-on-exit', 'on');
    const { watch } = await watched(w);
    assert.ok(w.tmux.sessions().includes(`${WATCH_SESSION_PREFIX}${watch.id}`));

    w.tmux.run('send-keys', '-t', 'dev', '/exit', 'Enter');

    await w.page.list(noWatch, 'the watch gone from the list', WAIT_MS);
    await until(() => w.tmux.sessions().join() === 'dev', 'its tmux session gone', WAIT_MS);
  });

  test('a name with characters that turn the text around reaches the page without them', async (t) => {
    if (!hasTmux(t)) return;
    const w = await inTmux(t, 'a\u202eb');
    const { watch } = await watched(w);
    assert.equal(watch.target, 'ab:0.0');
  });
});
