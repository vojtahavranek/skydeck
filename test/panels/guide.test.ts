// docs/panels.md, from which Claude is to make a panel without any other source: its numbers, words
// and calls are the code's, and its example's program does what the guide says, alone in a shell.
// The example in the window: test-page/panels-example.test.ts.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import {
  MAX_MANIFEST_BYTES,
  MAX_PAGE_BYTES,
  MAX_PANELS,
  MAX_PROGRAM_WORDS,
  MAX_TITLE_LENGTH,
  PANEL_NAME,
  readPanels,
} from '../../src/panels/folder.ts';
import { MAX_LINE_BYTES, panelSession } from '../../src/window/panels.ts';
import type { PanelSession, RowPayload } from '../../src/window/protocol.ts';
import { windowChord } from '../../web/keys.js';
import { MAX_ADDRESS, MAX_SEND_BYTES, MAX_SENDS_PER_SECOND } from '../../web/panels-text.js';
import { gitCheckout } from '../helpers/git-checkout.ts';
import { until } from '../helpers/keeper.ts';
import { GUIDE, guideExample, writeExample } from '../helpers/panels.ts';
import { testPlatform } from '../helpers/platform.ts';

/** The guide as one line, so that a sentence can be looked for wherever it breaks. */
const TEXT = GUIDE.replace(/\s+/g, ' ');
const says = (what: string): void => assert.ok(TEXT.includes(what), what);

describe('the guide', () => {
  test('its numbers are the code’s', () => {
    says(`one UTF-8 file of at most ${MAX_PAGE_BYTES / 1024 / 1024} MB`);
    says(`required, at most ${MAX_MANIFEST_BYTES / 1024} KB: \`title\``);
    says(`1 to ${MAX_TITLE_LENGTH} characters`);
    says(`1 to ${MAX_PROGRAM_WORDS} words`);
    says(`At most ${MAX_PANELS} panels`);
    says(
      `at most ${MAX_SEND_BYTES / 1024} KB as JSON, at most ${MAX_SENDS_PER_SECOND} in a second`,
    );
    says(`link of at most ${MAX_ADDRESS} characters`);
    says(`each at most ${MAX_LINE_BYTES / 1024} KB`);
    const [, most] = /small letters, digits and `-`, at most (\d+)/.exec(TEXT) ?? [];
    assert.ok(PANEL_NAME.test('a'.repeat(Number(most))));
    assert.ok(!PANEL_NAME.test('a'.repeat(Number(most) + 1)));
  });

  test('its words for a session are the code’s, and so are its key and its line to the program', () => {
    const row = { prs: [{ url: 'u', number: 1, title: null, level: 'merged' }] };
    const session = panelSession(row as unknown as RowPayload);
    says(`A session is \`{ ${Object.keys(session ?? {}).join(', ')} }\``);
    says(`each \`{ ${Object.keys(session?.prs[0] ?? {}).join(', ')} }\``);
    const states: Record<PanelSession['state'], true> = {
      working: true,
      waiting: true,
      running: true,
      starting: true,
      'not-running': true,
    };
    for (const state of Object.keys(states)) says(`\`${state}\``);

    const chord = { key: 'B', code: 'KeyB', ctrlKey: true, shiftKey: true };
    says('**Ctrl+Shift+B**');
    assert.deepEqual(windowChord({ ...chord, altKey: false, metaKey: false }, 'terminal'), {
      kind: 'panel',
    });

    const lines = /```json\n([^]*?)```/.exec(GUIDE)?.[1]?.trimEnd().split('\n') ?? [];
    const given = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    assert.deepEqual(given.map(Object.keys), [
      ['type', 'session'],
      ['type', 'message'],
    ]);
    assert.deepEqual(Object.keys(given[0]?.['session'] ?? {}), Object.keys(session ?? {}));
  });

  test('it stays short, and so does its example', () => {
    const count = (text = ''): number => text.trimEnd().split('\n').length;
    const files = guideExample();
    assert.ok(count(GUIDE) <= 200, String(count(GUIDE)));
    assert.ok(count(files['data.py']) + count(files['panel.html']) < 90);
  });

  test('the documents a reader starts from lead to it', () => {
    for (const file of ['README.md', 'docs/quick-start.md', 'docs/install.md']) {
      const text = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
      const link = file === 'README.md' ? '(docs/panels.md)' : '(panels.md)';
      assert.ok(text.includes(link), file);
    }
  });
});

/** The example's program as a shell would run it, in its folder in the sandbox. */
function example(t: TestContext) {
  const d = testPlatform(t);
  const { sandbox: s, places, platform } = d;
  s.link('python3', 'git');
  const folder = writeExample(places.panelsDir, 'changes');
  const [panel] = readPanels(platform.files, places.panelsDir, platform.uid);
  assert.equal(panel?.problem, null);
  const [program = '', ...args] = panel.program ?? [];
  const child = spawn(join(s.bin, program), args, { cwd: folder, env: s.env() });
  t.after(() => child.kill('SIGKILL'));
  let out = '';
  let errors = '';
  child.stdout.on('data', (data: Buffer) => (out += data.toString()));
  child.stderr.on('data', (data: Buffer) => (errors += data.toString()));
  const ended = new Promise<number | null>((resolve) => child.once('close', resolve));
  const lines = (): unknown[] =>
    out
      .split('\n')
      .slice(0, -1)
      .map((line) => JSON.parse(line) as unknown);
  /** Writes one line and gives the answer to it. */
  const ask = async (line: unknown): Promise<unknown> => {
    const before = lines().length;
    child.stdin.write(`${JSON.stringify(line)}\n`);
    await until(() => lines().length > before, `an answer (${errors})`, 20_000);
    return lines()[before];
  };
  const session = (at: string | null) => ({
    type: 'session',
    session: at === null ? null : { folder: at },
  });
  return { s, child, ask, session, lines, ended, errors: () => errors };
}

describe('the example’s program', () => {
  test('answers a session, a message and a change, and ends when its input closes', async (t) => {
    const e = example(t);
    assert.deepEqual(await e.ask(e.session(null)), { problem: 'no session' });
    const plain = join(e.s.home, 'plain');
    mkdirSync(plain);
    assert.deepEqual(await e.ask(e.session(plain)), { problem: 'not a git folder' });

    const odd = 'a\tname "with"\nall <b>of it.txt';
    const repo = gitCheckout(e.s, { content: { [odd]: '1\n2\n', data: '\0', same: 'x\n' } });
    assert.deepEqual(await e.ask(e.session(repo.root)), { files: [] });
    writeFileSync(join(repo.root, odd), '1\n3\n4\n');
    writeFileSync(join(repo.root, 'data'), '\0\0');
    assert.deepEqual(await e.ask({ type: 'message', message: 'refresh' }), {
      files: [
        { name: odd, added: '2', removed: '1', count: 3 },
        { name: 'data', added: '-', removed: '-', count: 0 },
      ],
    });

    // Without a line it looks again by itself.
    writeFileSync(join(repo.root, 'same'), 'y\n');
    const sees = (line: unknown): boolean =>
      (line as { files: { name: string }[] }).files.some((file) => file.name === 'same');
    const before = e.lines().length;
    await until(() => e.lines().slice(before).some(sees), 'the change, unasked', 20_000);

    e.child.stdin.end();
    assert.equal(await e.ended, 0, e.errors());
    assert.equal(e.errors(), '');
  });
});
