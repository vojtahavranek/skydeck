// A watch through the window's server (S2 7.11, 15.1): a page's `act watch` on a session that runs
// in a pane of a tmux server of the test's own (the stand-in `claude` in it, test/helpers/tmux.ts).
// It is listed in `list.watches` alone, attached as a terminal is, takes no input, and ends by `act
// unwatch` or once its session has ended. Each refusal reaches the page in its words. In the test
// process on realTestPlatform.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import { procStartFromStat } from '../../src/claude/procstat.ts';
import { setLabel } from '../../src/sessions/meta.ts';
import { controlClient } from '../../src/window/client.ts';
import { WATCH_OPEN_TEXTS, WATCH_SESSION_PREFIX } from '../../src/window/watches.ts';
import type { ListMessage, WatchPayload } from '../../src/window/protocol.ts';
import { until } from '../helpers/keeper.ts';
import { onMac } from '../helpers/mac.ts';
import { S1, S2, S3 } from '../helpers/platform.ts';
import { readRecords } from '../helpers/standin.ts';
import { hasTmux, testTmux } from '../helpers/tmux.ts';
import type { TestTmux } from '../helpers/tmux.ts';
import { connectTestPage, rowsOf, serverSandbox } from '../helpers/window.ts';
import type { ServerSandbox, TestPage, TestServer } from '../helpers/window.ts';
import { post } from '../helpers/window-restore.ts';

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
  test(
    'act watch lists it, at the size of the focused page, beside unchanged rows, numbers and terminals; its screen comes, typing does nothing; act unwatch ends it',
    { skip: onMac('port: until M3') },
    async (t) => {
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
    },
  );

  test(
    'a watched session is no session of the window (S2 11.4): GET /status does not list the watch, a command under its claude starts nothing, but its label is taken',
    { skip: onMac('port: until M3') },
    async (t) => {
      if (!hasTmux(t)) return;
      const w = await inTmux(t);
      const { d, server } = w;
      setLabel(d.deck, S3, 'docs');
      await watched(w);
      const own = server.server.hub.list()[0];
      assert.ok(own?.program != null);
      const status = await controlClient(d.platform.net, d.files.serverSock).status();
      assert.deepEqual(
        status.terminals.map((one) => one.id),
        [own.id],
      );
      const start = async (caller: object): Promise<unknown> => {
        const body = { dir: d.s.home, label: 'Docs', group: null, flags: [], caller };
        return (await post(d, '/new', body)).body;
      };
      const elsewhere = rowsOf(w.before).find((row) => row.id === S3)?.elsewhere;
      assert.ok(elsewhere != null);
      const procStart = procStartFromStat(d.platform.proc.stat(elsewhere.pid) ?? '');
      assert.deepEqual(await start({ pid: elsewhere.pid, procStart }), {
        code: 4,
        lines: [
          'skydeck: skydeck cannot tell which session of the window this command belongs to, so it starts nothing',
        ],
        sessionId: null,
      });
      assert.deepEqual(await start(own.program), {
        code: 2,
        lines: ['skydeck: a running session is already called that; choose another label'],
        sessionId: null,
      });
      assert.equal(server.server.hub.list().length, 1);
    },
  );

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

  test(
    'its session ends and the pane stays: the watch ends by itself',
    { skip: onMac('port: until M3') },
    async (t) => {
      if (!hasTmux(t)) return;
      const w = await inTmux(t);
      w.tmux.run('set-option', '-t', 'dev', 'remain-on-exit', 'on');
      const { watch } = await watched(w);
      assert.ok(w.tmux.sessions().includes(`${WATCH_SESSION_PREFIX}${watch.id}`));

      w.tmux.run('send-keys', '-t', 'dev', '/exit', 'Enter');

      await w.page.list(noWatch, 'the watch gone from the list', WAIT_MS);
      await until(() => w.tmux.sessions().join() === 'dev', 'its tmux session gone', WAIT_MS);
    },
  );

  test(
    'a name with characters that turn the text around reaches the page without them',
    { skip: onMac('port: until M3') },
    async (t) => {
      if (!hasTmux(t)) return;
      const w = await inTmux(t, 'a\u202eb');
      const { watch } = await watched(w);
      assert.equal(watch.target, 'ab:0.0');
    },
  );

  test(
    'POST /end-watches ends the watch, not the session or its shell, and no watch is opened after it; the port of the page has no such route; after the stop no keeper of the watch is left',
    { skip: onMac('port: until M3') },
    async (t) => {
      if (!hasTmux(t)) return;
      const w = await inTmux(t);
      const { d, page, tmux, server } = w;
      const { watch } = await watched(w);
      const term = w.before.terminals[0]?.id as string;
      const shell = await page.act({ kind: 'shell', term, cols: 80, rows: 12 });
      assert.equal(shell.ok, true, JSON.stringify(shell));
      const kept = [term, server.server.hub.shells?.()[0]?.id as string];

      // What a program without the page's key can reach: nothing there acts.
      const answer = await fetch(`http://127.0.0.1:${server.server.port}/end-watches`, {
        method: 'POST',
      });
      await answer.arrayBuffer();
      assert.ok(answer.status >= 400, String(answer.status));
      assert.equal(server.server.hub.watches?.().length, 1);

      assert.equal(await controlClient(d.platform.net, d.files.serverSock).endWatches(5000), 1);
      await page.list(noWatch, 'the watch gone from the list');
      await until(() => tmux.sessions().join() === 'dev', 'its tmux session gone', WAIT_MS);
      const refused = await page.act({ kind: 'watch', sessionId: S3 });
      assert.equal(refused.error, WATCH_OPEN_TEXTS.stopping);
      assert.deepEqual(
        [...server.server.hub.list(), ...(server.server.hub.shells?.() ?? [])].map((one) => one.id),
        kept,
      );

      await server.server.stop('the test stops it');
      await until(() => !existsSync(d.files.termPid(watch.id)), 'its keeper ended', WAIT_MS);
      for (const id of kept) assert.ok(existsSync(d.files.termPid(id)), 'the others run on');
    },
  );

  test(
    'a server stopped without it leaves its watch; POST /end-watches while the next one still looks for its keepers ends it once it is found',
    { skip: onMac('port: until M3') },
    async (t) => {
      if (!hasTmux(t)) return;
      const w = await inTmux(t);
      const { d, tmux } = w;
      const { watch } = await watched(w);
      await w.server.server.stop('the test stops it');
      assert.ok(tmux.sessions().includes(`${WATCH_SESSION_PREFIX}${watch.id}`));

      let open = (): void => {};
      const gate = new Promise<void>((resolve) => (open = resolve));
      let reach = (): void => {};
      const reached = new Promise<void>((resolve) => (reach = resolve));
      const starting = d.start({
        platform: (p) => ({
          ...p,
          env: { ...p.env, ...tmux.env() },
          runner: {
            ...p.runner,
            // runServer's python3 check: server.sock answers, no keeper is looked for yet.
            async run(command, args, options) {
              if (command === 'python3') {
                reach();
                await gate;
              }
              return p.runner.run(command, args, options);
            },
          },
        }),
      });
      try {
        await reached;
        assert.equal(await controlClient(d.platform.net, d.files.serverSock).endWatches(5000), 0);
      } finally {
        open();
      }
      const again = await starting;
      assert.deepEqual(again.server.hub.watches?.(), []);
      await until(() => tmux.sessions().join() === 'dev', 'its tmux session gone', WAIT_MS);
      await until(() => !existsSync(d.files.termPid(watch.id)), 'its keeper ended', WAIT_MS);
    },
  );
});
