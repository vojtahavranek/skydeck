// `skydeck window --shortcut` and `--remove-shortcut` (S2 5.6): the shortcut in the Start menu of
// the Windows user, on a machine whose C: drive is a folder of the sandbox (window-machine.ts).
// What is read back is the file's own bytes (readShellLink, held by test/window/shell-link.test.ts).
// Nothing is started by any of it, and no server and no database is needed.
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Platform } from '../../../src/platform/types.ts';
import { buildShellLink, readShellLink } from '../../../src/window/shell-link.ts';
import { run } from '../../helpers/install.ts';
import type { Run } from '../../helpers/install.ts';
import { guardedProcesses, windowMachine } from '../../helpers/window-machine.ts';
import type { MachineOptions, WindowMachine } from '../../helpers/window-machine.ts';

const NAME = 'Starts WSL and opens the skydeck window';
const PROGRAMS = ['AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs'];
const PIN =
  'To keep it on the taskbar: open Start, type skydeck, right-click it, Pin to taskbar. To take it away: skydeck window --remove-shortcut';
const UNPIN = 'a skydeck you pinned to the taskbar stays there: right-click it, Unpin from taskbar';

interface Setup {
  m: WindowMachine;
  /** The Windows user's folder on the stand-in drive, and as Windows names it. */
  user: string;
  windows: string;
  link: string;
  icon: string;
  linkName: string;
  iconName: string;
  /** This skydeck's checkout: a folder with a space, with the icon and the script. */
  checkout: string;
  args: string;
  command(argv: string[], override?: Partial<Platform>): Promise<Run>;
}

const OWN_ICON = Buffer.from('skydeck, drawn small');

/** A checkout's folder at `path` with the two files the shortcut needs. */
function makeCheckout(path: string, icon: Buffer = OWN_ICON): string {
  mkdirSync(join(path, 'web', 'icons'), { recursive: true });
  mkdirSync(join(path, 'bin'), { recursive: true });
  writeFileSync(join(path, 'web', 'icons', 'favicon.ico'), icon);
  writeFileSync(join(path, 'bin', 'skydeck-shortcut'), '');
  return path;
}

/** A machine where the window never ran: no profile folder of skydeck's, no window_secret. */
function setup(t: TestContext, options: MachineOptions & { windowsUser?: string } = {}): Setup {
  const name = options.windowsUser ?? 'me';
  const m = windowMachine(t, {
    used: false,
    ...options,
    env: (s) => ({ WSL_DISTRO_NAME: 'Debian-12', ...options.env?.(s) }),
  });
  assert.ok(m.drive !== null);
  const users = join(m.drive, 'Users');
  if (name !== 'me') rmSync(join(users, 'me'), { recursive: true });
  const user = join(users, name);
  mkdirSync(join(user, 'AppData', 'Local', 'Microsoft', 'Edge'), { recursive: true });
  mkdirSync(join(user, ...PROGRAMS), { recursive: true });
  const windows = `C:\\Users\\${name}`;
  const checkout = makeCheckout(join(m.s.root, 'my checkout'));
  return {
    m,
    user,
    windows,
    link: join(user, ...PROGRAMS, 'skydeck.lnk'),
    icon: join(user, 'AppData', 'Local', 'skydeck', 'skydeck-shortcut.ico'),
    linkName: [windows, ...PROGRAMS, 'skydeck.lnk'].join('\\'),
    iconName: `${windows}\\AppData\\Local\\skydeck\\skydeck-shortcut.ico`,
    checkout,
    args: `-d Debian-12 -u jiri --exec /bin/sh "${checkout}/bin/skydeck-shortcut"`,
    async command(argv, override = {}) {
      const processes = guardedProcesses(m.processes);
      const r = await run(
        { ...m.platform, userName: 'jiri', appRoot: checkout, processes, ...override },
        argv,
      );
      assert.deepEqual([processes.started, processes.signalled], [[], []], 'nothing is started');
      return r;
    },
  };
}

const shortcut = ['window', '--shortcut'];
const removeIt = ['window', '--remove-shortcut'];

function lines(r: Run): string[] {
  return r.stdout.split('\n').slice(0, -1);
}

/** A shortcut of the form skydeck writes, starting `args`, at the place. */
function putShortcut(s: Setup, args: string, icon = s.iconName): Buffer {
  const bytes = Buffer.from(
    buildShellLink({ target: '%windir%\\System32\\wsl.exe', args, name: NAME, icon }),
  );
  writeFileSync(s.link, bytes);
  return bytes;
}

function putIcon(s: Setup, bytes: Buffer | string = OWN_ICON): void {
  mkdirSync(join(s.icon, '..'), { recursive: true });
  writeFileSync(s.icon, bytes);
}

/** Everything on the stand-in drive, each file with its bytes, to see that nothing changed. */
function driveOf(s: Setup): string[] {
  const { drive } = s.m;
  assert.ok(drive !== null);
  return readdirSync(drive, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      if (entry.isDirectory()) return `${path}/`;
      if (entry.isSymbolicLink()) return `${path} -> ${readlinkSync(path)}`;
      return `${path} ${readFileSync(path).toString('hex')}`;
    })
    .sort();
}

describe('skydeck window --shortcut', () => {
  test('writes the shortcut and its icon for this distribution, user and checkout, says so, and starts and stores nothing', async (t) => {
    const s = setup(t, { windowsUser: 'Jiří Novák' });
    const store = readFileSync(s.m.places.dbPath);

    const r = await s.command(shortcut);

    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.deepEqual(lines(r), [
      `wrote ${s.linkName}`,
      `made the folder ${s.windows}\\AppData\\Local\\skydeck`,
      `wrote ${s.iconName}`,
      `A click on the shortcut runs: %windir%\\System32\\wsl.exe ${s.args}`,
      "It starts WSL and the window's server when they do not run, and opens the window.",
      PIN,
    ]);
    assert.deepEqual(readShellLink(readFileSync(s.link)), {
      name: NAME,
      args: s.args,
      icon: s.iconName,
    });
    assert.ok(readFileSync(s.icon).equals(OWN_ICON));
    assert.deepEqual(readdirSync(join(s.link, '..')), ['skydeck.lnk']);
    assert.deepEqual(readdirSync(join(s.icon, '..')), ['skydeck-shortcut.ico']);
    assert.ok(!existsSync(s.m.runtime().dir), 'no server');
    assert.ok(readFileSync(s.m.places.dbPath).equals(store), 'nothing in the database');
  });

  test('without a database it makes none', async (t) => {
    const s = setup(t);
    s.m.deck.store.close();
    rmSync(s.m.places.dataDir, { recursive: true });
    assert.equal((await s.command(shortcut)).code, 0);
    assert.equal((await s.command(removeIt)).code, 0);
    assert.ok(!existsSync(s.m.places.dataDir));
  });

  test('run again it renews its own, also with the icon of another version', async (t) => {
    const s = setup(t);
    await s.command(shortcut);
    const first = readFileSync(s.link);
    putIcon(s, 'an older drawing');

    const r = await s.command(shortcut);

    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(lines(r).slice(0, 2), [`renewed ${s.linkName}`, `renewed ${s.iconName}`]);
    assert.ok(readFileSync(s.link).equals(first));
    assert.ok(readFileSync(s.icon).equals(OWN_ICON));
  });

  test('window.profileDir names the Windows user; the folder of the icon is made for them too', async (t) => {
    const s = setup(t, { window: { profileDir: 'C:\\Users\\other\\elsewhere\\prof' } });
    assert.ok(s.m.drive !== null);
    const other = join(s.m.drive, 'Users', 'other');
    mkdirSync(join(other, 'AppData', 'Local'), { recursive: true });
    mkdirSync(join(other, ...PROGRAMS), { recursive: true });

    const r = await s.command(shortcut);

    assert.equal(r.code, 0, r.stderr);
    assert.ok(existsSync(join(other, ...PROGRAMS, 'skydeck.lnk')));
    assert.ok(existsSync(join(other, 'AppData', 'Local', 'skydeck', 'skydeck-shortcut.ico')));
    assert.ok(!existsSync(s.link));
  });

  for (const [what, args] of [
    ['another checkout', '-d Debian-12 -u jiri --exec /bin/sh "/old place/bin/skydeck-shortcut"'],
    ['another distribution', '-d Ubuntu -u me --exec /bin/sh "/home/me/s/bin/skydeck-shortcut"'],
  ] as const) {
    test(`the shortcut of ${what} is taken over, and what it started is said`, async (t) => {
      const s = setup(t);
      putShortcut(s, args);
      putIcon(s, 'an older drawing');

      const r = await s.command(shortcut);

      assert.equal(r.code, 0, r.stderr);
      assert.equal(lines(r)[0], `wrote ${s.linkName}; it started ${args} before`);
      assert.equal(readShellLink(readFileSync(s.link))?.args, s.args);
      assert.ok(readFileSync(s.icon).equals(OWN_ICON));
    });
  }

  for (const [what, value] of [
    ['not set', undefined],
    ['empty', ''],
  ] as const) {
    test(`WSL_INTEROP ${what}: written all the same, and what a click cannot do is said`, async (t) => {
      const s = setup(t, { env: () => ({ WSL_INTEROP: value }) });
      const r = await s.command(shortcut);
      assert.equal(r.code, 0);
      assert.ok(existsSync(s.link));
      assert.equal(
        r.stderr,
        'skydeck: WSL_INTEROP is not set: Windows programs cannot be started from this WSL, so a click on the shortcut will start the server but open no window\n',
      );
    });
  }
});

describe('skydeck window --shortcut never replaces what skydeck did not write', () => {
  const theirs = Buffer.from('a file of somebody else');
  const cases: [string, (s: Setup) => void, 'link' | 'icon'][] = [
    ['a file that is no shortcut', (s) => writeFileSync(s.link, theirs), 'link'],
    [
      'a shortcut with another description',
      (s) =>
        writeFileSync(
          s.link,
          buildShellLink({ target: 'x', args: s.args, name: 'skydeck', icon: s.iconName }),
        ),
      'link',
    ],
    ['a shortcut with a word more', (s) => void putShortcut(s, `${s.args} --more`), 'link'],
    ['a shortcut of another program', (s) => void putShortcut(s, '--app-id=abc'), 'link'],
    [
      'a shortcut of the right words that is over 64 KiB',
      (s) => {
        const block = Buffer.alloc(64 * 1024); // of a kind nobody knows, before the end's 4 bytes
        block.writeUInt32LE(block.length, 0);
        const bytes = putShortcut(s, s.args);
        const big = Buffer.concat([bytes.subarray(0, -4), block, bytes.subarray(-4)]);
        assert.equal(readShellLink(big)?.args, s.args);
        writeFileSync(s.link, big);
      },
      'link',
    ],
    ['a folder at the place of the shortcut', (s) => mkdirSync(s.link), 'link'],
    [
      'a link to a shortcut of skydeck',
      (s) => {
        const real = join(s.m.s.root, 'real.lnk');
        writeFileSync(real, putShortcut(s, s.args));
        rmSync(s.link);
        symlinkSync(real, s.link);
      },
      'link',
    ],
    ['another icon with no shortcut there', (s) => putIcon(s, theirs), 'icon'],
    [
      'an icon of the same size with other bytes',
      (s) => putIcon(s, Buffer.alloc(OWN_ICON.length)),
      'icon',
    ],
    [
      'another icon, which the shortcut of skydeck does not name',
      (s) => {
        putShortcut(s, s.args, 'C:\\elsewhere.ico');
        putIcon(s, theirs);
      },
      'icon',
    ],
    ['a folder at the place of the icon', (s) => mkdirSync(s.icon, { recursive: true }), 'icon'],
  ];
  for (const [what, put, which] of cases) {
    test(`${what}: refused by its path, nothing written`, async (t) => {
      const s = setup(t);
      put(s);
      const before = driveOf(s);

      const r = await s.command(shortcut);

      assert.equal(r.code, 1);
      assert.equal(r.stdout, '');
      assert.equal(
        r.stderr,
        which === 'link'
          ? `skydeck: no shortcut was written: ${s.linkName} is not a shortcut skydeck wrote (Edge may have made it for the app): move or rename it, then run skydeck window --shortcut again\n`
          : `skydeck: no shortcut was written: ${s.iconName} is not an icon skydeck wrote: move or rename it, then run skydeck window --shortcut again\n`,
      );
      assert.deepEqual(driveOf(s), before);
    });
  }
});

describe('skydeck window --shortcut refuses before it writes anything', () => {
  const env = (values: Record<string, string | undefined>): Partial<MachineOptions> => ({
    env: () => values,
  });
  const cases: [string, MachineOptions, (s: Setup) => Partial<Platform>, RegExp][] = [
    [
      'no WSL_DISTRO_NAME',
      env({ WSL_DISTRO_NAME: undefined }),
      () => ({}),
      /WSL_DISTRO_NAME is not/,
    ],
    [
      'an empty WSL_DISTRO_NAME',
      env({ WSL_DISTRO_NAME: '' }),
      () => ({}),
      /WSL_DISTRO_NAME is not/,
    ],
    ...['two words', 'a"b', '%OS%', '-e', 'a\nb', 'a\u0085b'].map(
      (name): [string, MachineOptions, (s: Setup) => Partial<Platform>, RegExp] => [
        `a distribution named ${JSON.stringify(name)}`,
        env({ WSL_DISTRO_NAME: name }),
        () => ({}),
        /the distribution's name ".*" cannot stand in a shortcut/,
      ],
    ),
    ...['', 'two words', '-u', 'a%b'].map(
      (name): [string, MachineOptions, (s: Setup) => Partial<Platform>, RegExp] => [
        `a user named ${JSON.stringify(name)}`,
        {},
        () => ({ userName: name }),
        /the user name ".*" cannot stand in a shortcut/,
      ],
    ),
    ...['a"b', '%PATH%', 'a\\b', 'a\nb', 'a\u0085b'].map(
      (name): [string, MachineOptions, (s: Setup) => Partial<Platform>, RegExp] => [
        `a checkout in ${JSON.stringify(name)}`,
        {},
        (s) => ({ appRoot: makeCheckout(join(s.m.s.root, name)) }),
        /skydeck's folder ".*" cannot stand in a shortcut/,
      ],
    ),
    [
      'no Programs folder',
      {},
      (s) => {
        rmSync(join(s.user, ...PROGRAMS), { recursive: true });
        return {};
      },
      /the Start menu's folder C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs is not there/,
    ],
    [
      'no AppData\\Local',
      { window: { profileDir: 'C:\\Users\\other\\prof' } },
      (s) => {
        assert.ok(s.m.drive !== null);
        mkdirSync(join(s.m.drive, 'Users', 'other', ...PROGRAMS), { recursive: true });
        return {};
      },
      /the folder C:\\Users\\other\\AppData\\Local is not there/,
    ],
    ...['.', '..'].map(
      (name): [string, MachineOptions, (s: Setup) => Partial<Platform>, RegExp] => [
        `a Windows user named ${name}`,
        { window: { profileDir: `C:\\Users\\${name}\\x` } },
        () => ({}),
        /written: the Windows user folder cannot be found\n/,
      ],
    ),
    [
      'several Windows users',
      {},
      (s) => {
        assert.ok(s.m.drive !== null);
        mkdirSync(join(s.m.drive, 'Users', 'other', 'AppData', 'Local', 'Microsoft', 'Edge'), {
          recursive: true,
        });
        return {};
      },
      /the Windows user folder cannot be found \(Edge folders of several Windows users found/,
    ],
    [
      'no C: drive',
      env({ SKYDECK_TEST_MNT_C: undefined }),
      () => ({}),
      /the C: drive is not mounted/,
    ],
  ];
  for (const [what, options, prepare, line] of cases) {
    test(`${what}: one line, exit 1`, async (t) => {
      const s = setup(t, options);
      const override = prepare(s);
      const before = driveOf(s);

      const r = await s.command(shortcut, override);

      assert.equal(r.code, 1);
      assert.equal(r.stdout, '');
      assert.match(r.stderr, /^skydeck: no shortcut was written: [^\n]*\n$/);
      assert.match(r.stderr, line);
      assert.deepEqual(driveOf(s), before);
    });
  }

  test('a folder that cannot be written into: the path and the reason, exit 1', async (t) => {
    if (process.getuid?.() === 0) return t.skip('root writes anywhere');
    const s = setup(t);
    chmodSync(join(s.link, '..'), 0o500);
    const r = await s.command(shortcut).finally(() => {
      chmodSync(join(s.link, '..'), 0o700); // for the sandbox's own clean-up
    });
    assert.equal(r.code, 1);
    assert.equal(r.stderr, `skydeck: cannot write ${s.linkName} (EACCES)\n`);
  });

  test('inside a Claude Code session, and with another option: refused, nothing written', async (t) => {
    const s = setup(t);
    const before = driveOf(s);
    for (const argv of [shortcut, removeIt]) {
      const r = await s.command(argv, { env: { ...s.m.platform.env, CLAUDECODE: '1' } });
      assert.equal(r.code, 1);
      assert.match(r.stderr, /not started from inside a Claude Code session/);
      for (const other of ['--stop', '--restart', '--new-window', '--print-url', '--new-secret']) {
        const wrong = await s.command([...argv, other]);
        assert.equal(wrong.code, 2, other);
        assert.match(wrong.stderr, /shortcut cannot be used with another option/);
      }
    }
    assert.equal((await s.command(['window', '--shortcut', '--remove-shortcut'])).code, 2);
    assert.deepEqual(driveOf(s), before);
  });
});

describe('skydeck window --remove-shortcut', () => {
  test('takes the shortcut, its icon and the empty folder away; a second time there is none', async (t) => {
    const s = setup(t);
    const before = driveOf(s);
    await s.command(shortcut);

    const r = await s.command(removeIt);

    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(lines(r), [`removed ${s.linkName}`, `removed ${s.iconName}`, UNPIN]);
    assert.deepEqual(driveOf(s), before);

    const again = await s.command(removeIt);
    assert.equal(again.code, 0);
    assert.deepEqual(lines(again), ["there is no shortcut of skydeck's"]);
  });

  test("the folder stays while Edge's profile is in it", async (t) => {
    const s = setup(t);
    const profile = join(s.user, 'AppData', 'Local', 'skydeck', 'edge-profile');
    mkdirSync(profile, { recursive: true });
    await s.command(shortcut);
    const r = await s.command(removeIt);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(!existsSync(s.icon));
    assert.ok(existsSync(profile));
  });

  test("an icon left over goes when it is skydeck's to the byte, and stays when it is not", async (t) => {
    const s = setup(t);
    putIcon(s);
    assert.deepEqual(lines(await s.command(removeIt)), [`removed ${s.iconName}`]);
    putIcon(s, 'an older drawing');
    assert.deepEqual(lines(await s.command(removeIt)), ["there is no shortcut of skydeck's"]);
    assert.ok(existsSync(s.icon));
  });

  test("skydeck's own icon cannot be read: the shortcut goes all the same, its icon stays and the reason is said", async (t) => {
    const s = setup(t);
    await s.command(shortcut);
    const own = join(s.checkout, 'web', 'icons', 'favicon.ico');
    rmSync(own);
    const r = await s.command(removeIt);
    assert.equal(r.code, 1);
    assert.deepEqual(lines(r), [`removed ${s.linkName}`, UNPIN]);
    assert.equal(r.stderr, `skydeck: cannot read ${own} (ENOENT)\n`);
    assert.ok(!existsSync(s.link) && existsSync(s.icon));
  });

  for (const [what, args, override] of [
    [
      'another checkout',
      '-d Debian-12 -u jiri --exec /bin/sh "/old place/bin/skydeck-shortcut"',
      {},
    ],
    [
      'another distribution',
      '-d Ubuntu -u me --exec /bin/sh "/home/me/s/bin/skydeck-shortcut"',
      {},
    ],
  ] as const) {
    test(`the shortcut of ${what} stays with its icon, and what it starts is said`, async (t) => {
      const s = setup(t);
      putShortcut(s, args);
      putIcon(s);
      const before = driveOf(s);
      const r = await s.command(removeIt, override);
      assert.equal(r.code, 0, r.stderr);
      assert.deepEqual(lines(r), [`left ${s.linkName} alone: it starts ${args}`]);
      assert.deepEqual(driveOf(s), before);
    });
  }

  test('without WSL_DISTRO_NAME whose it is cannot be told: it stays', async (t) => {
    const s = setup(t, { env: () => ({ WSL_DISTRO_NAME: undefined }) });
    putShortcut(s, s.args);
    putIcon(s);
    const r = await s.command(removeIt);
    assert.deepEqual(lines(r), [`left ${s.linkName} alone: it starts ${s.args}`]);
    assert.ok(existsSync(s.link) && existsSync(s.icon));
  });

  test('a file skydeck did not write stays, with the icon', async (t) => {
    const s = setup(t);
    writeFileSync(s.link, 'theirs');
    putIcon(s);
    const r = await s.command(removeIt);
    assert.equal(r.code, 0);
    assert.deepEqual(lines(r), [`left ${s.linkName} alone: skydeck did not write it`]);
    assert.ok(existsSync(s.link) && existsSync(s.icon));
  });

  test('what a foreign shortcut says is shown without its control characters', async (t) => {
    const s = setup(t);
    putShortcut(s, '-d x\u001b[31m -u me --exec /bin/sh "/a\nb/bin/skydeck-shortcut"');
    const r = await s.command(removeIt);
    assert.deepEqual(lines(r), [
      `left ${s.linkName} alone: it starts -d x -u me --exec /bin/sh "/a b/bin/skydeck-shortcut"`,
    ]);
  });

  test('a file that cannot be removed: the path and the reason, exit 1', async (t) => {
    if (process.getuid?.() === 0) return t.skip('root removes anything');
    const s = setup(t);
    await s.command(shortcut);
    chmodSync(join(s.link, '..'), 0o500);
    const r = await s.command(removeIt).finally(() => {
      chmodSync(join(s.link, '..'), 0o700); // for the sandbox's own clean-up
    });
    assert.equal(r.code, 1);
    assert.equal(r.stderr, `skydeck: cannot remove ${s.linkName} (EACCES)\n`);
    assert.ok(existsSync(s.icon), 'the icon of a shortcut that is still there stays');
  });
});
