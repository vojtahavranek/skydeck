// The shortcut in the Start menu through the server (S2 5.6, 6.3): `welcome` says whether THIS
// skydeck's is there, as the server found it once, at the end of its start. In the test process
// (A19) on the sandbox's platform, whose C: drive is a folder of the sandbox. Then what the row
// skydeck as an app needs (S2 12.13): what `act settings` says of the shortcut, and `act
// shortcut-add`, whose files are compared with those of the command.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Platform } from '../../src/platform/types.ts';
import type { ShortcutPayload } from '../../src/window/protocol.ts';
import { buildShellLink } from '../../src/window/shell-link.ts';
import { shortcutPayload, shortcutPlaces } from '../../src/window/shortcut.ts';
import { run } from '../helpers/install.ts';
import { connectTestPage, serverSandbox } from '../helpers/window.ts';
import type { ServerSandbox, StartOptions, TestPage } from '../helpers/window.ts';
import { putShortcut, shortcutPath } from '../helpers/window-shortcut.ts';

const sandboxed = (t: TestContext): ServerSandbox =>
  serverSandbox(t, { env: { WSL_DISTRO_NAME: 'Test' } });

/** What the welcome of a server started now says; the server is stopped again. */
async function said(
  t: TestContext,
  d: ServerSandbox,
  options: StartOptions = {},
): Promise<boolean | undefined> {
  const { server } = await d.start(options);
  const page = await connectTestPage(t, d, server);
  await server.stop('the test asks once');
  return page.welcome.shortcut;
}

test("this skydeck's shortcut is there: welcome says so; without one it says no", async (t) => {
  const d = sandboxed(t);
  assert.equal(await said(t, d), false);
  putShortcut(d);
  assert.equal(await said(t, d), true);
});

test("another skydeck's, one skydeck did not write, and one that cannot be read: no", async (t) => {
  const d = sandboxed(t);
  putShortcut(d, { env: { ...d.platform.env, WSL_DISTRO_NAME: 'Other' } });
  assert.equal(await said(t, d), false, 'of another distribution');
  writeFileSync(shortcutPath(d), 'theirs');
  assert.equal(await said(t, d), false, 'not a shortcut');
  rmSync(shortcutPath(d));
  putShortcut(d);
  const denied = (platform: Platform): Platform => ({
    ...platform,
    files: {
      ...platform.files,
      lstat(path) {
        if (path === shortcutPath(d)) throw Object.assign(new Error('no'), { code: 'EACCES' });
        return platform.files.lstat(path);
      },
    },
  });
  assert.equal(await said(t, d, { platform: denied }), false, 'an error reads as no');
  assert.equal(await said(t, d), true, 'the same file, read');
});

test('one written while the server runs is named after its next start, not before', async (t) => {
  const d = sandboxed(t);
  const { server } = await d.start();
  assert.equal((await connectTestPage(t, d, server)).welcome.shortcut, false);
  putShortcut(d);
  assert.equal((await connectTestPage(t, d, server)).welcome.shortcut, false);
  await server.stop('the test restarts it');
  assert.equal(await said(t, d), true);
});

/** Everything on the stand-in drive, each file with its bytes. */
function driveOf(d: ServerSandbox): string[] {
  return readdirSync(d.cDrive, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return entry.isFile() ? `${path} ${readFileSync(path).toString('hex')}` : `${path}/`;
    })
    .sort();
}

/** The Windows user's folders as Windows makes them, with no shortcut. */
function withStartMenu(d: ServerSandbox): void {
  mkdirSync(dirname(shortcutPath(d)), { recursive: true });
  mkdirSync(join(d.cDrive, 'Users/me/AppData/Local/Microsoft/Edge'), { recursive: true });
}

async function connected(
  t: TestContext,
  d: ServerSandbox,
  options: StartOptions = {},
): Promise<TestPage> {
  return connectTestPage(t, d, (await d.start(options)).server);
}

/** What `act settings` says of the shortcut now. */
async function looked(page: TestPage): Promise<ShortcutPayload | null | undefined> {
  return (await page.act({ kind: 'settings' })).settings?.shortcut;
}

const LINK =
  'C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\skydeck.lnk';
const NOT_OURS = `${LINK} is not a shortcut skydeck wrote (Edge may have made it for the app): move or rename it, then run skydeck window --shortcut again`;

describe('act shortcut-add (S2 12.13)', () => {
  test('none there: nothing is written before the act; then the files are the ones the command writes, byte for byte, and the screen says so', async (t) => {
    const d = sandboxed(t);
    withStartMenu(d);
    const before = driveOf(d);
    const command = await run(d.platform, ['window', '--shortcut']);
    assert.equal(command.code, 0, command.stderr);
    const byCommand = driveOf(d);
    assert.notDeepEqual(byCommand, before);
    assert.equal((await run(d.platform, ['window', '--remove-shortcut'])).code, 0);
    assert.deepEqual(driveOf(d), before);

    const page = await connected(t, d);
    assert.deepEqual(await looked(page), { state: 'none', why: null });
    assert.deepEqual(driveOf(d), before, 'a look writes nothing');
    const added = await page.act({ kind: 'shortcut-add' });
    assert.deepEqual(
      [added.ok, added.error, added.lines, added.settings?.shortcut],
      [
        true,
        null,
        ['To pin it: open Start, type skydeck, right-click it, Pin to taskbar.'],
        { state: 'this', why: null },
      ],
    );
    assert.deepEqual(driveOf(d), byCommand);
    // Sent again (two windows): renewed, the same files.
    assert.equal((await page.act({ kind: 'shortcut-add' })).ok, true);
    assert.deepEqual(driveOf(d), byCommand);
  });

  test("another skydeck's is never taken over; the command does that", async (t) => {
    const d = sandboxed(t);
    putShortcut(d, { env: { ...d.platform.env, WSL_DISTRO_NAME: 'Other' } });
    const before = driveOf(d);
    const page = await connected(t, d);
    const why = `the shortcut in the Start menu starts another skydeck (${d.platform.appRoot} in Other); to take it over, run skydeck window --shortcut`;
    assert.deepEqual(await looked(page), { state: 'other', why });
    const result = await page.act({ kind: 'shortcut-add' });
    assert.deepEqual(
      [result.ok, result.error, result.settings?.shortcut],
      [false, `no shortcut was written: ${why}`, { state: 'other', why }],
    );
    assert.deepEqual(driveOf(d), before);
    assert.equal((await run(d.platform, ['window', '--shortcut'])).code, 0);
    assert.deepEqual(await looked(page), { state: 'this', why: null });
  });

  test('a file skydeck did not write stays, refused in the words of the command', async (t) => {
    const d = sandboxed(t);
    withStartMenu(d);
    writeFileSync(shortcutPath(d), 'theirs');
    const before = driveOf(d);
    const page = await connected(t, d);
    assert.deepEqual(await looked(page), { state: 'foreign', why: NOT_OURS });
    const result = await page.act({ kind: 'shortcut-add' });
    assert.deepEqual([result.ok, result.error], [false, `no shortcut was written: ${NOT_OURS}`]);
    const command = await run(d.platform, ['window', '--shortcut']);
    assert.equal(command.stderr, `skydeck: ${result.error}\n`);
    assert.deepEqual(driveOf(d), before);
  });

  test('it cannot be told: no Windows user, no WSL_DISTRO_NAME, a file that cannot be read', async (t) => {
    const nobody = sandboxed(t);
    const noUser = await looked(await connected(t, nobody));
    assert.equal(noUser?.state, 'cannot');
    assert.match(noUser?.why ?? '', /^the Windows user folder cannot be found/);

    const d = serverSandbox(t, { env: { WSL_DISTRO_NAME: undefined } });
    withStartMenu(d);
    const page = await connected(t, d);
    const why =
      'WSL_DISTRO_NAME is not set, so the distribution the shortcut must start is not known';
    assert.deepEqual(await looked(page), { state: 'cannot', why });
    const result = await page.act({ kind: 'shortcut-add' });
    assert.deepEqual([result.ok, result.error], [false, `no shortcut was written: ${why}`]);

    const locked = sandboxed(t);
    withStartMenu(locked);
    const unread = await connected(t, locked, {
      platform: (platform) => ({
        ...platform,
        files: {
          ...platform.files,
          lstat(path) {
            if (path === shortcutPath(locked)) {
              throw Object.assign(new Error('no'), { code: 'EACCES' });
            }
            return platform.files.lstat(path);
          },
        },
      }),
    });
    const said = await looked(unread);
    assert.equal(said?.state, 'cannot');
    assert.ok(said?.why?.startsWith(`cannot read ${LINK} (`), String(said?.why));
  });

  test('every reason is clean, whatever a file, a folder or a name holds', async (t) => {
    const d = sandboxed(t);
    withStartMenu(d);
    const page = await connected(t, d);
    writeFileSync(
      shortcutPath(d),
      buildShellLink({
        target: '%windir%\\System32\\wsl.exe',
        args: '-d Ot\u202eher -u me --exec /bin/sh "/a\u001b[31m\u202eb/bin/skydeck-shortcut"',
        name: 'Starts WSL and opens the skydeck window',
        icon: 'x',
      }),
    );
    assert.deepEqual(await looked(page), {
      state: 'other',
      why: 'the shortcut in the Start menu starts another skydeck (/ab in Other); to take it over, run skydeck window --shortcut',
    });

    const { window } = d.deck.config;
    const programs = 'AppData/Roaming/Microsoft/Windows/Start Menu/Programs';
    mkdirSync(join(d.cDrive, 'Users/a\u202eb', programs), { recursive: true });
    writeFileSync(join(d.cDrive, 'Users/a\u202eb', programs, 'skydeck.lnk'), 'theirs');
    const theirs = { ...window, profileDir: 'C:\\Users\\a\u202eb\\profile' };
    assert.deepEqual(shortcutPayload(d.platform, theirs), {
      state: 'foreign',
      why: NOT_OURS.replace('\\me\\', '\\ab\\'),
    });
    const env = { ...d.platform.env, WSL_DISTRO_NAME: 'a \u202eb' };
    const cannot = shortcutPayload({ ...d.platform, env }, window);
    assert.equal(cannot.state, 'cannot');
    assert.match(cannot.why ?? '', /^the distribution's name "a b" cannot stand in a shortcut/);
  });

  test('a write that fails after the icon is a failure, and the next try works', async (t) => {
    const d = sandboxed(t);
    withStartMenu(d);
    let full = true;
    const page = await connected(t, d, {
      platform: (platform) => ({
        ...platform,
        files: {
          ...platform.files,
          writeBytes(path, bytes) {
            if (full && path === shortcutPath(d)) {
              throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
            }
            platform.files.writeBytes(path, bytes);
          },
        },
      }),
    });
    const failed = await page.act({ kind: 'shortcut-add' });
    assert.equal(failed.ok, false);
    assert.ok(failed.error?.startsWith(`cannot write ${LINK} (`), String(failed.error));
    assert.deepEqual(failed.settings?.shortcut, { state: 'none', why: null });
    full = false;
    const again = await page.act({ kind: 'shortcut-add' });
    assert.deepEqual([again.ok, again.settings?.shortcut?.state], [true, 'this']);
  });

  test('config.json names the Windows user as it is now; one that cannot be used refuses, nothing written', async (t) => {
    const d = sandboxed(t);
    withStartMenu(d);
    const other = join(d.cDrive, 'Users/other/AppData');
    const programs = join(other, 'Roaming/Microsoft/Windows/Start Menu/Programs');
    mkdirSync(programs, { recursive: true });
    mkdirSync(join(other, 'Local'), { recursive: true });
    const page = await connected(t, d);
    const path = d.deck.places.configPath;
    const config = JSON.parse(readFileSync(path, 'utf8')) as { window?: object };

    writeFileSync(path, 'not JSON');
    const before = driveOf(d);
    const refused = await page.act({ kind: 'shortcut-add' });
    assert.equal(refused.ok, false);
    assert.match(refused.error ?? '', /mend the file by hand first: no shortcut was written$/);
    assert.deepEqual(driveOf(d), before);

    const window = { ...config.window, profileDir: 'C:\\Users\\other\\profile' };
    writeFileSync(path, JSON.stringify({ ...config, window }));
    assert.equal((await page.act({ kind: 'shortcut-add' })).ok, true);
    assert.deepEqual(readdirSync(programs), ['skydeck.lnk']);
    assert.deepEqual(readdirSync(dirname(shortcutPath(d))), []);
  });
});

test('a Mac has no Start menu: the shortcut there is not seen, not added and not removed', async (t) => {
  const d = sandboxed(t);
  putShortcut(d);
  const before = driveOf(d);
  const platform = (p: Platform): Platform => ({ ...p, system: 'mac' });

  const page = await connected(t, d, { platform });
  assert.equal(page.welcome.shortcut, false);
  assert.equal(await looked(page), null);
  const added = await page.act({ kind: 'shortcut-add' });
  assert.deepEqual([added.ok, added.error], [false, 'skydeck cannot do that action']);
  const places = shortcutPlaces(platform(d.platform), d.deck.config.window);
  assert.deepEqual(places, { ok: false, why: 'a Mac has no Start menu' });
  assert.deepEqual(driveOf(d), before);
});
