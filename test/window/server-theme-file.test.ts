// Issue #205 (S2 7.2, 4.2): the window's server writes the light or dark of the page that had focus
// last into `<stateDir>/theme`, through real page connections: the start's colours, a `theme` of
// that page, a `focus` of a page with other colours; nothing for the same word, for a colour that
// is not #rrggbb, for a start with no page or a stop; a write that fails disturbs nothing. Its
// writes are counted by the server's own `files`, wrapped. In the test process (A19) on the
// sandbox's platform; never a real home.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import type { Platform } from '../../src/platform/types.ts';
import { until } from '../helpers/keeper.ts';
import { S1 } from '../helpers/platform.ts';
import { connectTestPage, rowsOf, serverSandbox, WAIT_MS } from '../helpers/window.ts';
import type { ServerSandbox, TestPage } from '../helpers/window.ts';

const LIGHT = { fg: '#24292f', bg: '#fbfbf9' };
const LIGHT_IRIS = { fg: '#241523', bg: '#f6f2fd' };
const DARK = { fg: '#d6d9de', bg: '#121417' };
const AREA = { cols: 80, rows: 24 };

/** What the server did to `<stateDir>/theme` through its `files`; `failing` makes its writes fail. */
interface Watch {
  path: string;
  /** Temporaries created for the theme file, renames over it, in order. */
  calls: string[];
  failing: boolean;
  platform: (p: Platform) => Platform;
}

function watch(d: ServerSandbox): Watch {
  const path = join(d.deck.places.stateDir, 'theme');
  const w: Watch = {
    path,
    calls: [],
    failing: false,
    platform: (p) => ({
      ...p,
      files: {
        ...p.files,
        createTempBeside(target, text, mode) {
          if (target === path) {
            w.calls.push(`temp ${JSON.stringify(text)}`);
            if (w.failing) {
              throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
            }
          }
          return p.files.createTempBeside(target, text, mode);
        },
        rename(from, to) {
          if (to === path) w.calls.push('rename');
          p.files.rename(from, to);
        },
      },
    }),
  };
  return w;
}

const content = (path: string): string | null =>
  existsSync(path) ? readFileSync(path, 'utf8') : null;

let pings = 0;
/** Resolves once the server handled every message `page` sent before (a ping's pong). */
async function handled(page: TestPage): Promise<void> {
  const n = ++pings;
  page.send({ t: 'ping', n });
  const pong = await page.next('pong', `pong ${n}`);
  assert.equal(pong.n, n);
}

async function holds(path: string, word: string): Promise<void> {
  await until(() => content(path) === word, `${path} holds ${JSON.stringify(word)}`, WAIT_MS);
}

describe('the theme file (issue #205)', () => {
  test('a focused page that reports a light background: light; one that reports a dark one: dark', async (t) => {
    const d = serverSandbox(t);
    const w = watch(d);
    const test = await d.start({ platform: w.platform });

    const light = await connectTestPage(t, d, test.server, { theme: LIGHT });
    await holds(w.path, 'light\n');
    assert.equal(statSync(w.path).mode & 0o777, 0o600);
    assert.deepEqual(
      w.calls,
      ['temp "light\\n"', 'rename'],
      'written whole: a temporary, a rename',
    );

    const dark = await connectTestPage(t, d, test.server, { theme: DARK });
    await holds(w.path, 'dark\n');
    await handled(light);
    await handled(dark);
    assert.deepEqual(w.calls.slice(2), ['temp "dark\\n"', 'rename']);
  });

  test("a `theme` of the page that had focus last and a `focus` of a page with other colours each write; the same word writes nothing; another page's `theme` writes nothing", async (t) => {
    const d = serverSandbox(t);
    const w = watch(d);
    const test = await d.start({ platform: w.platform });
    const a = await connectTestPage(t, d, test.server, { theme: LIGHT });
    const b = await connectTestPage(t, d, test.server, { theme: DARK, focused: false });
    await handled(a);
    await handled(b);
    assert.equal(content(w.path), 'light\n');
    assert.equal(w.calls.length, 2, 'the start of a focused page');

    // The same word: another colour theme of the light scheme, then the page's focus again.
    a.send({ t: 'theme', theme: LIGHT_IRIS });
    a.send({ t: 'focus', focused: true, selected: null, area: AREA });
    await handled(a);
    assert.equal(w.calls.length, 2, 'no write for the word written last');

    // A page that does not have focus: its colours are kept for its focus, the file stays.
    b.send({ t: 'theme', theme: { fg: '#ffffff', bg: '#1d1929' } });
    await handled(b);
    assert.equal(w.calls.length, 2);

    // A pick of Mode on the page that had focus last.
    a.send({ t: 'theme', theme: DARK });
    await handled(a);
    assert.equal(content(w.path), 'dark\n');
    assert.equal(w.calls.length, 4);

    a.send({ t: 'theme', theme: LIGHT });
    await handled(a);
    assert.equal(content(w.path), 'light\n');

    // The focus moves to the page with other (dark) colours.
    a.send({ t: 'focus', focused: false, selected: null, area: AREA });
    b.send({ t: 'focus', focused: true, selected: null, area: AREA });
    await handled(a);
    await handled(b);
    assert.equal(content(w.path), 'dark\n');
    assert.equal(w.calls.length, 8);

    // Its window loses the focus; the system's scheme changes while it follows it.
    b.send({ t: 'focus', focused: false, selected: null, area: AREA });
    b.send({ t: 'theme', theme: LIGHT });
    await handled(b);
    assert.equal(content(w.path), 'light\n');
    assert.equal(w.calls.length, 10);
  });

  test('a colour that is not #rrggbb leaves the file as it is', async (t) => {
    const d = serverSandbox(t);
    const w = watch(d);
    const test = await d.start({ platform: w.platform });
    const page = await connectTestPage(t, d, test.server, { theme: { fg: '#fff', bg: '#000' } });
    await handled(page);
    assert.equal(content(w.path), null, 'no word before a usable colour');

    page.send({ t: 'theme', theme: LIGHT });
    await handled(page);
    assert.equal(content(w.path), 'light\n');
    page.send({ t: 'theme', theme: { fg: '#ffffff', bg: 'black' } });
    page.send({ t: 'theme', theme: { fg: '#ffffff', bg: '#00000' } });
    page.send({ t: 'focus', focused: true, selected: null, area: AREA });
    await handled(page);
    assert.equal(content(w.path), 'light\n');
    assert.equal(w.calls.length, 2);
  });

  test('a start with the file there and no page leaves it; so does a stop; a page with the same word writes nothing', async (t) => {
    const d = serverSandbox(t);
    const w = watch(d);
    writeFileSync(w.path, 'dark\n', { mode: 0o600 });
    const before = statSync(w.path, { bigint: true });

    const first = await d.start({ platform: w.platform });
    await first.server.stop('the test');
    assert.equal(content(w.path), 'dark\n');
    assert.deepEqual(w.calls, []);

    const second = await d.start({ platform: w.platform });
    const page = await connectTestPage(t, d, second.server, { theme: DARK });
    await handled(page);
    assert.deepEqual(w.calls, [], 'the word the file holds: nothing written');
    const after = statSync(w.path, { bigint: true });
    assert.equal(after.ino, before.ino, 'the same file');
    assert.equal(after.mtimeNs, before.mtimeNs, 'not modified');

    page.send({ t: 'theme', theme: LIGHT });
    await handled(page);
    assert.equal(content(w.path), 'light\n');

    await page.close();
    await second.server.stop('the test');
    assert.equal(
      content(w.path),
      'light\n',
      'the last known word stays after the last window and the stop',
    );
  });

  test('a write that fails: the server and its terminal go on, one line in server.log, and the next change of the word writes', async (t) => {
    const d = serverSandbox(t);
    const w = watch(d);
    d.resumable(S1);
    const test = await d.start({ platform: w.platform });
    w.failing = true;
    const page = await connectTestPage(t, d, test.server, { theme: LIGHT });
    await page.list((list) => rowsOf(list).some((row) => row.id === S1), 'S1 listed');
    const result = await page.act({ kind: 'resume', sessionId: S1, ...AREA });
    assert.equal(result.ok, true, JSON.stringify(result));
    const list = await page.list((l) => l.terminals.length === 1, 'the terminal listed');
    const term = list.terminals[0];
    assert.ok(term !== undefined);

    page.send({ t: 'theme', theme: DARK });
    page.send({ t: 'theme', theme: LIGHT });
    page.send({ t: 'theme', theme: DARK });
    await handled(page);
    assert.equal(content(w.path), null, 'nothing written');
    assert.equal(w.calls.length, 4, 'each new word tried: the start, then three');
    const lines = test.logs().filter((line) => line.includes('theme: '));
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.match(lines[0] ?? '', / theme: .*\/theme was not written \(Error \(ENOSPC\)\)$/);

    // The terminal works: attached, its program's prompt; typed text reaches it.
    page.send({ t: 'attach', term: term.id, ...AREA });
    const snap = await page.next('snap', 'the snap');
    const prompt = `standin ${S1.slice(0, 8)}> `;
    await until(() => (snap.data + page.output(snap.ch)).includes(prompt), 'the prompt', WAIT_MS);
    page.send({ t: 'input', term: term.id, data: 'still here' });
    await until(() => page.output(snap.ch).includes('still here'), 'the echo', WAIT_MS);

    w.failing = false;
    page.send({ t: 'theme', theme: LIGHT });
    await handled(page);
    assert.equal(content(w.path), 'light\n');
    assert.equal(
      test.logs().filter((line) => line.includes('theme: ')).length,
      1,
      'no line for a write that worked',
    );
  });
});
