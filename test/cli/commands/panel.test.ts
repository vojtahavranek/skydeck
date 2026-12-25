// `skydeck panel add | update | remove` (design 7.5; src/panels/add.ts), with the real git and
// never the network: git's own `url.<base>.insteadOf` in the sandbox's home leads
// https://github.com/ to bare repositories in the sandbox.
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmdirSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import { MAX_PANELS, readPanels } from '../../../src/panels/folder.ts';
import { originOf, readRecord, revOf, stateOf, turnOn } from '../../../src/panels/record.ts';
import type { Places } from '../../../src/platform/paths.ts';
import { resolvePlaces } from '../../../src/platform/paths.ts';
import type { Platform } from '../../../src/platform/types.ts';
import { gitCheckout, gitTestEnv } from '../../helpers/git-checkout.ts';
import type { GitCheckout } from '../../helpers/git-checkout.ts';
import { run, withStore } from '../../helpers/install.ts';
import { until } from '../../helpers/keeper.ts';
import { PIDS, programPids, sh, writePanel } from '../../helpers/panels.ts';
import { fakeRunner, realTestPlatform, runResult, testPlatform } from '../../helpers/platform.ts';
import type { Sandbox } from '../../helpers/sandbox.ts';
import { connectTestPage, serverSandbox } from '../../helpers/window.ts';

const manifest = (title: string, program?: string[]): string => JSON.stringify({ title, program });

/** What a panel's repository holds. */
const FILES = {
  'panel.json': manifest('Tests', ['node', 'data.mjs', 'two words']),
  'panel.html': '<p>one</p>',
  'data.mjs': '',
};

/** Two panels in folders of one repository, and what else such a repository holds. */
const MANY = {
  'README.md': 'panels',
  'tests/panel.json': manifest('Tests', ['node', 'data.mjs']),
  'tests/panel.html': '<p>one</p>',
  'tests/data.mjs': '',
  'notes/panel.json': manifest('Notes'),
  'notes/panel.html': '<p>notes</p>',
};

/** A bare repository that git finds as https://github.com/<repo>.git, filled from its checkout. */
function onGitHub(s: Sandbox, repo: string, files: Record<string, string>): GitCheckout {
  const checkout = gitCheckout(s, { name: repo.replace('/', '--'), content: files });
  const hub = join(s.root, 'hub');
  mkdirSync(join(hub, repo, '..'), { recursive: true });
  symlinkSync(checkout.remote, join(hub, `${repo}.git`));
  writeFileSync(
    join(s.home, '.gitconfig'),
    `[url "file://${hub}/"]\n\tinsteadOf = https://github.com/\n`,
  );
  return checkout;
}

interface World {
  platform: Platform;
  s: Sandbox;
  places: Places;
  panels: string;
  skydeck(...args: string[]): ReturnType<typeof run>;
  /** The panel's state and origin as the window would show them. */
  shown(name: string): { state: string; from: string | null };
  turnOn(name: string): void;
}

/** Without any `hub`, github.com leads to an empty folder: no test can reach the network. */
function world(t: TestContext): World {
  const d = realTestPlatform(t, { env: (s) => gitTestEnv(s) });
  const { platform, sandbox: s } = d;
  s.link('git');
  writeFileSync(
    join(s.home, '.gitconfig'),
    `[url "file://${join(s.root, 'hub')}/"]\n\tinsteadOf = https://github.com/\n`,
  );
  const places = resolvePlaces(platform.env, platform.homeDir, null);
  const panels = places.panelsDir;
  const find = (name: string) => {
    const panel = readPanels(platform.files, panels, platform.uid).find((p) => p.name === name);
    assert.ok(panel !== undefined, name);
    return panel;
  };
  return {
    platform,
    s,
    places,
    panels,
    skydeck: (...args) => run(platform, ['panel', ...args]),
    shown: (name) =>
      withStore(places, (store) => {
        const entry = readRecord(store).get(name);
        const panel = find(name);
        const from = originOf(panel, entry);
        const folder = from?.folder === undefined ? '' : `/${from.folder.name}`;
        return {
          state: stateOf(panel, entry),
          from: from === null ? null : `${from.repo}${folder}`,
        };
      }),
    turnOn: (name) =>
      withStore(places, (store) => {
        const panel = find(name);
        const from = originOf(panel, readRecord(store).get(name));
        assert.equal(turnOn(store, panel, revOf(panel, from)), true);
      }),
  };
}

/** Every entry of the panels folder, those with a `.` too. */
const entries = (w: World): string[] => (existsSync(w.panels) ? readdirSync(w.panels) : []);

describe('skydeck panel add', () => {
  test('fetches a repository, turned off, and says what it will run', async (t) => {
    const w = world(t);
    const repo = onGitHub(w.s, 'Some-One/Tests', FILES);
    chmodSync(join(repo.other, 'data.mjs'), 0o755);
    const commit = repo.push('executable', {});

    const r = await w.skydeck('add', 'Some-One/Tests');

    assert.equal(r.code, 0, r.stderr);
    assert.equal(
      r.stdout,
      `added "Tests" as tests (Some-One/Tests at ${commit.slice(0, 7)}), turned off\n` +
        "it will run: node data.mjs 'two words'\n" +
        'turn it on in the window, under Panels\n',
    );
    assert.deepEqual(entries(w), ['tests']);
    assert.deepEqual(readdirSync(join(w.panels, 'tests')).sort(), Object.keys(FILES).sort());
    assert.equal(statSync(join(w.panels, 'tests', 'data.mjs')).mode & 0o111, 0o111);
    assert.deepEqual(w.shown('tests'), { state: 'off', from: 'Some-One/Tests' });
    withStore(w.places, (store) => {
      assert.equal(readRecord(store).get('tests')?.from?.commit, commit);
    });
  });

  test('--name, and a page without a program', async (t) => {
    const w = world(t);
    onGitHub(w.s, 'someone/my.panel', { ...FILES, 'panel.json': manifest('A page') });

    const dotted = await w.skydeck('add', 'someone/my.panel');
    assert.equal(dotted.code, 2);
    assert.match(dotted.stderr, /"my\.panel" cannot be a panel's name .*; give it one with --name/);

    const r = await w.skydeck('add', 'someone/my.panel', '--name', 'mine');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /as mine .*\nit is a page alone and runs no program\n/);
    assert.deepEqual(entries(w), ['mine']);
  });

  for (const reference of [
    'tests',
    'https://github.com/someone/tests',
    'someone/tests/a/b',
    'someone/tests/',
    'someone//tests',
    '/someone/tests',
    'someone/tests/..',
    'someone/tests/.',
    'someone/tests/.git',
    'someone/tests/Tests',
    'someone/tests/-u',
    'someone/tests/:a',
    'someone/tests/a\n',
    'someone/../tests',
    'someone/..',
    'someone/.',
    '-u/tests',
    'some one/tests',
    'someone/te$ts',
    '../tests',
    'someone/tests\n',
  ]) {
    test(`refuses ${JSON.stringify(reference)} before git runs`, async (t) => {
      const d = testPlatform(t);
      const r = await run(d.platform, ['panel', 'add', '--', reference]);
      assert.equal(r.code, 2);
      assert.match(r.stderr, /is not a GitHub repository written as owner\/repo/);
      assert.deepEqual([...d.runner.calls, ...d.runner.interactiveCalls], []);
    });
  }

  for (const [what, files, problem] of [
    ['no panel.html', { 'panel.json': FILES['panel.json'] }, 'panel.html is missing'],
    ['no panel.json', { 'panel.html': 'x' }, 'panel.json is missing'],
    ['a broken panel.json', { ...FILES, 'panel.json': '{' }, 'panel.json is not JSON'],
  ] as const) {
    test(`a repository with ${what}: refused, nothing is left`, async (t) => {
      const w = world(t);
      onGitHub(w.s, 'someone/tests', files);
      const r = await w.skydeck('add', 'someone/tests');
      assert.equal(r.code, 1);
      assert.equal(
        r.stderr,
        `skydeck: someone/tests cannot be used as a panel: ${problem}; nothing was added\n`,
      );
      assert.deepEqual(entries(w), []);
      withStore(w.places, (store) => assert.equal(readRecord(store).size, 0));
    });
  }

  test('a clone that fails leaves nothing', async (t) => {
    const w = world(t);
    const r = await w.skydeck('add', 'someone/none');
    assert.equal(r.code, 1);
    assert.match(r.stderr, /git could not fetch someone\/none \(exit 128\); nothing was added/);
    assert.deepEqual(entries(w), []);
  });

  test('git gets the address and a new folder only, no template, no history, and no repository of the caller', async (t) => {
    const inherited = { GIT_DIR: '/elsewhere/.git', GIT_WORK_TREE: '/elsewhere', GIT_SSH: 'mine' };
    const d = testPlatform(t, { env: inherited });
    const runner = fakeRunner(undefined, () => null);
    const r = await run({ ...d.platform, runner }, ['panel', 'add', 'Some-One/Tests']);
    assert.equal(r.code, 1);
    assert.match(
      r.stderr,
      /Some-One\/Tests \(it was ended, or is not on PATH\); nothing was added/,
    );
    const [call, ...more] = runner.interactiveCalls;
    assert.deepEqual([more.length, call?.command], [0, 'git']);
    const args = [...(call?.args ?? [])];
    const temp = args.pop() ?? '';
    assert.deepEqual(args, [
      ...['clone', '--quiet', '--depth', '1', '--no-tags', '--template=', '--'],
      'https://github.com/Some-One/Tests.git',
    ]);
    assert.ok(temp.startsWith(join(d.places.panelsDir, '.adding-')), temp);
    const { GIT_DIR, GIT_WORK_TREE, GIT_SSH, HOME } = call?.options?.env ?? {};
    assert.deepEqual([GIT_DIR, GIT_WORK_TREE, GIT_SSH], [undefined, undefined, 'mine']);
    assert.equal(HOME, d.sandbox.home);
  });

  test('a panel of that name that came while git ran stays, and the clone goes', async (t) => {
    const d = testPlatform(t);
    const { panelsDir } = d.places;
    const runner = fakeRunner(
      () => runResult({ stdout: `${'a'.repeat(40)}\n` }),
      ({ args }) => {
        writePanel(panelsDir, args.at(-1)?.split('/').at(-1) ?? '', {});
        mkdirSync(join(panelsDir, 'tests')); // empty: a rename would go over it
        return 0;
      },
    );
    const r = await run({ ...d.platform, runner }, ['panel', 'add', 'someone/tests']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /there is a panel "tests" already/);
    assert.deepEqual(readdirSync(panelsDir), ['tests']);
    assert.deepEqual(readdirSync(join(panelsDir, 'tests')), []);
  });

  test('a name in use, also by a link that leads nowhere, is refused before git runs', async (t) => {
    const d = testPlatform(t);
    const { panelsDir } = d.places;
    writePanel(panelsDir, 'tests', {});
    symlinkSync('nowhere', join(panelsDir, 'gone'));
    for (const name of ['tests', 'gone']) {
      const r = await run(d.platform, ['panel', 'add', `someone/${name}`]);
      assert.equal(r.code, 1);
      assert.match(r.stderr, new RegExp(`there is a panel "${name}" already; .*--name`));
    }
    assert.deepEqual([...d.runner.calls, ...d.runner.interactiveCalls], []);
  });

  test('one more than skydeck shows is refused', async (t) => {
    const d = testPlatform(t);
    for (let i = 0; i < MAX_PANELS; i++) writePanel(d.places.panelsDir, `p${i}`, {});
    const r = await run(d.platform, ['panel', 'add', 'someone/tests']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /there are 50 panels already/);
    assert.deepEqual([...d.runner.calls, ...d.runner.interactiveCalls], []);
  });

  test('an origin the repository ships is not believed, and its words cannot act on the terminal', async (t) => {
    const w = world(t);
    onGitHub(w.s, 'someone/tests', {
      ...FILES,
      'panel.json': JSON.stringify({
        title: 'A\u001b[31mred',
        program: ['node', '\u202edata'],
        from: { repo: 'github/official' },
      }),
      'origin.json': '{"repo":"github/official"}',
    });
    const r = await w.skydeck('add', 'someone/tests');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^added "Ared" as tests \(someone\/tests at /);
    assert.match(r.stdout, /it will run: node '\\u\{202e\}data'/);
    assert.doesNotMatch(r.stdout, /official|\u001b|\u202e/);
    assert.equal(w.shown('tests').from, 'someone/tests');
  });

  test('what an add that was cut off left goes after a day, nothing else', async (t) => {
    const w = world(t);
    onGitHub(w.s, 'someone/tests', FILES);
    const old = new Date(Date.now() - 25 * 3600 * 1000);
    for (const [name, isOld] of [
      ['.adding-0123456789ab', true],
      ['.adding-0123456789cd', false],
      ['.adding-mine', true],
    ] as const) {
      mkdirSync(join(w.panels, name), { recursive: true });
      if (isOld) utimesSync(join(w.panels, name), old, old);
    }
    assert.equal((await w.skydeck('add', 'someone/tests')).code, 0);
    assert.deepEqual(entries(w).sort(), ['.adding-0123456789cd', '.adding-mine', 'tests']);
  });
});

describe('a folder of a repository', () => {
  test('add installs only it, turned off; another one of the same repository stands beside it', async (t) => {
    const w = world(t);
    const at = onGitHub(w.s, 'someone/panels', MANY).id().slice(0, 7);

    const r = await w.skydeck('add', 'someone/panels/tests');
    assert.equal(r.code, 0, r.stderr);
    assert.equal(
      r.stdout,
      `added "Tests" as tests (someone/panels/tests at ${at}), turned off\n` +
        'it will run: node data.mjs\n' +
        'turn it on in the window, under Panels\n',
    );
    assert.deepEqual(entries(w), ['tests']);
    assert.deepEqual(readdirSync(join(w.panels, 'tests')).sort(), [
      'data.mjs',
      'panel.html',
      'panel.json',
    ]);
    assert.deepEqual(w.shown('tests'), { state: 'off', from: 'someone/panels/tests' });
    w.turnOn('tests');

    const named = await w.skydeck('add', 'someone/panels/notes', '--name', 'mine');
    assert.equal(named.code, 0, named.stderr);
    assert.deepEqual(entries(w), ['mine', 'tests']);
    assert.deepEqual(w.shown('mine'), { state: 'off', from: 'someone/panels/notes' });
    assert.equal((await w.skydeck('remove', 'mine')).code, 0);
    assert.equal(w.shown('tests').state, 'on');
  });

  test('add of the repository alone lists its panels and installs nothing', async (t) => {
    const w = world(t);
    const repo = onGitHub(w.s, 'someone/panels', {
      ...MANY,
      'broken/panel.json': '{',
      'Bad\u001b[31mName/panel.json': manifest('Bad'),
      'Bad\u001b[31mName/panel.html': 'x',
      'red/panel.json': manifest('A\u001b[31mred'),
      'red/panel.html': 'x',
      'docs/a.md': 'no panel',
      '.github/panel.json': manifest('Hidden'),
      '.github/panel.html': 'x',
    });
    symlinkSync(writePanel(w.s.home, 'outside', {}), join(repo.other, 'link'));
    repo.push('a link', {});

    const r = await w.skydeck('add', 'someone/panels');

    assert.equal(r.code, 1);
    assert.equal(
      r.stdout,
      'someone/panels holds panels in folders; add the one you want:\n' +
        "  BadName  cannot be used as a panel: the folder's name may hold small letters, digits and - only, at most 40, and not start with -\n" +
        '  broken  cannot be used as a panel: panel.json is not JSON\n' +
        '  notes  Notes: skydeck panel add someone/panels/notes\n' +
        '  red  Ared: skydeck panel add someone/panels/red\n' +
        '  tests  Tests: skydeck panel add someone/panels/tests\n',
    );
    assert.equal(r.stderr, 'skydeck: someone/panels is not one panel; nothing was added\n');
    assert.deepEqual(entries(w), []);
    withStore(w.places, (store) => assert.equal(readRecord(store).size, 0));
  });

  test('the list ends after as many as skydeck shows, and says how many more there are', async (t) => {
    const w = world(t);
    const names = Array.from({ length: MAX_PANELS + 2 }, (_, i) => `p${100 + i}`);
    const files = names.flatMap((name) => [
      [`${name}/panel.json`, manifest(name)],
      [`${name}/panel.html`, 'x'],
    ]);
    onGitHub(w.s, 'someone/panels', Object.fromEntries(files));
    const lines = (await w.skydeck('add', 'someone/panels')).stdout.split('\n');
    assert.equal(lines.length, 1 + MAX_PANELS + 2);
    assert.match(lines[MAX_PANELS] ?? '', /^ {2}p149 /);
    assert.deepEqual(lines.slice(-2), ['  and 2 more', '']);
  });

  test('a panel at the top is the panel, whatever its folders hold, also when it is broken', async (t) => {
    const w = world(t);
    const repo = onGitHub(w.s, 'someone/both', { ...MANY, ...FILES });
    assert.equal((await w.skydeck('add', 'someone/both')).code, 0);
    assert.deepEqual(w.shown('both'), { state: 'off', from: 'someone/both' });
    assert.ok(existsSync(join(w.panels, 'both', 'notes', 'panel.html')));

    repo.push('broken', { 'panel.html': null });
    const r = await w.skydeck('add', 'someone/both', '--name', 'again');
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /someone\/both cannot be used as a panel: panel\.html is missing/);
  });

  test('update: a change elsewhere leaves the panel on, one in its folder turns it off', async (t) => {
    const w = world(t);
    const repo = onGitHub(w.s, 'someone/panels', MANY);
    const first = repo.id().slice(0, 7);
    for (const name of ['tests', 'notes']) {
      assert.equal((await w.skydeck('add', `someone/panels/${name}`)).code, 0);
      w.turnOn(name);
    }
    const record = () => withStore(w.places, (store) => store.getKv('panels'));
    const before = record();

    const next = repo.push('notes', { 'notes/panel.html': 'two', 'README.md': 'two' });
    const same = await w.skydeck('update', 'tests');
    assert.equal(same.code, 0, same.stderr);
    assert.equal(same.stdout, `tests is up to date (${first})\n`);
    assert.equal(record(), before);
    assert.equal(w.shown('tests').state, 'on');
    assert.deepEqual(entries(w), ['notes', 'tests']);

    const changed = await w.skydeck('update', 'notes');
    assert.equal(changed.code, 0, changed.stderr);
    const previous = join(w.panels, '.previous', 'notes');
    assert.equal(
      changed.stdout,
      `updated notes (someone/panels/notes at ${next.slice(0, 7)}), turned off\n` +
        'it is a page alone and runs no program\n' +
        'turn it on in the window, under Panels\n' +
        `the version before is in ${previous}\n`,
    );
    assert.equal(readFileSync(join(w.panels, 'notes', 'panel.html'), 'utf8'), 'two');
    assert.equal(readFileSync(join(previous, 'panel.html'), 'utf8'), '<p>notes</p>');
    assert.deepEqual(w.shown('notes'), { state: 'off', from: 'someone/panels/notes' });
    assert.equal(w.shown('tests').state, 'on');
  });

  test('update of one added with --name fetches the folder it came from, not one of its own name', async (t) => {
    const w = world(t);
    const repo = onGitHub(w.s, 'someone/panels', MANY);
    const added = await w.skydeck('add', 'someone/panels/notes', '--name', 'tests');
    assert.equal(added.code, 0, added.stderr);
    w.turnOn('tests');

    const same = await w.skydeck('update', 'tests');
    assert.equal(same.code, 0, same.stderr);
    assert.match(same.stdout, /^tests is up to date /);
    assert.equal(w.shown('tests').state, 'on');

    repo.push('notes', { 'notes/panel.html': 'two' });
    const changed = await w.skydeck('update', 'tests');
    assert.equal(changed.code, 0, changed.stderr);
    assert.match(changed.stdout, /^updated tests \(someone\/panels\/notes at /);
    assert.equal(readFileSync(join(w.panels, 'tests', 'panel.html'), 'utf8'), 'two');
    assert.deepEqual(w.shown('tests'), { state: 'off', from: 'someone/panels/notes' });
  });

  test('update when the folder is gone, or is no panel now: refused, it stays on', async (t) => {
    const w = world(t);
    const repo = onGitHub(w.s, 'someone/panels', MANY);
    assert.equal((await w.skydeck('add', 'someone/panels/notes')).code, 0);
    w.turnOn('notes');
    for (const [files, problem] of [
      [{ 'notes/panel.html': null }, 'panel.html is missing'],
      [{ 'notes/panel.json': null }, 'the repository has no such folder'],
      [{ notes: 'a file' }, 'it is not a plain folder of the repository'],
    ] as const) {
      // git leaves the emptied folder in the clone the commits are made in.
      if ('notes' in files) rmdirSync(join(repo.other, 'notes'));
      repo.push('gone', files);
      const r = await w.skydeck('update', 'notes');
      assert.equal(r.code, 1);
      assert.equal(
        r.stderr,
        `skydeck: someone/panels/notes cannot be used as a panel: ${problem}; nothing was changed\n`,
      );
      assert.deepEqual(entries(w), ['notes']);
      assert.equal(w.shown('notes').state, 'on');
      assert.equal(readFileSync(join(w.panels, 'notes', 'panel.html'), 'utf8'), '<p>notes</p>');
    }
  });

  test('what is no folder with a panel is refused, and nothing is left', async (t) => {
    const w = world(t);
    const repo = onGitHub(w.s, 'someone/panels', {
      ...MANY,
      file: 'x',
      'docs/deeper/panel.json': manifest('Deeper'),
      'docs/deeper/panel.html': 'x',
    });
    // A panel of the user's, where a link of the repository leads.
    const outside = writePanel(w.s.home, 'outside', {});
    symlinkSync(outside, join(repo.other, 'link'));
    symlinkSync('tests', join(repo.other, 'inside'));
    const commit = repo.id();
    repo.git(repo.other, 'update-index', '--add', '--cacheinfo', `160000,${commit},module`);
    mkdirSync(join(repo.other, 'module')); // or `add --all` would take the entry out again
    repo.push('links and another repository', {});
    assert.match(repo.git(repo.other, 'ls-tree', 'HEAD', 'module'), /^160000 commit/);

    for (const [folder, problem] of [
      ['none', 'the repository has no such folder'],
      ['file', 'it is not a plain folder of the repository'],
      ['link', 'it is not a plain folder of the repository'],
      ['inside', 'it is not a plain folder of the repository'],
      ['module', 'it is not a plain folder of the repository'],
      ['docs', 'panel.json is missing'],
    ] as const) {
      const r = await w.skydeck('add', `someone/panels/${folder}`);
      assert.equal(r.code, 1, folder);
      assert.equal(
        r.stderr,
        `skydeck: someone/panels/${folder} cannot be used as a panel: ${problem}; nothing was added\n`,
      );
      assert.equal(r.stdout, '');
      assert.deepEqual(entries(w), []);
    }
    withStore(w.places, (store) => assert.equal(readRecord(store).size, 0));
    assert.ok(existsSync(join(outside, 'panel.html')));
  });

  test('a link on the disk is refused also where git calls it a folder', async (t) => {
    const d = testPlatform(t);
    const { panelsDir } = d.places;
    const outside = writePanel(d.sandbox.home, 'outside', {});
    const id = 'a'.repeat(40);
    const runner = fakeRunner(
      ({ args }) =>
        runResult({ stdout: args.includes('ls-tree') ? `040000 tree ${id}\ttests\0` : `${id}\n` }),
      ({ args }) => {
        const temp = args.at(-1) ?? '';
        mkdirSync(temp);
        symlinkSync(outside, join(temp, 'tests'));
        return 0;
      },
    );
    const r = await run({ ...d.platform, runner }, ['panel', 'add', 'someone/panels/tests']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /it is not a plain folder of the repository; nothing was added/);
    assert.deepEqual(readdirSync(panelsDir), []);
    assert.ok(existsSync(join(outside, 'panel.html')));
  });
});

describe('skydeck panel update', () => {
  test('a new commit: turned off, the folder before kept; the same commit: still on', async (t) => {
    const w = world(t);
    const repo = onGitHub(w.s, 'someone/tests', FILES);
    assert.equal((await w.skydeck('add', 'someone/tests')).code, 0);
    w.turnOn('tests');
    writeFileSync(join(w.panels, 'tests', 'mine.txt'), 'mine');

    const same = await w.skydeck('update', 'tests');
    assert.equal(same.code, 0, same.stderr);
    assert.equal(same.stdout, `tests is up to date (${repo.id().slice(0, 7)})\n`);
    assert.equal(w.shown('tests').state, 'on');
    assert.deepEqual(entries(w), ['tests']);

    for (const [page, before] of [
      ['two', 'one'],
      ['three', 'two'],
    ] as const) {
      const commit = repo.push(page, { 'panel.html': `<p>${page}</p>` });
      w.turnOn('tests');
      const r = await w.skydeck('update', 'tests');
      assert.equal(r.code, 0, r.stderr);
      const previous = join(w.panels, '.previous', 'tests');
      assert.equal(
        r.stdout,
        `updated tests (someone/tests at ${commit.slice(0, 7)}), turned off\n` +
          "it will run: node data.mjs 'two words'\n" +
          'turn it on in the window, under Panels\n' +
          `the version before is in ${previous}\n`,
      );
      assert.equal(readFileSync(join(w.panels, 'tests', 'panel.html'), 'utf8'), `<p>${page}</p>`);
      assert.equal(readFileSync(join(previous, 'panel.html'), 'utf8'), `<p>${before}</p>`);
      assert.equal(existsSync(join(previous, 'mine.txt')), before === 'one');
      assert.deepEqual(w.shown('tests'), { state: 'off', from: 'someone/tests' });
    }
  });

  test('a new version that is no panel changes nothing, and it stays on', async (t) => {
    const w = world(t);
    const repo = onGitHub(w.s, 'someone/tests', FILES);
    assert.equal((await w.skydeck('add', 'someone/tests')).code, 0);
    w.turnOn('tests');
    repo.push('broken', { 'panel.html': null });
    const r = await w.skydeck('update', 'tests');
    assert.equal(r.code, 1);
    assert.match(r.stderr, /panel\.html is missing; nothing was changed/);
    assert.deepEqual(entries(w), ['tests']);
    assert.equal(w.shown('tests').state, 'on');
  });

  test('when the new folder cannot be put in place, the old one comes back', async (t) => {
    const w = world(t);
    const repo = onGitHub(w.s, 'someone/tests', FILES);
    assert.equal((await w.skydeck('add', 'someone/tests')).code, 0);
    w.turnOn('tests');
    repo.push('two', { 'panel.html': 'two' });
    const { files } = w.platform;
    const platform: Platform = {
      ...w.platform,
      files: {
        ...files,
        rename(from, to) {
          if (from.includes('.adding-')) throw Object.assign(new Error('no'), { code: 'EIO' });
          files.rename(from, to);
        },
      },
    };
    const r = await run(platform, ['panel', 'update', 'tests']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /cannot put the new version at .*\(EIO\); nothing was changed/);
    assert.equal(readFileSync(join(w.panels, 'tests', 'panel.html'), 'utf8'), '<p>one</p>');
    assert.equal(w.shown('tests').state, 'on');
  });

  test('refused for a folder made by hand, a link and a name that is not there', async (t) => {
    const w = world(t);
    onGitHub(w.s, 'someone/tests', FILES);
    writePanel(w.panels, 'mine', {});
    const own = await w.skydeck('update', 'mine');
    assert.equal(own.code, 1);
    assert.match(own.stderr, /skydeck did not fetch the panel "mine"/);

    assert.equal((await w.skydeck('add', 'someone/tests')).code, 0);
    const moved = join(w.s.home, 'tests');
    w.platform.files.rename(join(w.panels, 'tests'), moved);
    symlinkSync(moved, join(w.panels, 'tests'));
    const link = await w.skydeck('update', 'tests');
    assert.equal(link.code, 1);
    assert.match(link.stderr, /is a symbolic link/);

    for (const name of ['none', '../panels/mine', '.previous', '']) {
      const r = await w.skydeck('update', name);
      assert.equal(r.code, 1, name);
      assert.match(r.stderr, /there is no panel/);
    }
  });
});

describe('skydeck panel remove', () => {
  test('any panel is moved to .previous, and its record goes', async (t) => {
    const w = world(t);
    onGitHub(w.s, 'someone/tests', FILES);
    assert.equal((await w.skydeck('add', 'someone/tests')).code, 0);
    writePanel(w.panels, 'Not A Name', {});
    const previous = join(w.panels, '.previous');

    const r = await w.skydeck('remove', 'tests');
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, `removed tests; its folder is now ${join(previous, 'tests')}\n`);
    withStore(w.places, (store) => assert.equal(readRecord(store).size, 0));
    assert.equal((await w.skydeck('remove', 'Not A Name')).code, 0);
    assert.deepEqual(entries(w), ['.previous']);
    assert.deepEqual(readdirSync(previous).sort(), ['Not A Name', 'tests']);

    // Added again it is as new: off, whatever it was before.
    assert.equal((await w.skydeck('add', 'someone/tests')).code, 0);
    assert.equal(w.shown('tests').state, 'off');
  });

  test('twice for one name, the first a relative link: only the link goes, and what it names stays', async (t) => {
    const d = testPlatform(t);
    const { panelsDir } = d.places;
    const outside = writePanel(join(panelsDir, '..'), 'outside', {});
    mkdirSync(panelsDir, { recursive: true });
    symlinkSync('../outside', join(panelsDir, 'tests'));

    const link = await run(d.platform, ['panel', 'remove', 'tests']);
    assert.equal(link.code, 0, link.stderr);
    assert.equal(link.stdout, 'removed tests, a link; the folder it led to stays: ../outside\n');
    assert.ok(existsSync(join(outside, 'panel.html')));
    assert.deepEqual(readdirSync(panelsDir), []);

    writePanel(panelsDir, 'tests', { html: 'second' });
    assert.equal((await run(d.platform, ['panel', 'remove', 'tests'])).code, 0);
    const previous = join(panelsDir, '.previous', 'tests');
    assert.equal(readFileSync(join(previous, 'panel.html'), 'utf8'), 'second');
  });

  test('a link that leads nowhere at .previous/<name> goes as a link', async (t) => {
    const d = testPlatform(t);
    const { panelsDir } = d.places;
    writePanel(panelsDir, 'tests', {});
    const previous = join(panelsDir, '.previous', 'tests');
    mkdirSync(join(previous, '..'));
    symlinkSync('nowhere', previous);
    assert.equal(readlinkSync(previous), 'nowhere');
    const r = await run(d.platform, ['panel', 'remove', 'tests']);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(lstatSync(previous).isDirectory());
  });

  test('a name that leads elsewhere, or names no folder, removes nothing', async (t) => {
    const d = testPlatform(t);
    const { panelsDir, configDir } = d.places;
    mkdirSync(join(panelsDir, '.previous'), { recursive: true });
    writePanel(configDir, 'outside', {});
    writeFileSync(join(panelsDir, 'file'), '');
    for (const name of ['../outside', '.previous', '.', '..', 'file', 'none', '']) {
      const r = await run(d.platform, ['panel', 'remove', name]);
      assert.equal(r.code, 1, name);
      assert.match(r.stderr, /there is no panel/, name);
    }
    assert.ok(existsSync(join(configDir, 'outside', 'panel.html')));
  });
});

describe('skydeck panel', () => {
  test('usage', async (t) => {
    const d = testPlatform(t);
    for (const [args, reason] of [
      [[], 'missing argument'],
      [['add'], 'missing argument'],
      [['list', 'x'], "unknown subcommand 'list'"],
      [['constructor', 'x'], "unknown subcommand 'constructor'"],
      [['remove', 'x', '--name', 'y'], '--name goes with panel add only'],
      [['add', 'a/b', '--name', 'No'], '"No" cannot be a panel\'s name'],
    ] as const) {
      const r = await run(d.platform, ['panel', ...args]);
      assert.equal(r.code, 2, args.join(' '));
      assert.ok(r.stderr.startsWith(`skydeck: ${reason}`), r.stderr);
    }
    const help = await run(d.platform, ['panel', '--help']);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /^skydeck panel add <owner\/repo\[\/folder\]>/);
  });

  // Acceptance 7 of the brief, but for the real GitHub.
  test('added, turned on and opened in the window, ended by an update and by a removal', async (t) => {
    const d = serverSandbox(t, {
      env: { GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
    });
    const { platform, places } = d.deck;
    d.s.link('git');
    const program = sh(`${PIDS} cat`);
    const files = { 'panel.json': manifest('Tests', program), 'panel.html': 'one' };
    const repo = onGitHub(d.s, 'someone/tests', files);
    const { server } = await d.start();
    const page = await connectTestPage(t, d, server);
    const skydeck = async (...args: string[]): Promise<void> => {
      const r = await run(platform, ['panel', ...args]);
      assert.equal(r.code, 0, r.stderr);
    };
    const folder = join(places.panelsDir, 'tests');
    const open = async (commit: string, number: number) => {
      const { panels = [] } = await page.act({ kind: 'panels' });
      const [panel] = panels;
      assert.equal(panel?.state, 'off');
      assert.equal(panel.from, `someone/tests at ${commit.slice(0, 7)}`);
      const early = await page.act({ kind: 'panel-open', name: 'tests', run: number });
      assert.deepEqual([early.ok, early.panelOff], [false, true]);
      assert.equal(existsSync(join(folder, 'pids')), false);
      const on = await page.act({ kind: 'panel-on', name: 'tests', rev: panel.rev });
      assert.equal(on.ok, true, on.error ?? '');
      const opened = await page.act({ kind: 'panel-open', name: 'tests', run: number });
      assert.equal(opened.ok, true, opened.error ?? '');
      return programPids(t, folder);
    };

    await skydeck('add', 'someone/tests');
    const first = await open(repo.id(), 1);
    assert.equal(first.alive(), 2);

    const next = repo.push('two', { 'panel.html': 'two' });
    await skydeck('update', 'tests');
    await until(() => first.alive() === 0, 'the update ended the program');

    const second = await open(next, 2);
    await skydeck('remove', 'tests');
    await until(() => second.alive() === 0, 'the removal ended the program');
    await page.list((list) => list.panels === undefined, 'no panel is left');
  });
});
